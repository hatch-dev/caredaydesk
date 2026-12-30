// S01 admin sign-in, S02 two-step verification, password reset.
import { Router } from 'express';
import { z } from 'zod';
import { config, clinicAppLink } from '../config.js';
import { query, tx } from '../db.js';
import {
  decrypt, dummyPasswordCheck, encrypt, generateBackupCodes, hashBackupCode, hashPassword, randomToken, sha256, verifyPassword,
} from '../lib/crypto.js';
import { generateTotpSecret, totpEnrollment, verifyTotp } from '../lib/totp.js';
import { HttpError, clientIp, parse, validationError } from '../lib/http.js';
import { renderEmail } from '../lib/emailTemplate.js';
import { audit } from '../lib/audit.js';
import { sendEmail } from '../lib/messaging.js';
import { strongPassword } from '../lib/passwords.js';
import {
  SESSION_COOKIE, loadSession, publicAdmin, requirePendingMfa, sessionCookieOptions,
} from '../middleware/auth.js';

const router = Router();

const email = z.string().trim().toLowerCase().email('Enter your work email').max(254);

const TOO_MANY = (n) => `${n} ${n === 1 ? 'try' : 'tries'} left`;

// ---------------------------------------------------------------- session state
router.get('/session', async (req, res) => {
  const s = await loadSession(req);
  if (!s || s.expired) return res.json({ stage: 'none', expired: !!s?.expired });
  if (s.stage === 'mfa_pending') return res.json({ stage: 'mfa_pending', email: s.email, mfaEnrolled: s.totp_enabled });
  await query('UPDATE admin_sessions SET last_seen_at = now() WHERE id = $1', [s.id]);
  res.json({ stage: 'active', admin: publicAdmin(s) });
});

