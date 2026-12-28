// Support access (PA-23): an admin asks to look at a clinic's workspace and says why; the clinic's owner allows it (for
// the hours asked) or declines; the admin then opens the clinic app, view only: setup and staff pages, never patients,
// visits, bills or messages. The owner can end it at any time, and every step is in the clinic's audit log.
import { z } from 'zod';
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { HttpError, conflict, parse } from '../lib/http.js';
import { supportAsked } from './notifyEvents.js';

const LIVE = `(status = 'requested' OR (status = 'approved' AND expires_at > now()))`;
const HOURS = [1, 4, 24];
const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
/** An approval that ran out reads "expired". */
const stateOf = (r) => (r.status === 'approved' && new Date(r.expires_at) <= new Date() ? 'expired' : r.status);
const json = (r) => ({
  id: r.id, reason: r.reason, hours: r.hours, status: stateOf(r), requestedBy: r.requested_by_name ?? null, createdAt: r.created_at, expiresAt: r.expires_at,
});
const SELECT = 'SELECT r.*, a.name AS requested_by_name FROM support_access_requests r LEFT JOIN admins a ON a.id = r.requested_by';

/** The request that is waiting or allowed now, or null. */
export async function liveSupportRequest(clinicId) {
  const r = (await query(`${SELECT} WHERE r.clinic_id = $1 AND ${LIVE.replaceAll('status', 'r.status').replace('expires_at', 'r.expires_at')} ORDER BY r.created_at DESC LIMIT 1`, [clinicId])).rows[0];
  return r ? json(r) : null;
}

/** The clinic's last requests, for Audit & data. */
export async function supportRequests(clinicId) {
  return (await query(`${SELECT} WHERE r.clinic_id = $1 ORDER BY r.created_at DESC LIMIT 5`, [clinicId])).rows.map(json);
}

export async function requestSupport({ clinic, admin, ip }, body) {
  const v = parse(z.object({
    reason: z.string().trim().min(5, 'Say why, in a few words (the clinic reads it)').max(300, 'Use at most 300 characters'),
    hours: z.coerce.number().refine((h) => HOURS.includes(h), 'Choose how long'),
  }), body ?? {});
  return tx(async (t) => {
    await t.query('SELECT 1 FROM clinics WHERE id = $1 FOR UPDATE', [clinic.id]);
    if ((await t.query(`SELECT 1 FROM support_access_requests WHERE clinic_id = $1 AND ${LIVE}`, [clinic.id])).rowCount) throw conflict('There is already a request for this clinic.');
    const r = (await t.query('INSERT INTO support_access_requests (clinic_id, requested_by, reason, hours) VALUES ($1, $2, $3, $4) RETURNING *', [clinic.id, admin.id, v.reason, v.hours])).rows[0];
    await audit({ actorId: admin.id, action: 'support_access.requested', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, meta: v, ip }, t);
    await supportAsked(t, clinic.id, v.reason);
    return json(r);
  });
}

function ownerOnly(user) {
  if (user.role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Only the owner can decide about support access.');
}

/** The owner's answer: action 'allow', 'decline', or 'end' (also while it is open: the admin is out at once). */
export async function decideSupport({ clinic, user, ip }, id, body) {
  ownerOnly(user);
  const action = body?.action;
  const FROM = { allow: 'requested', decline: 'requested', end: 'approved' };
  if (!FROM[action]) throw new HttpError(422, 'VALIDATION', 'Choose what to do.');
  return tx(async (t) => {
    const r = isUuid(id) && (await t.query('SELECT * FROM support_access_requests WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id])).rows[0];
    if (!r) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that request.');
    if (r.status !== FROM[action]) throw conflict('This request was already answered. Reload the page.');
    const set = {
      allow: `status = 'approved', approved_at = now(), expires_at = now() + make_interval(hours => hours)`, decline: `status = 'denied'`, end: `status = 'revoked', expires_at = now()`,
    }[action];
    await t.query(`UPDATE support_access_requests SET ${set}, decided_by = $2 WHERE id = $1`, [r.id, user.id]);
    if (action === 'end') await t.query('DELETE FROM clinic_sessions WHERE support_request_id = $1', [r.id]);
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: `support_access.${{ allow: 'allowed', decline: 'declined', end: 'ended' }[action]}`, clinicId: clinic.id, ip,
      meta: { reason: r.reason, ...(action === 'allow' ? { hours: r.hours } : {}) },
    }, t);
    return { ok: true };
  });
}

/** The admin opens the workspace: a session tied to the permission, which ends with it. Returns its token. */
export async function openSupport({ clinic, admin, ip, userAgent }) {
  const r = (await query(`SELECT * FROM support_access_requests WHERE clinic_id = $1 AND status = 'approved' AND expires_at > now() ORDER BY created_at DESC LIMIT 1`, [clinic.id])).rows[0];
  if (!r) throw new HttpError(403, 'NOT_ALLOWED', 'The clinic hasn’t allowed support access, or the time is over.');
  const token = randomToken();
  await tx(async (t) => {
    const owner = (await t.query(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'owner'`, [clinic.id])).rows[0];
    await t.query(
      `INSERT INTO clinic_sessions (token_hash, clinic_id, clinic_user_id, stage, ip, user_agent, expires_at, support_request_id) VALUES ($1, $2, $3, 'active', $4, $5, least($6, now() + make_interval(hours => $7)), $8)`,
      [sha256(token), clinic.id, owner.id, ip, userAgent, r.expires_at, config.clinicSessionMaxHours, r.id],
    );
    await audit({ actorId: admin.id, action: 'support_access.opened', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, meta: { reason: r.reason }, ip }, t);
  });
  return token;
}

// What support may open: the clinic's setup and its staff, not the pages that show patients.
const SUPPORT_PATHS = /^\/(meta|alerts|notifications|setup|booking-rules|special-bookings|tax|payments|day-summary|forms(\/[^/]+)?|profile(\/specialties)?|hours|rooms|services(\/[^/]+)?|service-form|schedules|staff(\/roles(\/[^/]+)?|\/[^/]+(\/hours)?)?)\/?$/;
/** Refuses everything else, and every change. */
export function guardSupport(req) {
  if (req.method !== 'GET') throw new HttpError(403, 'SUPPORT_VIEW_ONLY', 'Support access is view only.');
  const path = req.originalUrl.split('?')[0].replace(/^.*?\/api\/clinic\/[^/]+/, '');
  if (!SUPPORT_PATHS.test(path)) throw new HttpError(403, 'SUPPORT_VIEW_ONLY', 'Support access doesn’t include this page.');
}
