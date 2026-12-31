// Upcoming bookings a change leaves out (A02.2, A03.5a, A03.6, A03.7). Nothing here cancels on its own: new hours,
// leave or a holiday only list the bookings that no longer fit, for the desk to move or keep. A practitioner who is
// deactivated or stops being bookable must first have each upcoming booking moved to someone else or cancelled (the
// patient is told).
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { localParts, mins } from '../lib/zonedTime.js';
import { clinicNow, emergencySessionsOn, loadBookingData, offering, sessionsOn } from './availability.js';
import { limitOf, mayTouch, setStatus, whenOf } from './desk.js';
import { queueMessage, sendForAppointment } from './messages.js';
import { appointmentChanged, tellPatient } from './notifyEvents.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const lockClinic = (t, clinicId) => t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`booking:${clinicId}`]);

const UPCOMING = `
  SELECT a.id, a.ref, a.starts_at, a.ends_at, a.busy_until, a.service_id, a.extra_service_ids, a.practitioner_id, a.care_specialty, s.kind AS service_kind, p.name AS patient, coalesce(a.service_label, s.name) AS service,
         coalesce(u.display_name, u.name) AS practitioner
    FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinic_users u ON u.id = a.practitioner_id
    LEFT JOIN patients p ON p.id = a.patient_id
   WHERE a.clinic_id = $1 AND a.status = 'confirmed' AND a.starts_at > now()`;

const rowJson = (clinic, r) => {
  const w = whenOf(clinic, r.starts_at);
  return { id: r.id, ref: r.ref, date: w.date, time: w.time, when: w.label, patient: r.patient ?? 'Patient', service: r.service, practitioner: r.practitioner, practitionerId: r.practitioner_id };
};

/** Does the practitioner work right through the booking (their sessions that day, after leave and holidays)? */
function covered(data, p, r) {
  const s = localParts(new Date(r.starts_at).getTime(), data.tz);
  const e = localParts(new Date(r.ends_at).getTime(), data.tz);
  const from = mins(s.time);
  const to = s.date === e.date ? mins(e.time) : 24 * 60;
  const sessions = r.service_kind === 'emergency' ? [...sessionsOn(data, p, s.date), ...emergencySessionsOn(data, p, s.date)] : sessionsOn(data, p, s.date);
  return sessions.some((x) => mins(x.from) <= from && to <= mins(x.to));
}
/** Free for the booking: working then, and no other booking of theirs overlaps it. */
function freeFor(data, p, r) {
  if (!covered(data, p, r)) return false;
  const start = new Date(r.starts_at).getTime();
  const until = new Date(r.busy_until).getTime();
  return !data.appointments.some((a) => a.id !== r.id && a.practitioner_id === p.id && a.start < until && a.until > start);
}

/** Who else can do it: every service of the visit; an emergency or "Others" visit goes by the kind of care it needs. */
const colleagues = (data, r) => offering(data, { id: r.service_id, kind: r.service_kind, care: r.care_specialty, ids: [r.service_id, ...(r.extra_service_ids ?? [])] }).filter((p) => p.id !== r.practitioner_id);

async function withData(clinic, rows, db) {
  const today = clinicNow(clinic).date;
  const last = rows.reduce((m, r) => { const d = whenOf(clinic, r.starts_at).date; return d > m ? d : m; }, today);
  return loadBookingData(clinic, today, last, db, { desk: true });
}

/**
 * Upcoming bookings that are now outside their practitioner's hours (one practitioner, or everyone): after new weekly
 * hours, leave or changed hours, or a clinic holiday or shorter day.
 */
/** The same for the person asking: only the bookings their role may see (none for CareDayDesk support). */
export async function outsideHoursFor(clinic, user, opts = {}) {
  const scope = user.support ? 'none' : user.permissions?.['calendar.view'] ?? 'none';
  if (!scope || scope === 'none') return [];
  const limit = await limitOf(user, scope);
  return (await outsideHours(clinic, opts)).filter((r) => mayTouch(limit, r.practitionerId));
}
export async function outsideHours(clinic, { practitionerId = null } = {}) {
  const { rows } = await query(`${UPCOMING} ${practitionerId ? 'AND a.practitioner_id = $2' : ''} ORDER BY a.starts_at`, practitionerId ? [clinic.id, practitionerId] : [clinic.id]);
  if (!rows.length) return [];
  const data = await withData(clinic, rows);
  const byId = new Map(data.practitioners.map((p) => [p.id, p]));
  return rows.filter((r) => { const p = byId.get(r.practitioner_id); return !p || !covered(data, p, r); }).map((r) => rowJson(clinic, r));
}

