// Public: the clinic's owner, admin or a member of staff opens the one-time invite link, agrees to keep patient
// information confidential, sets a password and two-step sign-in (A03.4). Roles that leave 2-step optional may skip
// it ("later"); the owner, managers and roles that require it set it up here.
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { clinicAppLink, clinicSignInUrl, config, uploadUrl } from '../config.js';
import { query, tx } from '../db.js';
import { strongPassword } from '../lib/passwords.js';
import { decrypt, encrypt, generateBackupCodes, hashBackupCode, hashPassword, sha256 } from '../lib/crypto.js';
import { generateTotpSecret, totpEnrollment, verifyTotp } from '../lib/totp.js';
import { HttpError, clientIp, parse } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { ROLE_LABELS } from '../lib/clinicRoles.js';
import { roleRequires2fa } from '../services/roles.js';
import { staffJoined } from '../services/notifyEvents.js';
import { channelStatus, sendSms } from '../lib/messaging.js';

// ST-06: the mobile on the invite is confirmed with a code by SMS, when SMS is connected (otherwise the step is skipped).
const CODE_MINUTES = 10;
const RESEND_SECONDS = 30;
const mobileStep = (inv) => !!inv.mobile && channelStatus().sms !== 'off';
const masked = (m) => String(m).replace(/\d(?=(?:\D*\d){3})/g, '•');
const codeHash = (inv, code) => sha256(`invite-mobile:${inv.id}:${code}`);

const router = Router();


async function loadInvite(token) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new HttpError(404, 'INVITE_INVALID', 'This invite link is not valid.');
  const inv = (
    await query(
      `SELECT i.*, u.name, u.email, u.mobile, u.role, u.status AS user_status, u.clinic_id, c.display_name AS clinic_name, c.slug, c.logo_path, c.status AS clinic_status,
              r.name AS role_name
         FROM clinic_invites i JOIN clinic_users u ON u.id = i.clinic_user_id JOIN clinics c ON c.id = u.clinic_id
         LEFT JOIN clinic_roles r ON r.clinic_id = u.clinic_id AND r.key = u.role
        WHERE i.token_hash = $1`,
      [sha256(token)],
    )
  ).rows[0];
  // Owners are invited by CareDayDesk; everyone else by their clinic, from Staff & roles.
  const resender = !inv || ['owner', 'admin'].includes(inv.role) ? 'CareDayDesk support' : 'your clinic admin';
  if (!inv || inv.revoked_at) {
    throw new HttpError(404, 'INVITE_INVALID', `This invite link is no longer valid. A newer link may have been sent; check your email or ask ${resender} to resend it.`);
  }
  if (inv.accepted_at || inv.user_status === 'active') {
    throw new HttpError(409, 'INVITE_USED', 'This invite was already used. Sign in to your clinic workspace instead.', { signInUrl: clinicAppLink(inv.slug, '/sign-in') });
  }
  if (new Date(inv.expires_at) < new Date()) {
    throw new HttpError(410, 'INVITE_EXPIRED', `This invite link has expired (links last 7 days). Ask ${resender} to resend it.`);
  }
  if (inv.clinic_status === 'suspended') throw new HttpError(403, 'CLINIC_SUSPENDED', 'This clinic workspace is suspended. Contact CareDayDesk support.');
  return inv;
}

