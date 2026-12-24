// A01 clinic staff sign-in: email + password, then the authenticator code (or a backup code).
// Same protections as the admin sign-in: failed tries counted per email (5, then locked 15 minutes), the
// password checked in constant time whether or not the account exists, each code accepted once.
// Forgotten passwords: a one-time link by email (1 hour); the new password follows the clinic rules, signs the person
// out everywhere and lifts a lock, but the authenticator code is still needed to sign in.
// Roles may leave 2-step sign-in optional: someone without it signs in with the password alone, unless their role
// requires it, in which case they set up their authenticator before going in (stage "mfa_setup").
// Mounted at /api/clinic/:slug/auth after loadClinic, so req.clinic is the clinic in the URL.
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { query, tx } from '../db.js';
import {
  decrypt, dummyPasswordCheck, encrypt, generateBackupCodes, hashBackupCode, hashPassword, randomToken, sha256, verifyPassword,
} from '../lib/crypto.js';
import { strongPassword } from '../lib/passwords.js';
import { generateTotpSecret, totpEnrollment, verifyTotp } from '../lib/totp.js';
import { roleRequires2fa } from '../services/roles.js';
import { HttpError, clientIp, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { sendClinicPasswordReset } from '../services/clinicPasswordReset.js';
import {
  CLINIC_SESSION_COOKIE, clinicCookieOptions, idleMinutesOf, loadClinicSession, publicClinicUser, requireClinicPendingMfa, requireClinicPendingSetup, requireClinicUser,
} from '../middleware/clinicAuth.js';

const router = Router({ mergeParams: true });

const TRIES = (n) => `${n} ${n === 1 ? 'try' : 'tries'} left`;

// "Keep me signed in on this device": the 2-step code is skipped there for 30 days (the idle timeout still applies).
const TRUSTED_COOKIE = 'cdd_trusted';
const TRUSTED_DAYS = 30;
const trustedCookieOptions = () => ({ ...clinicCookieOptions(), maxAge: TRUSTED_DAYS * 86_400_000 });
/** Is this browser trusted by this person, in this clinic? Marks it used. */
async function trustedDevice(req, clinic, userId) {
  const token = req.cookies?.[TRUSTED_COOKIE];
  if (!token) return false;
  const { rowCount } = await query(
    'UPDATE clinic_trusted_devices SET last_used_at = now() WHERE token_hash = $1 AND clinic_id = $2 AND clinic_user_id = $3 AND expires_at > now()',
    [sha256(token), clinic.id, userId],
  );
  return rowCount > 0;
}
const throttleKey = (clinic, email) => `clinic:${clinic.id}:${email}`;

router.get('/session', async (req, res) => {
  const s = await loadClinicSession(req);
  if (!s || s.expired) return res.json({ stage: 'none', expired: !!s?.expired, ...(s?.expired && { idleMinutes: idleMinutesOf(req.clinic) }) });
  if (s.stage === 'mfa_pending' || s.stage === 'mfa_setup') return res.json({ stage: s.stage, email: s.email });
  await query('UPDATE clinic_sessions SET last_seen_at = now() WHERE id = $1', [s.id]);
  res.json({ stage: 'active', user: publicClinicUser(s) });
});

router.post('/login', async (req, res) => {
  const body = parse(
    z.object({
      email: z.string().trim().toLowerCase().email('Enter your work email').max(254),
      password: z.string().min(1, 'Enter your password').max(200),
    }),
    req.body,
  );
  const clinic = req.clinic;
  if (clinic.status === 'suspended') {
    throw new HttpError(403, 'SUSPENDED', 'This clinic workspace is suspended. Contact CareDayDesk support.');
  }
  const ip = clientIp(req);
  const key = throttleKey(clinic, body.email);
  const locked = () => new HttpError(423, 'LOCKED', `Too many failed tries. This sign-in is locked for ${config.lockMinutes} minutes.`);

  const throttle = (await query('SELECT locked_until FROM login_throttle WHERE email = $1', [key])).rows[0];
  if (throttle?.locked_until && new Date(throttle.locked_until) > new Date()) throw locked();
  // Count the attempt before checking the password, atomically (see the admin sign-in for why).
  const reserved = (
    await query(
      `INSERT INTO login_throttle (email, failed_count, locked_until, updated_at) VALUES ($1, 1, NULL, now())
       ON CONFLICT (email) DO UPDATE SET
         failed_count = CASE WHEN login_throttle.updated_at > now() - make_interval(mins => $2)
                             THEN login_throttle.failed_count + 1 ELSE 1 END,
         locked_until = NULL,
         updated_at = now()
       WHERE login_throttle.locked_until IS NULL OR login_throttle.locked_until <= now()
       RETURNING failed_count`,
      [key, config.lockMinutes],
    )
  ).rows[0];
  if (!reserved) throw locked();
  const attempt = reserved.failed_count;
  if (attempt > config.maxLoginFailures) throw locked();

  const user = (
    await query(`SELECT * FROM clinic_users WHERE clinic_id = $1 AND lower(email) = $2 AND status = 'active'`, [clinic.id, body.email])
  ).rows[0];
  const passwordOk = user?.password_hash ? await verifyPassword(body.password, user.password_hash) : await dummyPasswordCheck(body.password);

  if (!user || !passwordOk) {
    if (attempt >= config.maxLoginFailures) {
      await query(
        `UPDATE login_throttle SET failed_count = 0, locked_until = now() + make_interval(mins => $2), updated_at = now() WHERE email = $1`,
        [key, config.lockMinutes],
      );
      await audit({ actorType: 'system', action: 'clinic_auth.locked', clinicId: clinic.id, meta: { email: body.email }, ip });
      throw locked();
    }
    await audit({ actorType: 'system', action: 'clinic_auth.failed', clinicId: clinic.id, meta: { email: body.email }, ip });
    const left = config.maxLoginFailures - attempt;
    throw new HttpError(401, 'INVALID_CREDENTIALS', `Email or password is incorrect. ${TRIES(left)}.`, { triesLeft: left });
  }
  // With 2-step on: the code next, unless this device is trusted. Without: straight in if the role allows it, else set it up first.
  // CLINIC_TWO_STEP=off: the password alone, even for people who set up an authenticator.
  const trusted = user.totp_enabled && config.clinicTwoStep && (await trustedDevice(req, clinic, user.id));
  const stage = !config.clinicTwoStep ? 'active'
    : user.totp_enabled ? (trusted ? 'active' : 'mfa_pending') : (await roleRequires2fa(clinic.id, user.role)) ? 'mfa_setup' : 'active';

  await query('DELETE FROM login_throttle WHERE email = $1', [key]);
  const old = req.cookies?.[CLINIC_SESSION_COOKIE];
  if (old) await query('DELETE FROM clinic_sessions WHERE token_hash = $1', [sha256(old)]);
  const token = randomToken();
  await query(
    `INSERT INTO clinic_sessions (token_hash, clinic_id, clinic_user_id, stage, ip, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + CASE WHEN $4 = 'active' THEN make_interval(hours => $8) ELSE make_interval(mins => $7) END)`,
    [sha256(token), clinic.id, user.id, stage, ip, req.get('user-agent')?.slice(0, 300) ?? null, config.pendingMfaMinutes, config.clinicSessionMaxHours],
  );
  res.cookie(CLINIC_SESSION_COOKIE, token, clinicCookieOptions());
  if (stage === 'active') {
    await query('UPDATE clinic_users SET last_login_at = now() WHERE id = $1', [user.id]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic_auth.sign_in', clinicId: clinic.id, meta: { method: trusted ? 'trusted_device' : config.clinicTwoStep ? 'password' : 'password_only' }, ip });
    return res.json({ next: 'done', email: user.email });
  }
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic_auth.password_ok', clinicId: clinic.id, ip });
  res.json({ next: stage === 'mfa_setup' ? 'mfa_setup' : 'mfa', email: user.email });
});

async function tooManyAttempts(s) {
  const { rowCount } = await query("DELETE FROM clinic_sessions WHERE id = $1 AND stage IN ('mfa_pending', 'mfa_setup')", [s.id]);
  if (rowCount) {
    // Someone who knows the password can't go on guessing codes with a new sign-in: it locks like wrong passwords.
    if (s.stage === 'mfa_pending') {
      await query(
        `INSERT INTO login_throttle (email, failed_count, locked_until, updated_at) VALUES ($1, 0, now() + make_interval(mins => $2), now())
         ON CONFLICT (email) DO UPDATE SET failed_count = 0, locked_until = excluded.locked_until, updated_at = now()`,
        [`clinic:${s.clinic_id}:${s.email.toLowerCase()}`, config.lockMinutes],
      );
    }
    await audit({ actorType: 'clinic_user', actorId: s.clinic_user_id, action: 'clinic_auth.mfa_too_many_attempts', clinicId: s.clinic_id });
  }
  throw new HttpError(401, 'TOO_MANY_ATTEMPTS', s.stage === 'mfa_pending' ? `Too many wrong codes. This sign-in is locked for ${config.lockMinutes} minutes.` : 'Too many wrong codes. Sign in again.');
}

router.post('/mfa', requireClinicPendingMfa, async (req, res) => {
  const body = parse(
    z.object({ code: z.string().trim().optional(), backupCode: z.string().trim().max(40).optional(), trustDevice: z.boolean().optional() })
      .refine((v) => v.code || v.backupCode, { message: 'Enter the 6-digit code', path: ['code'] }),
    req.body,
  );
  const s = req.clinicSession;
  // Count the attempt first, capped, so parallel guesses on one pending sign-in get at most maxMfaFailures checks.
  const reserved = (
    await query('UPDATE clinic_sessions SET mfa_failures = mfa_failures + 1 WHERE id = $1 AND mfa_failures < $2 RETURNING mfa_failures', [
      s.id, config.maxMfaFailures,
    ])
  ).rows[0];
  if (!reserved) await tooManyAttempts(s);
  const user = (await query('SELECT totp_secret_enc, totp_last_counter FROM clinic_users WHERE id = $1', [s.clinic_user_id])).rows[0];

  let method;
  let backupCodesLeft;
  await tx(async (t) => {
    if (body.backupCode) {
      const { rows } = await t.query(
        `UPDATE clinic_user_backup_codes SET used_at = now()
          WHERE id = (SELECT id FROM clinic_user_backup_codes WHERE clinic_user_id = $1 AND code_hash = $2 AND used_at IS NULL LIMIT 1)
            AND used_at IS NULL
          RETURNING id`,
        [s.clinic_user_id, hashBackupCode(body.backupCode)],
      );
      if (!rows.length) return;
      method = 'backup_code';
      backupCodesLeft = (
        await t.query('SELECT count(*)::int AS n FROM clinic_user_backup_codes WHERE clinic_user_id = $1 AND used_at IS NULL', [s.clinic_user_id])
      ).rows[0].n;
    } else {
      const counter = verifyTotp(decrypt(user.totp_secret_enc), body.code, { lastCounter: user.totp_last_counter });
      if (counter == null) return;
      const claimed = await t.query(
        'UPDATE clinic_users SET totp_last_counter = $1 WHERE id = $2 AND (totp_last_counter IS NULL OR totp_last_counter < $1)',
        [counter, s.clinic_user_id],
      );
      if (!claimed.rowCount) return;
      method = 'totp';
    }
    const { rowCount } = await t.query(
      `UPDATE clinic_sessions SET stage = 'active', mfa_failures = 0, last_seen_at = now(), expires_at = now() + make_interval(hours => $2)
        WHERE id = $1 AND stage = 'mfa_pending'`,
      [s.id, config.clinicSessionMaxHours],
    );
    if (!rowCount) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    await t.query('UPDATE clinic_users SET last_login_at = now() WHERE id = $1', [s.clinic_user_id]);
    await audit({ actorType: 'clinic_user', actorId: s.clinic_user_id, action: 'clinic_auth.sign_in', clinicId: s.clinic_id, meta: { method }, ip: clientIp(req) }, t);
  });

  if (!method) {
    if (reserved.mfa_failures >= config.maxMfaFailures) await tooManyAttempts(s);
    throw new HttpError(
      401,
      'INVALID_CODE',
      body.backupCode ? "That backup code didn't work or was already used." : "That code didn't work. Codes change every 30 seconds.",
    );
  }
  if (body.trustDevice) {
    const token = randomToken();
    await query(
      'INSERT INTO clinic_trusted_devices (clinic_id, clinic_user_id, token_hash, user_agent, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))',
      [s.clinic_id, s.clinic_user_id, sha256(token), req.get('user-agent')?.slice(0, 300) ?? null, TRUSTED_DAYS],
    );
    res.cookie(TRUSTED_COOKIE, token, trustedCookieOptions());
    await audit({ actorType: 'clinic_user', actorId: s.clinic_user_id, action: 'clinic_auth.device_trusted', clinicId: s.clinic_id, meta: { days: TRUSTED_DAYS }, ip: clientIp(req) });
  }
  res.json({ user: publicClinicUser(s), backupCodesLeft });
});

// ---------------------------------------------------------------- setting up 2-step at sign-in
/** The authenticator to scan: a secret kept (encrypted) on this pending sign-in until it is confirmed. */
router.get('/mfa-setup', requireClinicPendingSetup, async (req, res) => {
  const s = req.clinicSession;
  let secret = s.pending_totp_secret_enc ? decrypt(s.pending_totp_secret_enc) : null;
  if (!secret) {
    secret = generateTotpSecret();
    await query('UPDATE clinic_sessions SET pending_totp_secret_enc = $1 WHERE id = $2', [encrypt(secret), s.id]);
  }
  res.json({ email: s.email, mfa: await totpEnrollment(secret, s.email, `CareDayDesk ${req.clinic.display_name}`) });
});

/** The first code from the app turns 2-step on, gives backup codes, and finishes the sign-in. */
router.post('/mfa-setup', requireClinicPendingSetup, async (req, res) => {
  const body = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app') }), req.body);
  const s = req.clinicSession;
  if (!s.pending_totp_secret_enc) throw new HttpError(409, 'RELOAD', 'Reload the page and scan the QR code again.');
  const reserved = (
    await query('UPDATE clinic_sessions SET mfa_failures = mfa_failures + 1 WHERE id = $1 AND mfa_failures < $2 RETURNING mfa_failures', [s.id, config.maxMfaFailures])
  ).rows[0];
  if (!reserved) await tooManyAttempts(s);
  const secret = decrypt(s.pending_totp_secret_enc);
  const counter = verifyTotp(secret, body.code);
  if (counter == null) {
    if (reserved.mfa_failures >= config.maxMfaFailures) await tooManyAttempts(s);
    throw validationError({ code: "That code didn't work. Codes change every 30 seconds." });
  }
  const backupCodes = await tx(async (t) => {
    const { rowCount } = await t.query(
      `UPDATE clinic_sessions SET stage = 'active', mfa_failures = 0, pending_totp_secret_enc = NULL, last_seen_at = now(),
              expires_at = now() + make_interval(hours => $2)
        WHERE id = $1 AND stage = 'mfa_setup'`,
      [s.id, config.clinicSessionMaxHours],
    );
    if (!rowCount) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    const ip = clientIp(req);
    const codes = await turnOnTwoStep(t, s, { secret, counter, ip });
    await t.query('UPDATE clinic_users SET last_login_at = now() WHERE id = $1', [s.clinic_user_id]);
    await audit({ actorType: 'clinic_user', actorId: s.clinic_user_id, action: 'clinic_auth.sign_in', clinicId: s.clinic_id, meta: { method: 'totp' }, ip }, t);
    return codes;
  });
  res.json({ user: publicClinicUser({ ...s, totp_enabled: true }), backupCodes });
});

/** Saves the authenticator and new backup codes; returns the codes. */
async function turnOnTwoStep(t, s, { secret, counter, ip }) {
  const codes = generateBackupCodes();
  await t.query('UPDATE clinic_users SET totp_secret_enc = $2, totp_enabled = true, totp_last_counter = $3 WHERE id = $1', [s.clinic_user_id, encrypt(secret), counter]);
  await t.query('DELETE FROM clinic_user_backup_codes WHERE clinic_user_id = $1', [s.clinic_user_id]);
  for (const code of codes) {
    await t.query('INSERT INTO clinic_user_backup_codes (clinic_user_id, code_hash) VALUES ($1, $2)', [s.clinic_user_id, hashBackupCode(code)]);
  }
  await audit({ actorType: 'clinic_user', actorId: s.clinic_user_id, action: 'clinic_auth.two_step_set_up', clinicId: s.clinic_id, ip }, t);
  return codes;
}

// ---------------------------------------------------------------- turning 2-step on later, while signed in
/** Someone whose role leaves 2-step optional and who hasn't turned it on. */
const mayTurnOn = (s) => {
  if (!config.clinicTwoStep || s.support_request_id || s.totp_enabled) throw new HttpError(409, 'TWO_STEP_ON', '2-step sign-in is already on.');
};
router.post('/two-step', requireClinicUser, async (req, res) => {
  const s = req.clinicSession;
  mayTurnOn(s);
  const secret = generateTotpSecret();
  await query('UPDATE clinic_sessions SET pending_totp_secret_enc = $1, mfa_failures = 0 WHERE id = $2', [encrypt(secret), s.id]);
  res.json({ mfa: await totpEnrollment(secret, s.email, `CareDayDesk ${req.clinic.display_name}`) });
});
router.post('/two-step/confirm', requireClinicUser, async (req, res) => {
  const s = req.clinicSession;
  mayTurnOn(s);
  const body = parse(z.object({
    password: z.string({ error: 'Enter your password' }).min(1, 'Enter your password').max(200),
    code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app'),
  }), req.body);
  if (!s.pending_totp_secret_enc) throw new HttpError(409, 'RELOAD', 'Close this and scan a new QR code.');
  // Wrong tries are counted; after the last one the QR code has to be asked for again.
  const { rowCount } = await query('UPDATE clinic_sessions SET mfa_failures = mfa_failures + 1 WHERE id = $1 AND mfa_failures < $2', [s.id, config.maxMfaFailures]);
  if (!rowCount) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong tries. Sign out and in, then try again.');
  const user = (await query('SELECT password_hash FROM clinic_users WHERE id = $1', [s.clinic_user_id])).rows[0];
  if (!(await verifyPassword(body.password, user.password_hash))) throw validationError({ password: 'That isn’t your password' });
  const secret = decrypt(s.pending_totp_secret_enc);
  const counter = verifyTotp(secret, body.code);
  if (counter == null) throw validationError({ code: "That code didn't work. Codes change every 30 seconds." });
  const backupCodes = await tx(async (t) => {
    await t.query('UPDATE clinic_sessions SET pending_totp_secret_enc = NULL, mfa_failures = 0 WHERE id = $1', [s.id]);
    return turnOnTwoStep(t, s, { secret, counter, ip: clientIp(req) });
  });
  res.json({ backupCodes });
});

router.post('/logout', async (req, res) => {
  const token = req.cookies?.[CLINIC_SESSION_COOKIE];
  if (token) {
    const { rows } = await query('DELETE FROM clinic_sessions WHERE token_hash = $1 AND clinic_id = $2 RETURNING clinic_user_id', [sha256(token), req.clinic.id]);
    if (rows[0]) await audit({ actorType: 'clinic_user', actorId: rows[0].clinic_user_id, action: 'clinic_auth.sign_out', clinicId: req.clinic.id, ip: clientIp(req) });
  }
  res.clearCookie(CLINIC_SESSION_COOKIE, clinicCookieOptions());
  res.json({ ok: true });
});

// ---------------------------------------------------------------- forgot / reset password

router.post('/forgot', async (req, res) => {
  const body = parse(z.object({ email: z.string().trim().toLowerCase().email('Enter your work email').max(254) }), req.body);
  const clinic = req.clinic;
  if (clinic.status === 'suspended') throw new HttpError(403, 'SUSPENDED', 'This clinic workspace is suspended. Contact CareDayDesk support.');
  // Says plainly when the email has no account here (the clinic's choice: clearer for staff than a neutral answer).
  const user = (await query(`SELECT id, name, email, status FROM clinic_users WHERE clinic_id = $1 AND lower(email) = $2 AND status <> 'disabled'`, [clinic.id, body.email])).rows[0];
  if (!user) throw validationError({ email: `There's no account with this email at ${clinic.display_name}.` });
  if (user.status !== 'active') {
    throw validationError({ email: "This account isn't set up yet. Use the invite email to set a password, or ask your clinic admin to resend it." });
  }
  await sendClinicPasswordReset({ clinic, user, ip: clientIp(req) });
  res.json({ ok: true });
});

router.post('/reset', async (req, res) => {
  const body = parse(z.object({
    // A cut-off or mistyped link is just a link that no longer works, not a form error.
    token: z.string().trim().max(200).catch(''), password: strongPassword }), req.body);
  const clinic = req.clinic;
  if (clinic.status === 'suspended') throw new HttpError(403, 'SUSPENDED', 'This clinic workspace is suspended. Contact CareDayDesk support.');
  const hash = await hashPassword(body.password);
  const email = await tx(async (t) => {
    const { rows } = await t.query(
      `UPDATE clinic_password_resets r SET used_at = now()
         FROM clinic_users u
        WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > now()
          AND u.id = r.clinic_user_id AND u.clinic_id = $2 AND u.status = 'active'
        RETURNING u.id, u.email`,
      [sha256(body.token), clinic.id],
    );
    if (!rows[0]) throw new HttpError(410, 'RESET_INVALID', 'This reset link has expired or was already used. Ask for a new one.');
    const u = rows[0];
    // Other links still in the inbox stop working, every session ends, and a sign-in lock is lifted.
    await t.query('UPDATE clinic_password_resets SET used_at = now() WHERE clinic_user_id = $1 AND used_at IS NULL', [u.id]);
    await t.query('UPDATE clinic_users SET password_hash = $1 WHERE id = $2', [hash, u.id]);
    await t.query('DELETE FROM clinic_sessions WHERE clinic_user_id = $1', [u.id]);
    await t.query('DELETE FROM clinic_trusted_devices WHERE clinic_user_id = $1', [u.id]);
    await t.query('DELETE FROM login_throttle WHERE email = $1', [throttleKey(clinic, u.email.toLowerCase())]);
    await audit({ actorType: 'clinic_user', actorId: u.id, action: 'clinic_auth.password_reset', clinicId: clinic.id, ip: clientIp(req) }, t);
    return u.email;
  });
  res.clearCookie(CLINIC_SESSION_COOKIE, clinicCookieOptions());
  res.json({ ok: true, email });
});

export default router;