/** CS-14: upcoming bookings that use a room, before the day it is back in service (or all of them). */
export async function roomBookings(clinic, roomId, untilDate = null) {
  const params = [clinic.id, roomId];
  let until = '';
  if (untilDate) {
    params.push(untilDate, clinic.timezone || 'UTC');
    until = ' AND (a.starts_at AT TIME ZONE $4)::date < $3::date';
  }
  const { rows } = await query(`${UPCOMING} AND $2::uuid = ANY(a.resource_ids)${until} ORDER BY a.starts_at`, params);
  return rows.map((r) => rowJson(clinic, r));
}

export async function countUpcoming(clinicId, practitionerId) {
  return (await query(`SELECT count(*)::int AS n FROM appointments WHERE clinic_id = $1 AND practitioner_id = $2 AND status = 'confirmed' AND starts_at > now()`, [clinicId, practitionerId])).rows[0].n;
}

/** Stops a change that would strand bookings: they have to be moved or cancelled first. */
export async function assertNoUpcoming(clinic, u, what) {
  const n = await countUpcoming(clinic.id, u.id);
  if (n) {
    throw new HttpError(409, 'HAS_APPOINTMENTS', `${u.name} has ${n} upcoming appointment${n === 1 ? '' : 's'}. Move each one to another practitioner or cancel it before ${what}.`);
  }
}

/** A practitioner's upcoming bookings, each with who else offers the service and is free then. */
export async function upcomingFor(clinic, practitionerId) {
  const { rows } = await query(`${UPCOMING} AND a.practitioner_id = $2 ORDER BY a.starts_at`, [clinic.id, practitionerId]);
  if (!rows.length) return { appointments: [] };
  const data = await withData(clinic, rows);
  return {
    appointments: rows.map((r) => ({
      ...rowJson(clinic, r),
      alternatives: colleagues(data, r).filter((p) => freeFor(data, p, r))
        .map((p) => ({ id: p.id, name: p.display_name || p.name })),
    })),
  };
}

/** Moves one upcoming booking to another practitioner at the same time (checked again under the clinic lock), or cancels it. */
export async function handleUpcoming(ctx, practitionerId, appointmentId, body) {
  const { clinic, user, ip } = ctx;
  const own = isUuid(appointmentId)
    ? (await query(`${UPCOMING} AND a.practitioner_id = $2 AND a.id = $3`, [clinic.id, practitionerId, appointmentId])).rows[0]
    : null;
  if (!own) throw new HttpError(404, 'NOT_FOUND', 'That appointment was already moved or cancelled.');
  if (body?.action === 'cancel') {
    const r = await setStatus(ctx, own.id, { action: 'cancel', reason: 'Practitioner unavailable' });
    return { ...(await upcomingFor(clinic, practitionerId)), done: `Cancelled ${own.patient ?? 'the'} appointment on ${rowJson(clinic, own).when}.`, sent: r.sent ?? null };
  }
  if (body?.action !== 'move') throw validationError({ action: 'Choose to move or cancel it' });
  const toId = String(body?.to ?? '');
  const moved = await tx(async (t) => {
    await lockClinic(t, clinic.id);
    const r = (await t.query(`${UPCOMING} AND a.practitioner_id = $2 AND a.id = $3`, [clinic.id, practitionerId, own.id])).rows[0];
    if (!r) throw new HttpError(404, 'NOT_FOUND', 'That appointment was already moved or cancelled.');
    const data = await withData(clinic, [r], t);
    const p = colleagues(data, r).find((x) => x.id === toId);
    if (!p) throw validationError({ to: 'Choose a practitioner who offers this service' });
    if (!freeFor(data, p, r)) throw new HttpError(409, 'TAKEN', `${p.display_name || p.name} is no longer free then. Choose someone else or cancel it.`);
    await t.query('UPDATE appointments SET practitioner_id = $2, chose_practitioner = false, overlap_ok = false, updated_at = now() WHERE id = $1', [r.id, p.id]);
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'appointment.reassigned', clinicId: clinic.id, targetType: 'appointment', targetId: r.id, ip,
      meta: { ref: r.ref, from: r.practitioner, to: p.display_name || p.name },
    }, t);
    await queueMessage(t, clinic.id, 'booking_moved', { appointmentId: r.id });
    await appointmentChanged(t, r.id, 'moved', { actorId: user.id, was: practitionerId });
    await tellPatient(t, r.id, 'moved');
    return { r, name: p.display_name || p.name };
  });
  const { sent } = await sendForAppointment(clinic, 'booking_moved', own.id);
  return { ...(await upcomingFor(clinic, practitionerId)), done: `Moved ${moved.r.patient ?? 'the'} appointment on ${rowJson(clinic, moved.r).when} to ${moved.name}.`, sent };
}