// ---------------------------------------------------------------- S01 email + password
router.post('/login', async (req, res) => {
  const body = parse(z.object({ email, password: z.string().min(1, 'Enter your password').max(200) }), req.body);
  const ip = clientIp(req);

  const locked = (lockedUntil) =>
    new HttpError(423, 'LOCKED', `Account locked for ${lockedUntil ? Math.max(1, Math.ceil((new Date(lockedUntil) - Date.now()) / 60_000)) : config.adminLockMinutes} minutes after 5 failed tries. Your security team has been notified.`, {
      ...(lockedUntil && { lockedUntil }),
    });

  const throttle = (await query('SELECT locked_until FROM login_throttle WHERE email = $1', [body.email])).rows[0];
  if (throttle?.locked_until && new Date(throttle.locked_until) > new Date()) throw locked(throttle.locked_until);

  // Count this attempt before checking the password, in one atomic statement. Concurrent requests queue on
  // the row lock, so a burst of parallel guesses gets at most maxLoginFailures password checks, not one each.
  // Earlier failures are forgotten after lockMinutes without attempts. No row back means a lock is in force.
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
      [body.email, config.adminLockMinutes],
    )
  ).rows[0];
  if (!reserved) throw locked();
  const attempt = reserved.failed_count;
  // Over the limit: this request lost the race to the attempt that locks the account. No password check.
  if (attempt > config.maxLoginFailures) throw locked();

  const admin = (await query('SELECT * FROM admins WHERE lower(email) = $1', [body.email])).rows[0];
  const passwordOk = admin ? await verifyPassword(body.password, admin.password_hash) : await dummyPasswordCheck(body.password);

  if (!admin || !passwordOk || !admin.is_active) {
    // Clinic staff who land here with their own valid credentials are pointed to their clinic's sign-in page.
    if (!admin) {
      const clinicUser = (
        await query(
          `SELECT u.password_hash, c.slug FROM clinic_users u JOIN clinics c ON c.id = u.clinic_id
            WHERE lower(u.email) = $1 AND u.password_hash IS NOT NULL ORDER BY u.created_at LIMIT 1`,
          [body.email],
        )
      ).rows[0];
      if (clinicUser && (await verifyPassword(body.password, clinicUser.password_hash))) {
        // Correct credentials, wrong door: give back the attempt counted above.
        await query('UPDATE login_throttle SET failed_count = GREATEST(failed_count - 1, 0) WHERE email = $1', [body.email]);
        throw new HttpError(403, 'NOT_PLATFORM_STAFF', "This sign-in is for CareDayDesk platform staff only. Use your clinic's own sign-in page.", {
          signInUrl: clinicAppLink(clinicUser.slug, '/sign-in'),
        });
      }
    }

    if (attempt >= config.maxLoginFailures) {
      await query(
        `UPDATE login_throttle SET failed_count = 0, locked_until = now() + make_interval(mins => $2), updated_at = now()
          WHERE email = $1`,
        [body.email, config.adminLockMinutes],
      );
      await audit({ actorType: 'system', action: 'auth.locked', meta: { email: body.email }, ip });
      if (config.securityAlertEmail) {
        const subject = 'CareDayDesk admin: account locked after failed sign-ins';
        await sendEmail({
          to: config.securityAlertEmail,
          subject,
          ...renderEmail({
            subject,
            tone: 'warn',
            preheader: `${body.email} was locked for ${config.adminLockMinutes} minutes after ${config.maxLoginFailures} failed sign-ins.`,
            heading: 'Admin account locked',
            paragraphs: [
              `The admin sign-in for ${body.email} was locked for ${config.adminLockMinutes} minutes after ${config.maxLoginFailures} failed tries from IP ${ip}.`,
              'If this was the admin mistyping their password, no action is needed: the lock lifts on its own. If not, check the audit log and reset the password.',
            ],
            details: [
              ['Account', body.email],
              ['Locked for', `${config.adminLockMinutes} minutes`],
              ['Failed tries', String(config.maxLoginFailures)],
              ['From IP', ip ?? 'unknown'],
              ['Time', `${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC`],
            ],
            footer: 'You receive this because this address is set as the CareDayDesk security alert email.',
          }),
          template: 'security.lockout',
        });
      }
      throw locked();
    }

    await audit({ actorType: 'system', action: 'auth.failed', meta: { email: body.email }, ip });
    const left = config.maxLoginFailures - attempt;
    throw new HttpError(401, 'INVALID_CREDENTIALS', `Email or password is incorrect. ${TOO_MANY(left)}.`, { triesLeft: left });
  }

  await query('DELETE FROM login_throttle WHERE email = $1', [body.email]);

  // Replace any existing session from this browser with a fresh "password ok, 2FA pending" session.
  const old = req.cookies?.[SESSION_COOKIE];
  if (old) await query('DELETE FROM admin_sessions WHERE token_hash = $1', [sha256(old)]);
  const token = randomToken();
  const userAgent = req.get('user-agent')?.slice(0, 300) ?? null;

  // Two-step switched off for admins (ADMIN_TWO_STEP=off): the password alone opens a full session.
  if (!config.adminTwoStep) {
    await query(
      `INSERT INTO admin_sessions (token_hash, admin_id, stage, ip, user_agent, last_seen_at, expires_at)
       VALUES ($1, $2, 'active', $3, $4, now(), now() + make_interval(hours => $5))`,
      [sha256(token), admin.id, ip, userAgent, config.sessionMaxHours],
    );
    await query('UPDATE admins SET last_login_at = now() WHERE id = $1', [admin.id]);
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
    await audit({ actorId: admin.id, action: 'auth.sign_in', meta: { method: 'password_only' }, ip });
    return res.json({ next: 'done', email: admin.email });
  }

  await query(
    `INSERT INTO admin_sessions (token_hash, admin_id, stage, ip, user_agent, expires_at)
     VALUES ($1, $2, 'mfa_pending', $3, $4, now() + make_interval(mins => $5))`,
    [sha256(token), admin.id, ip, userAgent, config.pendingMfaMinutes],
  );
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
  await audit({ actorId: admin.id, action: 'auth.password_ok', ip });
  res.json({ next: admin.totp_enabled ? 'mfa' : 'mfa_setup', email: admin.email });
});