router.get('/:token', async (req, res) => {
  const inv = await loadInvite(req.params.token);
  let secret;
  if (inv.pending_totp_secret_enc) secret = decrypt(inv.pending_totp_secret_enc);
  else {
    secret = generateTotpSecret();
    await query('UPDATE clinic_invites SET pending_totp_secret_enc = $1 WHERE id = $2', [encrypt(secret), inv.id]);
  }
  res.json({
    clinic: { name: inv.clinic_name, slug: inv.slug, signInUrl: clinicSignInUrl(inv.slug), logoUrl: inv.logo_path ? uploadUrl(inv.logo_path) : null },
    user: { name: inv.name, email: inv.email, role: inv.role, roleLabel: inv.role === 'admin' ? ROLE_LABELS.admin : inv.role_name ?? ROLE_LABELS[inv.role] ?? inv.role },
    expiresAt: inv.expires_at,
    twoStepRequired: await roleRequires2fa(inv.clinic_id, inv.role),
    // 2-step switched off for clinic staff: no authenticator step at all.
    twoStepOff: !config.clinicTwoStep,
    mobile: mobileStep(inv) ? { masked: masked(inv.mobile), verified: !!inv.mobile_verified_at } : null,
    mfa: await totpEnrollment(secret, inv.email, `CareDayDesk ${inv.clinic_name}`),
  });
});

/** Sends the code to the invite's mobile. */
router.post('/:token/mobile-code', async (req, res) => {
  const inv = await loadInvite(req.params.token);
  if (!mobileStep(inv)) throw new HttpError(409, 'NO_MOBILE_STEP', 'There is no mobile to confirm for this invite.');
  if (inv.mobile_verified_at) return res.json({ verified: true });
  const since = inv.mobile_code_sent_at ? (Date.now() - new Date(inv.mobile_code_sent_at).getTime()) / 1000 : Infinity;
  if (since < RESEND_SECONDS) {
    const wait = Math.ceil(RESEND_SECONDS - since);
    throw new HttpError(429, 'TOO_SOON', `Wait ${wait} seconds before asking for another code.`, { resendAfter: wait });
  }
  if (inv.mobile_code_sends >= 5) throw new HttpError(429, 'TOO_MANY', 'Too many codes for this invite. Ask for the invite to be resent.');
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await query(
    'UPDATE clinic_invites SET mobile_code_hash = $2, mobile_code_sent_at = now(), mobile_code_sends = mobile_code_sends + 1, mobile_code_attempts = 0 WHERE id = $1',
    [inv.id, codeHash(inv, code)],
  );
  const sent = await sendSms({
    to: inv.mobile, clinicId: inv.clinic_id, template: 'clinic.invite_code',
    body: `${code} is your code to join ${inv.clinic_name} on CareDayDesk. It works for ${CODE_MINUTES} minutes. Don't share it.`,
  });
  if (sent.status === 'failed') throw new HttpError(502, 'NOT_SENT', "We couldn't send the code. Try again, or ask for the invite to be resent with the right number.");
  res.json({ sentTo: masked(inv.mobile), resendAfter: RESEND_SECONDS, ...(config.isProd ? {} : { devCode: code }) });
});

/** Checks the code: five tries per code. */
router.post('/:token/mobile-verify', async (req, res) => {
  const inv = await loadInvite(req.params.token);
  if (!mobileStep(inv)) throw new HttpError(409, 'NO_MOBILE_STEP', 'There is no mobile to confirm for this invite.');
  if (inv.mobile_verified_at) return res.json({ verified: true });
  const code = String(req.body?.code ?? '').trim();
  const wrong = (message) => new HttpError(422, 'VALIDATION', 'Check the highlighted fields.', { fields: { mobileCode: message } });
  if (!inv.mobile_code_hash || new Date(inv.mobile_code_sent_at).getTime() + CODE_MINUTES * 60_000 < Date.now()) throw wrong('That code has expired. Send a new one.');
  if (inv.mobile_code_attempts >= 5) throw wrong('Too many tries. Send a new code.');
  if (!/^\d{6}$/.test(code) || codeHash(inv, code) !== inv.mobile_code_hash) {
    await query('UPDATE clinic_invites SET mobile_code_attempts = mobile_code_attempts + 1 WHERE id = $1', [inv.id]);
    throw wrong("That code didn't match. Check the SMS and try again.");
  }
  await query('UPDATE clinic_invites SET mobile_verified_at = now(), mobile_code_hash = NULL WHERE id = $1', [inv.id]);
  res.json({ verified: true });
});

