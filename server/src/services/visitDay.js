// The patient's side of a visit: "I'm here" or "running late" on the day, their queue number and how many are before
// them, and how the visit was afterwards (seen by the clinic only).
import crypto from 'node:crypto';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { localParts } from '../lib/zonedTime.js';
import { ownIds } from './ownScope.js';
import { lowRating, patientSaid } from './notifyEvents.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const FEEDBACK_DAYS = 30;
export const LATE_MINUTES = [5, 10, 15, 20, 30];

async function bookingOf(account, id) {
  const a = isUuid(id) && (await query('SELECT a.*, c.timezone, c.phone AS clinic_phone FROM appointments a JOIN clinics c ON c.id = a.clinic_id WHERE a.id = $1 AND a.account_id = $2', [id, account.id])).rows[0];
  if (!a) throw new HttpError(404, 'NOT_FOUND', 'That booking isn’t on your account.');
  return a;
}

/** POST /portal/bookings/:id/arrival { status: 'here' | 'late', minutes? }: tells the desk; checking in stays with the desk. */
export async function sayArrival(account, id, body = {}, ip = null) {
  const a = await bookingOf(account, id);
  const tz = a.timezone || 'UTC';
  if (a.status !== 'confirmed') throw new HttpError(409, 'WRONG_STATUS', a.status === 'arrived' ? 'You’re checked in already.' : 'This booking isn’t waiting for you any more.');
  if (localParts(a.starts_at, tz).date !== localParts(new Date(), tz).date) throw new HttpError(409, 'NOT_TODAY', 'You can tell the clinic on the day of your visit.');
  const late = body.status === 'late';
  if (!late && body.status !== 'here') throw validationError({ status: 'Choose one' });
  if (late && !LATE_MINUTES.includes(Number(body.minutes))) throw validationError({ minutes: 'Choose how late' });
  await query(`UPDATE appointments SET arrival_said = $2, arrival_late_min = $3, arrival_said_at = now(), updated_at = now() WHERE id = $1 AND status = 'confirmed'`, [a.id, body.status, late ? Number(body.minutes) : null]);
  await audit({ actorType: 'patient', actorId: account.id, action: 'appointment.patient_said', clinicId: a.clinic_id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref, note: late ? `Running ${body.minutes} minutes late` : 'Here' } });
  // Pressed again with the same answer: the desk knows already.
  if (a.arrival_said !== body.status || (late && a.arrival_late_min !== Number(body.minutes))) await patientSaid(null, a.id, { late: late ? Number(body.minutes) : null });
  return { ok: true };
}

/** For today's checked-in bookings: { [appointmentId]: how many of the same practitioner's arrived patients go first }. */
export async function aheadOf(appointmentIds) {
  if (!appointmentIds.length) return new Map();
  const rows = (await query(
    `SELECT a.id, (SELECT count(*)::int FROM appointments b
                    WHERE b.practitioner_id = a.practitioner_id AND b.clinic_id = a.clinic_id AND b.token_day = a.token_day AND b.status = 'arrived' AND b.id <> a.id
                      AND (NOT b.urgent, b.starts_at, b.token_no) < (NOT a.urgent, a.starts_at, a.token_no)) AS ahead
       FROM appointments a WHERE a.id = ANY($1) AND a.status = 'arrived'`,
    [appointmentIds],
  )).rows;
  return new Map(rows.map((r) => [r.id, r.ahead]));
}

/**
 * For checked-in bookings still waiting: { [appointmentId]: path of their practitioner's waiting-room screen }, which
 * shows queue numbers only. The clinic's key is made here if nobody at the desk has opened the screens yet.
 */
export async function queuePathsOf(appointmentIds) {
  if (!appointmentIds.length) return new Map();
  const read = async () => (await query(
    `SELECT a.id, a.clinic_id, a.practitioner_id, c.slug, c.queue_key FROM appointments a JOIN clinics c ON c.id = a.clinic_id
       JOIN clinic_users u ON u.id = a.practitioner_id AND u.is_practitioner AND u.status = 'active'
      WHERE a.id = ANY($1) AND a.status = 'arrived' AND a.token_no IS NOT NULL`,
    [appointmentIds],
  )).rows;
  let rows = await read();
  const without = [...new Set(rows.filter((r) => !r.queue_key).map((r) => r.clinic_id))];
  for (const id of without) await query('UPDATE clinics SET queue_key = $2 WHERE id = $1 AND queue_key IS NULL', [id, crypto.randomBytes(12).toString('hex')]);
  if (without.length) rows = await read();
  return new Map(rows.map((r) => [r.id, `/queue/${r.slug}/${r.queue_key}/${r.practitioner_id}`]));
}