async function activateSession(client, session, adminId) {
  const { rowCount } = await client.query(
    `UPDATE admin_sessions SET stage = 'active', pending_totp_secret_enc = NULL, mfa_failures = 0,
            last_seen_at = now(), expires_at = now() + make_interval(hours => $2)
      WHERE id = $1 AND stage = 'mfa_pending'`,
    [session.id, config.sessionMaxHours],
  );
  // The pending session was ended meanwhile (attempt limit hit by a parallel request, sign-out): roll back.
  if (!rowCount) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
  await client.query('UPDATE admins SET last_login_at = now() WHERE id = $1', [adminId]);
}

async function tooManyAttempts(session) {
  // Only a still-pending sign-in: a parallel request with the right code may have just activated this session.
  const { rowCount } = await query("DELETE FROM admin_sessions WHERE id = $1 AND stage = 'mfa_pending'", [session.id]);
  if (rowCount) {
    await audit({ actorId: session.admin_id, action: 'auth.mfa_too_many_attempts' });
    // S02: 5 wrong codes lock the account for 15 minutes, password or not.
    const admin = (await query('SELECT email FROM admins WHERE id = $1', [session.admin_id])).rows[0];
    if (admin) {
      await query(
        `INSERT INTO login_throttle (email, failed_count, locked_until, updated_at) VALUES (lower($1), 0, now() + make_interval(mins => $2), now())
         ON CONFLICT (email) DO UPDATE SET locked_until = GREATEST(login_throttle.locked_until, EXCLUDED.locked_until), failed_count = 0, updated_at = now()`,
        [admin.email, config.mfaLockMinutes],
      );
    }
  }
  throw new HttpError(401, 'TOO_MANY_ATTEMPTS', `Too many wrong codes. The account is locked for ${config.mfaLockMinutes} minutes.`);
}

/**
 * Counts a 2FA attempt before the code is checked (mfa_failures counts attempts; success resets it).
 * Atomic and capped, so parallel requests on one pending sign-in get at most maxMfaFailures checks.
 */
async function reserveMfaAttempt(session) {
  const { rows } = await query(
    'UPDATE admin_sessions SET mfa_failures = mfa_failures + 1 WHERE id = $1 AND mfa_failures < $2 RETURNING mfa_failures',
    [session.id, config.maxMfaFailures],
  );
  if (!rows[0]) await tooManyAttempts(session);
  return rows[0].mfa_failures;
}

/** After a wrong code: the attempt that used up the last try ends the pending sign-in. */
async function countFailure(session, attempt, ip) {
  // PA-03: every wrong code is logged, not only the one that locks.
  await audit({ actorId: session.admin_id, action: 'auth.mfa_failed', meta: { attempt }, ip });
  if (attempt >= config.maxMfaFailures) await tooManyAttempts(session);
}

// ---------------------------------------------------------------- S02 first sign-in: enroll authenticator
router.get('/mfa/setup', requirePendingMfa, async (req, res) => {
  if (req.session.totp_enabled) throw new HttpError(409, 'ALREADY_ENROLLED', 'Two-step verification is already set up.');
  let secret;
  if (req.session.pending_totp_secret_enc) {
    secret = decrypt(req.session.pending_totp_secret_enc);
  } else {
    secret = generateTotpSecret();
    await query('UPDATE admin_sessions SET pending_totp_secret_enc = $1 WHERE id = $2', [encrypt(secret), req.session.id]);
  }
  res.json({ email: req.session.email, ...(await totpEnrollment(secret, req.session.email, 'CareDayDesk Admin')) });
});