router.post('/:token/accept', async (req, res) => {
  const body = parse(
    z.object({
      password: strongPassword,
      twoStep: z.enum(['app', 'later']).default('app'),
      code: z.string().trim().optional(),
      agree: z.literal(true, { error: 'Agree to keep patient information confidential' }),
    }),
    req.body,
  );
  const inv = await loadInvite(req.params.token);
  if (mobileStep(inv) && !inv.mobile_verified_at) {
    throw new HttpError(422, 'VALIDATION', 'Check the highlighted fields.', { fields: { mobileCode: 'Confirm your mobile number first' } });
  }
  const withApp = body.twoStep === 'app';
  if (!withApp && (await roleRequires2fa(inv.clinic_id, inv.role))) {
    throw new HttpError(422, 'VALIDATION', 'Check the highlighted fields.', { fields: { twoStep: 'Your role needs 2-step sign-in. Set it up with your authenticator app.' } });
  }
  let secret = null;
  if (withApp) {
    if (!/^\d{6}$/.test(body.code ?? '')) {
      throw new HttpError(422, 'VALIDATION', 'Check the highlighted fields.', { fields: { code: 'Enter the 6-digit code from your authenticator app' } });
    }
    if (!inv.pending_totp_secret_enc) throw new HttpError(409, 'RELOAD', 'Reload the page and scan the QR code again.');
    secret = decrypt(inv.pending_totp_secret_enc);
    if (verifyTotp(secret, body.code) == null) {
      throw new HttpError(422, 'VALIDATION', 'Check the highlighted fields.', { fields: { code: "That code didn't work. Codes change every 30 seconds." } });
    }
  }
  const passwordHash = await hashPassword(body.password);
  const backupCodes = withApp ? generateBackupCodes() : [];
  await tx(async (c) => {
    const claimed = await c.query(
      `UPDATE clinic_invites SET accepted_at = now(), pending_totp_secret_enc = NULL, token_enc = NULL WHERE id = $1 AND accepted_at IS NULL RETURNING id`,
      [inv.id],
    );
    if (!claimed.rowCount) throw new HttpError(409, 'INVITE_USED', 'This invite was already used.');
    await c.query(
      `UPDATE clinic_users SET password_hash = $2, totp_secret_enc = $3, totp_enabled = $4, totp_last_counter = NULL, status = 'active',
              activated_at = now(), confidentiality_agreed_at = now(), mobile_verified_at = coalesce($5, mobile_verified_at)
        WHERE id = $1`,
      [inv.clinic_user_id, passwordHash, secret ? encrypt(secret) : null, withApp, inv.mobile_verified_at],
    );
    await c.query('DELETE FROM clinic_user_backup_codes WHERE clinic_user_id = $1', [inv.clinic_user_id]);
    for (const code of backupCodes) {
      await c.query('INSERT INTO clinic_user_backup_codes (clinic_user_id, code_hash) VALUES ($1, $2)', [inv.clinic_user_id, hashBackupCode(code)]);
    }
    if (inv.role === 'owner') {
      await c.query(`UPDATE clinics SET onboarding = onboarding || '{"invite_accepted": true}'::jsonb WHERE id = $1`, [inv.clinic_id]);
    }
    await audit(
      { actorType: 'clinic_user', actorId: inv.clinic_user_id, action: 'clinic.invite_accepted', clinicId: inv.clinic_id, meta: { role: inv.role, twoStep: withApp ? 'authenticator app' : 'not now' }, ip: clientIp(req) },
      c,
    );
    await staffJoined(c, inv.clinic_id, { userId: inv.clinic_user_id, invitedBy: inv.invited_by_user });
  });
  res.json({ backupCodes, twoStep: withApp, signInUrl: clinicAppLink(inv.slug, '/sign-in'), clinic: { name: inv.clinic_name } });
});

export default router;