/** The account's follow-ups that are due soon and not booked: [{ id, label, date, clinic, slug, patient, serviceId }]. */
export async function followUpsOf(account) {
  return (await query(
    `SELECT r.id, r.label, to_char(r.remind_on, 'YYYY-MM-DD') AS date, c.display_name AS clinic, c.slug, p.name AS patient, p.relation, s.id AS service_id
       FROM patient_recalls r JOIN patients p ON p.id = r.patient_id JOIN clinics c ON c.id = r.clinic_id
       LEFT JOIN clinic_services s ON s.id = r.service_id AND s.is_active AND s.online_booking
      WHERE p.account_id = $1 AND p.removed_at IS NULL AND r.status = 'due' AND c.status = 'active' AND r.remind_on <= current_date + 30
        AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.clinic_id = r.clinic_id AND a.patient_id = r.patient_id AND a.status = 'confirmed' AND a.starts_at > now())
      ORDER BY r.remind_on LIMIT 5`,
    [account.id],
  )).rows.map((r) => ({ id: r.id, label: r.label, date: r.date, clinic: r.clinic, slug: r.slug, patient: r.patient, forSelf: r.relation === 'self', serviceId: r.service_id }));
}

// ---------------------------------------------------------------- how the visit was
export const mayRate = (a, now = Date.now()) => a.status === 'completed' && now - new Date(a.starts_at).getTime() < FEEDBACK_DAYS * 86_400_000;

/** POST /portal/bookings/:id/feedback { rating, comment } */
export async function giveFeedback(account, id, body = {}, ip = null) {
  const a = await bookingOf(account, id);
  if (!mayRate(a)) throw new HttpError(409, 'NOT_NOW', 'You can rate a visit once it is over, for 30 days.');
  const rating = Number(body.rating);
  const comment = String(body.comment ?? '').trim();
  const errors = {};
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) errors.rating = 'Choose 1 to 5 stars';
  if (comment.length > 1000) errors.comment = 'Use at most 1000 characters';
  if (Object.keys(errors).length) throw validationError(errors);
  const r = await query(
    'INSERT INTO visit_feedback (appointment_id, clinic_id, patient_id, rating, comment) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (appointment_id) DO NOTHING',
    [a.id, a.clinic_id, a.patient_id, rating, comment || null],
  );
  if (!r.rowCount) throw new HttpError(409, 'ALREADY_RATED', 'You’ve rated this visit already. Thank you.');
  await audit({ actorType: 'patient', actorId: account.id, action: 'appointment.rated', clinicId: a.clinic_id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref } });
  if (rating <= 2) await lowRating(null, a.clinic_id, { rating });
  return { ok: true };
}

/** GET /feedback?days=&practitioner=: for those who see reports (all) and patients, and practitioners (their own patients). It names the patients. */
export async function clinicFeedback(clinic, user, q = {}) {
  const view = [false, 'none', undefined].includes(user.permissions?.['patients.view']) ? null : user.permissions?.['reports.view'];
  const own = view === 'all' ? null : view === 'own' || user.isPractitioner ? await ownIds(user) : undefined;
  if (own === undefined) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include patient feedback.');
  const days = [30, 90, 365].includes(Number(q.days)) ? Number(q.days) : 90;
  const who = isUuid(q.practitioner) ? q.practitioner : null;
  const tz = clinic.timezone || 'UTC';
  const rows = (await query(
    `SELECT f.rating, f.comment, f.created_at, a.id, a.starts_at, a.practitioner_id, coalesce(u.display_name, u.name) AS practitioner, coalesce(a.service_label, s.name) AS service, p.id AS patient_id, p.name AS patient
       FROM visit_feedback f JOIN appointments a ON a.id = f.appointment_id JOIN clinic_users u ON u.id = a.practitioner_id JOIN clinic_services s ON s.id = a.service_id JOIN patients p ON p.id = f.patient_id
      WHERE f.clinic_id = $1 AND f.created_at > now() - make_interval(days => $2) AND ($3::uuid[] IS NULL OR a.practitioner_id = ANY($3))
      ORDER BY f.created_at DESC LIMIT 1000`,
    [clinic.id, days, own],
  )).rows;
  const by = new Map();
  for (const r of rows) {
    const p = by.get(r.practitioner_id) ?? { id: r.practitioner_id, name: r.practitioner, sum: 0, count: 0 };
    p.sum += r.rating;
    p.count += 1;
    by.set(r.practitioner_id, p);
  }
  const shown = who ? rows.filter((r) => r.practitioner_id === who) : rows;
  const avg = (sum, n) => (n ? Math.round((sum / n) * 10) / 10 : null);
  return {
    days, count: shown.length, average: avg(shown.reduce((s, r) => s + r.rating, 0), shown.length),
    spread: [5, 4, 3, 2, 1].map((n) => ({ rating: n, count: shown.filter((r) => r.rating === n).length })),
    practitioners: [...by.values()].map((p) => ({ id: p.id, name: p.name, count: p.count, average: avg(p.sum, p.count) })).sort((a, b) => a.name.localeCompare(b.name)),
    items: shown.slice(0, 200).map((r) => ({
      id: r.id, rating: r.rating, comment: r.comment ?? '', date: localParts(r.created_at, tz).date, visitDate: localParts(r.starts_at, tz).date, practitioner: r.practitioner, service: r.service, patient: { id: r.patient_id, name: r.patient },
    })),
  };
}