router.post('/mfa/setup', requirePendingMfa, async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') }), req.body);
  const s = req.session;
  if (s.totp_enabled || !s.pending_totp_secret_enc) throw new HttpError(409, 'NO_PENDING_SETUP', 'Start the setup again.');
  const attempt = await reserveMfaAttempt(s);
  const secret = decrypt(s.pending_totp_secret_enc);
  const counter = verifyTotp(secret, code);
  if (counter == null) {
    await countFailure(s, attempt, clientIp(req));
    throw new HttpError(401, 'INVALID_CODE', "That code didn't work. Codes change every 30 seconds.");
  }
  const backupCodes = generateBackupCodes();
  await tx(async (client) => {
    const enrolled = await client.query(
      'UPDATE admins SET totp_secret_enc = $1, totp_enabled = true, totp_last_counter = $2 WHERE id = $3 AND NOT totp_enabled',
      [encrypt(secret), counter, s.admin_id],
    );
    // A parallel request finished enrolment first; its backup codes are the ones that count.
    if (!enrolled.rowCount) throw new HttpError(409, 'ALREADY_ENROLLED', 'Two-step verification is already set up.');
    await client.query('DELETE FROM admin_backup_codes WHERE admin_id = $1', [s.admin_id]);
    for (const c of backupCodes) {
      await client.query('INSERT INTO admin_backup_codes (admin_id, code_hash) VALUES ($1, $2)', [s.admin_id, hashBackupCode(c)]);
    }
    await activateSession(client, s, s.admin_id);
    await audit({ actorId: s.admin_id, action: 'auth.mfa_enrolled', ip: clientIp(req) }, client);
    await audit({ actorId: s.admin_id, action: 'auth.sign_in', meta: { method: 'totp' }, ip: clientIp(req) }, client);
  });
  res.json({ admin: publicAdmin(s), backupCodes });
});

// ---------------------------------------------------------------- S02 verify code or backup code
router.post('/mfa/verify', requirePendingMfa, async (req, res) => {
  const body = parse(
    z.object({ code: z.string().trim().optional(), backupCode: z.string().trim().max(40).optional() })
      .refine((v) => v.code || v.backupCode, { message: 'Enter a code', path: ['code'] }),
    req.body,
  );
  const s = req.session;
  if (!s.totp_enabled) throw new HttpError(409, 'NOT_ENROLLED', 'Set up two-step verification first.');
  const attempt = await reserveMfaAttempt(s);
  const admin = (await query('SELECT totp_secret_enc, totp_last_counter FROM admins WHERE id = $1', [s.admin_id])).rows[0];

  let method;
  let backupCodesLeft;
  await tx(async (client) => {
    if (body.backupCode) {
      // "AND used_at IS NULL" on the outer WHERE matters: Postgres re-checks only the outer condition after
      // waiting on a row lock, so without it two parallel requests could both spend the same code.
      const { rows } = await client.query(
        `UPDATE admin_backup_codes SET used_at = now()
          WHERE id = (SELECT id FROM admin_backup_codes WHERE admin_id = $1 AND code_hash = $2 AND used_at IS NULL LIMIT 1)
            AND used_at IS NULL
          RETURNING id`,
        [s.admin_id, hashBackupCode(body.backupCode)],
      );
      if (!rows.length) return;
      method = 'backup_code';
      backupCodesLeft = (
        await client.query('SELECT count(*)::int AS n FROM admin_backup_codes WHERE admin_id = $1 AND used_at IS NULL', [s.admin_id])
      ).rows[0].n;
    } else {
      const counter = verifyTotp(decrypt(admin.totp_secret_enc), body.code, { lastCounter: admin.totp_last_counter });
      if (counter == null) return;
      // Claim the time step atomically: a parallel request that already used this code (or a later one) wins.
      const claimed = await client.query(
        'UPDATE admins SET totp_last_counter = $1 WHERE id = $2 AND (totp_last_counter IS NULL OR totp_last_counter < $1)',
        [counter, s.admin_id],
      );
      if (!claimed.rowCount) return;
      method = 'totp';
    }
    await activateSession(client, s, s.admin_id);
    await audit({ actorId: s.admin_id, action: 'auth.sign_in', meta: { method }, ip: clientIp(req) }, client);
  });

  if (!method) {
    await countFailure(s, attempt, clientIp(req));
    throw new HttpError(
      401,
      'INVALID_CODE',
      body.backupCode ? "That backup code didn't work or was already used." : "That code didn't work. Codes change every 30 seconds.",
    );
  }
  res.json({ admin: publicAdmin(s), backupCodesLeft });
});

