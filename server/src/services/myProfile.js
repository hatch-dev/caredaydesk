// My profile: what a member of staff sees and changes about themselves: their mobile, password and where they are signed
// in. Their name, email and role stay with whoever manages Staff & roles, as the name is printed on signed records.
import { z } from 'zod';
import { query, tx } from '../db.js';
import { config, uploadUrl } from '../config.js';
import { audit } from '../lib/audit.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { strongPassword } from '../lib/passwords.js';
import { checkOwnerMobile } from './clinicSetup.js';
import { digits, refuseStaffMobile } from './contacts.js';
import { deviceOf } from './staff.js';

const PHONE_CHARS = /^\+[\d\s().-]+$/;

export async function myProfile({ clinic, user, session }) {
  const u = (await query(
    `SELECT u.name, u.email, u.mobile, u.is_practitioner, u.display_name, u.qualifications, u.registration_no, u.photo_path, u.totp_enabled
       FROM clinic_users u WHERE u.id = $1 AND u.clinic_id = $2`,
    [user.id, clinic.id],
  )).rows[0];
  if (!u) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find your account.');
  const { rows } = await query(`SELECT id, user_agent, last_seen_at FROM clinic_sessions WHERE clinic_user_id = $1 AND stage = 'active' AND expires_at > now() ORDER BY last_seen_at DESC LIMIT 20`, [user.id]);
  return {
    name: u.name, email: u.email, mobile: u.mobile ?? '', roleLabel: user.roleLabel, photoUrl: u.photo_path ? uploadUrl(u.photo_path) : null, isPractitioner: u.is_practitioner,
    displayName: u.display_name ?? null, qualifications: u.qualifications ?? null, registrationNo: u.registration_no ?? null,
    twoStep: { on: u.totp_enabled, available: config.clinicTwoStep },
    devices: rows.map((s) => ({ id: s.id, device: deviceOf(s.user_agent) ?? 'A browser', lastSeenAt: s.last_seen_at, here: s.id === session.id })),
  };
}

export async function saveMyMobile(ctx, body) {
  const v = parse(z.object({ mobile: z.string({ message: 'Enter your mobile number' }).trim().min(1, 'Enter your mobile number').max(30), mobileCountry: z.string().max(3).optional() }), body);
  const fields = {};
  if (!v.mobile.startsWith('+')) fields.mobile = 'Include the country code, starting with +';
  else if (!PHONE_CHARS.test(v.mobile)) fields.mobile = 'Use digits, spaces, brackets and dashes only';
  else checkOwnerMobile(v, fields);
  if (fields.mobile) throw validationError(fields);
  const rowCount = await tx(async (t) => {
    const was = (await t.query('SELECT mobile FROM clinic_users WHERE id = $1 AND clinic_id = $2', [ctx.user.id, ctx.clinic.id])).rows[0]?.mobile;
    if (digits(was) !== digits(v.mobile)) await refuseStaffMobile(t, ctx.clinic.id, v.mobile, ctx.user.id, { own: true });
    return (await t.query('UPDATE clinic_users SET mobile = $3 WHERE id = $1 AND clinic_id = $2 AND mobile IS DISTINCT FROM $3', [ctx.user.id, ctx.clinic.id, v.mobile])).rowCount;
  });
  if (rowCount) await audit({ actorType: 'clinic_user', actorId: ctx.user.id, action: 'staff.own_mobile', clinicId: ctx.clinic.id, targetType: 'clinic_user', targetId: ctx.user.id, ip: ctx.ip });
  return myProfile(ctx);
}

/** A new password: the current one first (tries are counted, as at 2-step), then every other device is signed out. */
export async function changeMyPassword(ctx, body) {
  const { clinic, user, session } = ctx;
  const v = parse(z.object({ current: z.string({ message: 'Enter your current password' }).min(1, 'Enter your current password').max(200), password: strongPassword }), body);
  const { rowCount } = await query('UPDATE clinic_sessions SET mfa_failures = mfa_failures + 1 WHERE id = $1 AND mfa_failures < $2', [session.id, config.maxMfaFailures]);
  if (!rowCount) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong tries. Sign out and in, then try again.');
  const u = (await query('SELECT password_hash FROM clinic_users WHERE id = $1', [user.id])).rows[0];
  if (!u?.password_hash || !(await verifyPassword(v.current, u.password_hash))) throw validationError({ current: 'That isn’t your current password' });
  if (v.password === v.current) {
    await query('UPDATE clinic_sessions SET mfa_failures = 0 WHERE id = $1', [session.id]);
    throw validationError({ password: 'Choose one you don’t use now' });
  }
  const hash = await hashPassword(v.password);
  await tx(async (t) => {
    await t.query('UPDATE clinic_users SET password_hash = $1 WHERE id = $2', [hash, user.id]);
    await t.query('UPDATE clinic_password_resets SET used_at = now() WHERE clinic_user_id = $1 AND used_at IS NULL', [user.id]);
    await t.query('UPDATE clinic_sessions SET mfa_failures = 0 WHERE id = $1', [session.id]);
    await endOthers(t, ctx);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic_auth.password_changed', clinicId: clinic.id, targetType: 'clinic_user', targetId: user.id, ip: ctx.ip }, t);
  });
  return myProfile(ctx);
}

/** Every other device: signed out, and asked for the 2-step code again. */
async function endOthers(t, { user, session }) {
  const { rowCount } = await t.query('DELETE FROM clinic_sessions WHERE clinic_user_id = $1 AND id <> $2', [user.id, session.id]);
  await t.query('DELETE FROM clinic_trusted_devices WHERE clinic_user_id = $1', [user.id]);
  return rowCount;
}

export async function signOutOthers(ctx) {
  await tx(async (t) => {
    const n = await endOthers(t, ctx);
    await audit({ actorType: 'clinic_user', actorId: ctx.user.id, action: 'clinic_auth.signed_out_others', clinicId: ctx.clinic.id, targetType: 'clinic_user', targetId: ctx.user.id, ip: ctx.ip, meta: { sessions: n } }, t);
  });
  return myProfile(ctx);
}
