// The waiting-room screen: who is being seen and who is next, by queue number. It runs on a TV that nobody is signed in
// on, so it is opened by a secret link and shows numbers only: no names, services or reasons. One link shows every
// practitioner; each practitioner also has their own, for a clinic with a waiting room per doctor.
import crypto from 'node:crypto';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { addDays, zonedInstant } from '../lib/zonedTime.js';
import { clinicNow } from './availability.js';
import { logoUrl } from './clinicSettings.js';
import { manageScope } from './desk.js';

/**
 * POST /queue-screen { renew? }: the key of the screens' links, made the first time, and the practitioners who have a
 * screen of their own; `renew` stops every old link working.
 */
export async function queueScreenLink({ clinic, user, ip }, body = {}) {
  if (manageScope(user) !== 'all') throw new HttpError(403, 'FORBIDDEN', 'Only the front desk and managers can open the waiting-room screen.');
  const renew = body.renew === true;
  const fresh = crypto.randomBytes(12).toString('hex');
  const r = (await query(
    `UPDATE clinics SET queue_key = CASE WHEN $3 OR queue_key IS NULL THEN $2 ELSE queue_key END WHERE id = $1 RETURNING queue_key`,
    [clinic.id, fresh, renew],
  )).rows[0];
  if (r.queue_key === fresh) {
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'desk.queue_screen', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { note: renew ? 'New link; the old one stopped working' : 'Link made' } });
  }
  const practitioners = (await query(
    `SELECT id, coalesce(display_name, name) AS name FROM clinic_users WHERE clinic_id = $1 AND is_practitioner AND status = 'active' ORDER BY 2`,
    [clinic.id],
  )).rows;
  return { key: r.queue_key, practitioners };
}

/** GET /portal/queue/:slug/:key[/:practitionerId] (no sign-in): every practitioner's queue, or one's. */
export async function queueScreen(slug, key, only = null) {
  const c = /^[0-9a-f]{24}$/.test(String(key)) && (await query('SELECT * FROM clinics WHERE slug = $1 AND queue_key = $2', [String(slug).toLowerCase(), key])).rows[0];
  if (!c) throw new HttpError(404, 'NOT_FOUND', 'This link no longer works. Patients: open Live queue again from your booking. Clinic staff: open the screen again from Today.');
  const one = only && (/^[0-9a-f-]{36}$/i.test(only) && (await query(
    `SELECT id, coalesce(display_name, name) AS name FROM clinic_users WHERE id = $1 AND clinic_id = $2 AND is_practitioner AND status = 'active'`,
    [only, c.id],
  )).rows[0]);
  if (only && !one) throw new HttpError(404, 'NOT_FOUND', 'This practitioner has no live queue now. Patients: please ask at the front desk. Clinic staff: open another screen from Today.');
  const tz = c.timezone || 'UTC';
  const now = clinicNow(c);
  const rows = (await query(
    `SELECT a.token_no, a.status, a.started_at, a.practitioner_id, coalesce(u.display_name, u.name) AS practitioner,
            (SELECT r.name FROM clinic_rooms r WHERE r.id = ANY(a.resource_ids) AND r.category = 'room' LIMIT 1) AS room
       FROM appointments a JOIN clinic_users u ON u.id = a.practitioner_id
      WHERE a.clinic_id = $1 AND a.starts_at >= $2 AND a.starts_at < $3 AND a.status IN ('arrived', 'in_treatment') AND a.token_no IS NOT NULL
        AND ($4::uuid IS NULL OR a.practitioner_id = $4)
      ORDER BY a.urgent DESC, a.starts_at, a.token_no`,
    [c.id, zonedInstant(now.date, '00:00', tz), zonedInstant(addDays(now.date, 1), '00:00', tz), one?.id ?? null],
  )).rows;
  // A practitioner's own screen always shows them, also with nobody waiting.
  const by = new Map(one ? [[one.id, { practitioner: one.name, room: null, now: [], next: [] }]] : []);
  for (const r of rows) {
    const p = by.get(r.practitioner_id) ?? { practitioner: r.practitioner, room: null, now: [], next: [] };
    by.set(r.practitioner_id, p);
    if (r.status === 'in_treatment') { p.now.push({ token: r.token_no, at: r.started_at }); p.room = r.room ?? p.room; } else p.next.push(r.token_no);
  }
  return {
    clinic: c.display_name, logo: logoUrl(c), date: now.date, timezone: tz, single: !!one,
    practitioners: [...by.values()].sort((a, b) => a.practitioner.localeCompare(b.practitioner)).map((p) => ({ ...p, now: p.now.sort((a, b) => new Date(b.at) - new Date(a.at)).map((x) => x.token) })),
  };
}