router.post('/logout', async (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) {
    const { rows } = await query('DELETE FROM admin_sessions WHERE token_hash = $1 RETURNING admin_id', [sha256(token)]);
    if (rows[0]) await audit({ actorId: rows[0].admin_id, action: 'auth.sign_out', ip: clientIp(req) });
  }
  res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
  res.json({ ok: true });
});

// ---------------------------------------------------------------- forgot / reset password
router.post('/forgot', async (req, res) => {
  const body = parse(z.object({ email }), req.body);
  const admin = (await query('SELECT id, name, email FROM admins WHERE lower(email) = $1 AND is_active', [body.email])).rows[0];
  // Says plainly when the email has no account, as the clinic sign-in does (clearer than a neutral answer).
  if (!admin) throw validationError({ email: "There's no admin account with this email." });
  const token = randomToken();
  await query(
    `INSERT INTO admin_password_resets (admin_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [admin.id, sha256(token)],
  );
  const link = `${config.adminAppUrl}/reset-password/${token}`;
  const subject = 'Reset your CareDayDesk admin password';
  await sendEmail({
    to: admin.email,
    subject,
    ...renderEmail({
      subject,
      preheader: 'Use this link within 1 hour to choose a new password.',
      heading: 'Choose a new password',
      greeting: `Hi ${admin.name},`,
      paragraphs: ['We got a request to reset the password for your CareDayDesk admin account. Use the button below within 1 hour to choose a new one.'],
      button: { label: 'Reset my password', url: link },
      details: [
        ['Account', admin.email],
        ['Link expires', 'In 1 hour, works once'],
      ],
      note: "If you didn't ask for this, ignore this email: your password stays the same. If it keeps happening, tell your security contact.",
      footer: 'You receive this because a password reset was requested for your CareDayDesk admin account.',
    }),
    template: 'admin.password_reset',
  });
  await audit({ actorId: admin.id, action: 'auth.password_reset_requested', ip: clientIp(req) });
  res.json({ ok: true });
});

router.post('/reset', async (req, res) => {
  const body = parse(z.object({ token: z.string().min(20).max(100), password: strongPassword }), req.body);
  const hash = await hashPassword(body.password);
  await tx(async (client) => {
    const { rows } = await client.query(
      `UPDATE admin_password_resets SET used_at = now()
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING admin_id`,
      [sha256(body.token)],
    );
    if (!rows[0]) throw new HttpError(410, 'RESET_INVALID', 'This reset link has expired or was already used. Ask for a new one.');
    const adminId = rows[0].admin_id;
    // Any other reset link still in someone's inbox stops working once the password has been changed.
    await client.query('UPDATE admin_password_resets SET used_at = now() WHERE admin_id = $1 AND used_at IS NULL', [adminId]);
    const admin = (await client.query('UPDATE admins SET password_hash = $1 WHERE id = $2 RETURNING email', [hash, adminId])).rows[0];
    await client.query('DELETE FROM admin_sessions WHERE admin_id = $1', [adminId]);
    await client.query('DELETE FROM login_throttle WHERE email = lower($1)', [admin.email]);
    await audit({ actorId: adminId, action: 'auth.password_reset', ip: clientIp(req) }, client);
  });
  res.json({ ok: true });
});

export default router;
