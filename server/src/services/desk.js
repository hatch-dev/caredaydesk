// Front desk appointments (R01 Today, R02 Calendar, R03 Book): booking at the desk (a time, a walk-in now, a repeat
// series, or moving a booking), the visit day (check in, send in, complete, no-show, cancel), the waiting list and the
// desk note. Free times come from the same engine as online booking (availability.js), checked again under the same
// clinic lock, but the desk also books practitioners hidden online, services not bookable online, and inside the
// minimum notice. Statuses: confirmed (Scheduled) → arrived → in_treatment → completed; or no_show / cancelled.
import crypto from 'node:crypto';
import { z } from 'zod';
import { pool, query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { withPortalAlerts } from '../lib/portalAlerts.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { addDays, localParts, mins, zonedInstant } from '../lib/zonedTime.js';
import { uploadUrl } from '../config.js';
import { specialtyInfo } from '../catalog.js';
import { policyText } from './bookingRules.js';
import { emergencyTimesText } from './specialBookings.js';
import { assignPractitioner, careChoices, clinicNow, combineServices, clinicalRecordsOn, depositFor, freeRoom, leaveOn, loadBookingData, nextFree, offering, requireCare, rulesOf, sessionsOn, termsNow, termsOf, timesOn } from './availability.js';
import { initials, titleOf, whenLabel } from './portal.js';
import { formsDueFor } from './clinicForms.js';
import { messageSettings, queueMessage, sendForAppointment, sendIntakeRequest } from './messages.js';
import { patientBrief, statusLabel } from './patients.js';
import { ownIds } from './ownScope.js';
import { appointmentChanged, patientArrived, tellPatient } from './notifyEvents.js';
import { offerFreedTime, offerOf, offerTime, settleWaitlist } from './waitlist.js';
import { keepRestOfDeposits, refundDeposit } from './billing.js';
import { chargeMissed } from './invoices.js';
import { depositAmount, lastLink, sendDepositLink } from './payLinks.js';
import { onlinePaymentsOn } from './clinicPayments.js';
import { OFFERED } from '../lib/offered.js';

const lockClinic = (t, clinicId) => t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`booking:${clinicId}`]);
const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
export const DESK_CANCEL_REASONS = ['Patient asked', 'Practitioner unavailable', 'Clinic closed', 'Booked by mistake', 'Other'];
export const REPEAT_WEEKS = [1, 2, 3, 4];
export const RESCHEDULE_REASONS = ['Patient asked', 'Practitioner unavailable', 'Clinic closed', 'Other'];

// ---------------------------------------------------------------- who may do what
function scopeOf(user, key, what) {
  const v = user.permissions?.[key];
  if (!v || v === 'none') throw new HttpError(403, 'FORBIDDEN', `Your role doesn’t include ${what}.`);
  return v;
}
export const calendarScope = (user) => scopeOf(user, 'calendar.view', 'the calendar');
export const manageScope = (user) => scopeOf(user, 'appointments.manage', 'booking appointments');

/** For an 'own' scope: the person and the practitioners they assist (ownScope.js). */
export { ownIds };
/** null (everyone) or the practitioner ids this person may see / manage. */
export const limitOf = async (user, scope) => (scope === 'all' ? null : ownIds(user));
export const mayTouch = (limit, practitionerId) => !limit || limit.includes(practitionerId);

// ---------------------------------------------------------------- formatting
const dayLabel = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const shortDay = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export function whenOf(clinic, instant) {
  const p = localParts(instant, clinic.timezone || 'UTC');
  return { date: p.date, time: p.time, label: `${dayLabel(p.date)}, ${p.time}` };
}
const practitionerName = (p) => p.display_name || p.name;
const money = (n) => (n == null ? null : Number(n));

// ---------------------------------------------------------------- the booking form (R03)
async function deskServices(clinic) {
  return (await query(`SELECT * FROM clinic_services WHERE clinic_id = $1 AND is_active AND ${OFFERED()} ORDER BY specialty, lower(name)`, [clinic.id])).rows;
}
/**
 * The service booked: one id, or several in one visit ("id,id", up to 5, as in the portal: see combineServices).
 * A booking moved with several services (`extraIds`) keeps all of them, even one no longer offered.
 */
async function deskService(clinic, id, extraIds = [], care = null) {
  const ids = String(id ?? '').split(',').filter(Boolean);
  if (!ids.length || !ids.every(isUuid)) throw validationError({ serviceId: 'Choose a service' });
  if (ids.length > 5 || new Set(ids).size !== ids.length) throw validationError({ serviceId: 'Choose up to 5 different services' });
  const rows = (await query(`SELECT * FROM clinic_services WHERE id = ANY($1) AND clinic_id = $2 AND is_active AND ${OFFERED()}`, [ids, clinic.id])).rows;
  const list = ids.map((x) => rows.find((r) => r.id === x));
  if (list.some((x) => !x)) throw validationError({ serviceId: 'Choose a service' });
  if (list.length > 1 && list.some((x) => (x.kind ?? 'regular') !== 'regular')) throw validationError({ serviceId: 'Book an emergency or “Others” visit on its own' });
  const more = extraIds.filter((x) => !ids.includes(x));
  if (more.length) {
    const kept = (await query('SELECT * FROM clinic_services WHERE id = ANY($1) AND clinic_id = $2', [more, clinic.id])).rows;
    list.push(...more.map((x) => kept.find((r) => r.id === x)).filter(Boolean));
  }
  if (care && list.length === 1 && (list[0].kind ?? 'regular') !== 'regular') return { ...list[0], care: String(care) };
  return list.length === 1 ? list[0] : combineServices(list);
}
/** Whoever the desk names sees the patient; the kind of care only limits "any available". */
const namedFor = (service, p) => (p ? { ...service, care: null } : service);
/** A practitioner who offers the service ('any' / empty: null). */
function deskPractitioner(data, service, id) {
  if (!id || id === 'any') return null;
  const p = offering(data, { ...service, care: null }).find((x) => x.id === id);
  if (!p) throw validationError({ practitionerId: 'Choose a practitioner who offers this service' });
  return p;
}
const loadDesk = (clinic, from, to, db = pool) => loadBookingData(clinic, from, to, db, { desk: true });

/** The time this person is holding while they finish a booking (POST /desk/hold), or null once it ended. */
async function deskHold(clinic, user, id, db = { query }) {
  if (!isUuid(id)) return null;
  return (await db.query(
    `SELECT * FROM appointments WHERE id = $1 AND clinic_id = $2 AND booked_by = $3 AND source = 'desk' AND status = 'held' AND hold_expires_at > now()`,
    [id, clinic.id, user.id],
  )).rows[0] ?? null;
}
/** What the pickers treat as free: the booking being moved, and the time this person holds. */
const ownSkips = async (clinic, user, q) => [isUuid(q.skip) && q.skip, (await deskHold(clinic, user, q.hold))?.id].filter(Boolean);

async function loadAppt(clinic, id, db = { query }) {
  const a = isUuid(id) ? (await db.query('SELECT * FROM appointments WHERE id = $1 AND clinic_id = $2', [id, clinic.id])).rows[0] : null;
  if (!a || ['held', 'released'].includes(a.status)) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that appointment.');
  return a;
}

/** Inside the free-cancellation window? (The desk may still move or cancel; the patient's deposit follows the policy.) */
/** FD-08: moving a booking inside the cancellation cutoff needs its own permission. */
const mayMoveLate = (user) => user.permissions?.['appointments.late_move'] === true;
const insideCutoff = (clinic, a) => Date.now() > new Date(a.starts_at).getTime() - termsOf(clinic, a).freeCancellationHours * 3_600_000;

/**
 * What the booking panel needs: services, the practitioners who can be booked at the desk, the patient (when booking
 * from their record) and, to reschedule, the booking being moved.
 */
export async function bookForm(clinic, user, { patientId, rescheduleOf } = {}) {
  const scope = manageScope(user);
  const limit = await limitOf(user, scope);
  const today = clinicNow(clinic).date;
  const [services, data] = await Promise.all([deskServices(clinic), loadDesk(clinic, today, today)]);
  data.practitioners = data.practitioners.filter((p) => mayTouch(limit, p.id));
  const rules = rulesOf(clinic);
  let original = null;
  let patient = patientId && isUuid(patientId) ? await patientBrief(clinic, user, patientId) : null;
  if (rescheduleOf) {
    const a = await loadAppt(clinic, rescheduleOf);
    if (!mayTouch(limit, a.practitioner_id)) throw new HttpError(403, 'FORBIDDEN', 'You can only move your own appointments.');
    if (a.status !== 'confirmed') throw new HttpError(409, 'NOT_MOVABLE', `This appointment is ${statusLabel(a.status).toLowerCase()}; only scheduled ones can be moved.`);
    const s = services.find((x) => x.id === a.service_id);
    const w = whenOf(clinic, a.starts_at);
    patient = await patientBrief(clinic, user, a.patient_id);
    original = {
      id: a.id, ref: a.ref, serviceId: a.service_id, serviceIds: [a.service_id, ...(a.extra_service_ids ?? [])], service: a.service_label ?? s?.name ?? '', practitionerId: a.practitioner_id, date: w.date, time: w.time, when: w.label,
      durationMin: Math.round((new Date(a.ends_at) - new Date(a.starts_at)) / 60_000),
      care: a.care_specialty ?? '', note: a.desk_note ?? '', insideCutoff: insideCutoff(clinic, a), mayMoveLate: mayMoveLate(user), freeCancellationHours: termsOf(clinic, a).freeCancellationHours,
      series: a.series_of ? `${a.series_no} of ${a.series_of}` : null,
    };
  }
  return {
    today,
    patient,
    original,
    services: services.map((s) => ({ id: s.id, name: s.name, kind: s.kind ?? 'regular', specialty: s.specialty ? specialtyInfo(s.specialty).label : 'Other', durationMin: s.duration_min, bufferMin: s.buffer_min, price: money(s.price), deposit: depositFor(rules, s), practitioners: offering(data, s).length, care: careChoices(data, s) })),
    emergencyTimes: emergencyTimesText(clinic),
    timezone: clinic.timezone || 'UTC',
    rules: { holdMinutes: rules.checkoutHoldMinutes, policy: policyText(rules) },
    payLinks: onlinePaymentsOn(clinic),
    practitioners: data.practitioners
      .map((p) => ({ id: p.id, name: practitionerName(p), serviceIds: p.service_ids ?? [] })),
    waitlist: rules.waitlist,
    repeatWeeks: REPEAT_WEEKS,
    rescheduleReasons: RESCHEDULE_REASONS,
    currency: clinic.currency || 'INR',
  };
}

// ---------------------------------------------------------------- times and repeat series
function checkDate(date, field = 'date') {
  if (!DATE.test(String(date ?? ''))) throw validationError({ [field]: 'Choose a date' });
  return date;
}

/**
 * The visits of a repeat series from the first one: the same time every N weeks with the same practitioner; a visit
 * that falls on a closed day, their leave or a taken time moves to their next free time within 14 days.
 */
function planSeries(data, service, practitionerId, first, everyDays, count, skip) {
  const out = [];
  const planned = [];
  for (let k = 0; k < count; k++) {
    const want = addDays(first.date, k * everyDays);
    const p = data.practitioners.find((x) => x.id === practitionerId);
    let hit = null;
    let why = null;
    const opts = { practitionerId, skip, notice: 0 };
    const exact = timesOn(data, service, want, opts).times.find((t) => t.time === first.time && t.free);
    if (exact) hit = { date: want, time: first.time };
    else {
      const holiday = data.holidays.get(want);
      why = holiday && !holiday.open_from ? `clinic holiday` : p && leaveOn(data, p, want) ? 'on leave' : sessionsOn(data, p, want).length ? 'taken' : 'not working';
      for (let i = 0; i < 14 && !hit; i++) {
        const d = addDays(want, i);
        const t = timesOn(data, service, d, opts).times.find((x) => x.free && (i > 0 || mins(x.time) > mins(first.time)));
        if (t) hit = { date: d, time: t.time };
      }
    }
    if (hit) {
      // Count this visit as busy so the next ones don't land on it.
      const start = zonedInstant(hit.date, hit.time, data.tz).getTime();
      const until = start + (service.duration_min + service.buffer_min) * 60_000;
      const entry = timesOn(data, service, hit.date, opts).times.find((t) => t.time === hit.time);
      const resources = entry?.resources?.[practitionerId] ?? [];
      const id = `plan-${k}`;
      data.appointments.push({ id, practitioner_id: practitionerId, start, until, resource_ids: resources });
      planned.push(id);
      out.push({ no: k + 1, date: hit.date, time: hit.time, resources, moved: why ? { from: want, why } : null });
    } else out.push({ no: k + 1, date: want, time: first.time, failed: why ?? 'taken' });
  }
  data.appointments = data.appointments.filter((a) => !planned.includes(a.id));
  return out;
}
const seriesLabel = (v) =>
  v.failed
    ? `${shortDay(v.date)} ${v.time} ${v.failed} · no free time within 2 weeks`
    : v.moved
      ? `${shortDay(v.moved.from)} ${v.moved.why} · moved to ${shortDay(v.date)} ${v.time}`
      : `${shortDay(v.date)} ${v.time} ok`;

export const roomNames = (data, ids) => (ids ?? []).map((id) => data.rooms.get(id)?.name).filter(Boolean);

/**
 * The times on a date for the booking panel: { closed, holiday, times: [{ time, free, practitioner, rooms }] }, and
 * with `count` > 1 the planned visits of the series from `time`.
 */
/** The service of a desk booking; moving a booking (skip) takes all of its services. */
async function bookedService(clinic, q) {
  const moving = isUuid(q.skip) ? (await query('SELECT extra_service_ids FROM appointments WHERE id = $1 AND clinic_id = $2', [q.skip, clinic.id])).rows[0] : null;
  return deskService(clinic, q.serviceId, moving?.extra_service_ids ?? [], q.care);
}
const partOf = (time) => (mins(time) < 12 * 60 ? 'Morning' : mins(time) < 17 * 60 ? 'Afternoon' : 'Evening');
const DESK_AHEAD = 30; // days searched for a practitioner's next free time

/**
 * The practitioner step: "any available" and each practitioner (that this user may book for) who offers the service,
 * with their photo, title and next free time, as the portal shows them. The desk books with no minimum notice.
 */
export async function deskPractitioners(clinic, user, q) {
  const limit = await limitOf(user, manageScope(user));
  const service = await bookedService(clinic, q);
  const today = clinicNow(clinic).date;
  const data = await loadDesk(clinic, today, addDays(today, DESK_AHEAD - 1));
  data.practitioners = data.practitioners.filter((p) => mayTouch(limit, p.id));
  const skip = await ownSkips(clinic, user, q);
  const opts = { skip, notice: 0 };
  const any = nextFree(data, service, today, DESK_AHEAD, opts);
  return {
    any: any ? whenLabel(clinic, any) : null,
    practitioners: offering(data, { ...service, care: null }).map((p) => {
      const next = nextFree(data, namedFor(service, p), today, DESK_AHEAD, { ...opts, practitionerId: p.id });
      const name = practitionerName(p);
      return {
        id: p.id, name, initials: initials(name), photoUrl: p.photo_path ? uploadUrl(p.photo_path) : null, title: titleOf(p),
        qualifications: p.qualifications ?? '', languages: p.languages ?? [],
        next: next ? whenLabel(clinic, next) : null, onLeaveUntil: !next ? leaveOn(data, p, today)?.end_date ?? null : null,
      };
    }),
  };
}

/** The time step's day strip: 14 days from `from` (today at the earliest), each open | full | closed | holiday. */
export async function deskDays(clinic, user, q) {
  const limit = await limitOf(user, manageScope(user));
  const service = await bookedService(clinic, q);
  const today = clinicNow(clinic).date;
  const start = DATE.test(String(q.from ?? '')) && q.from > today ? q.from : today;
  const data = await loadDesk(clinic, start, addDays(start, 13));
  data.practitioners = data.practitioners.filter((p) => mayTouch(limit, p.id));
  const p = deskPractitioner(data, service, q.practitionerId);
  const skip = await ownSkips(clinic, user, q);
  const days = [];
  for (let i = 0; i < 14; i++) {
    const date = addDays(start, i);
    const r = timesOn(data, namedFor(service, p), date, { practitionerId: p?.id, skip, notice: 0 });
    const free = r.times.filter((t) => t.free).length;
    days.push({ date, status: r.closed === 'holiday' ? 'holiday' : r.closed ? 'closed' : free ? 'open' : 'full', free, holiday: r.holiday });
  }
  return { from: start, today, days };
}

export async function deskTimes(clinic, user, q) {
  const scope = manageScope(user);
  const limit = await limitOf(user, scope);
  const service = await bookedService(clinic, q);
  const date = checkDate(q.date);
  const everyDays = REPEAT_WEEKS.includes(Number(q.everyWeeks)) ? Number(q.everyWeeks) * 7 : 7;
  const count = Math.min(12, Math.max(1, Number(q.count) || 1));
  const data = await loadDesk(clinic, date, addDays(date, everyDays * (count - 1) + 14));
  data.practitioners = data.practitioners.filter((p) => mayTouch(limit, p.id));
  const p = deskPractitioner(data, service, q.practitionerId);
  const skip = await ownSkips(clinic, user, q);
  const today = clinicNow(clinic);
  const r = timesOn(data, namedFor(service, p), date, { practitionerId: p?.id, skip, notice: 0 });
  const times = r.times
    .filter((t) => date > today.date || (date === today.date && mins(t.time) >= today.minutes))
    .map((t) => {
      if (!t.free) return { time: t.time, free: false, part: partOf(t.time) };
      const who = p?.id ?? assignPractitioner(data, date, t);
      const pr = data.practitioners.find((x) => x.id === who);
      return { time: t.time, free: true, part: partOf(t.time), practitionerId: who, practitioner: practitionerName(pr), rooms: roomNames(data, t.resources[who]) };
    });
  let series = null;
  if (count > 1 && TIME.test(String(q.time ?? ''))) {
    const first = times.find((t) => t.time === q.time && t.free);
    if (first) series = planSeries(data, namedFor(service, p), first.practitionerId, { date, time: q.time }, everyDays, count, skip).map((v) => ({ ...v, label: seriesLabel(v) }));
  }
  return { date, closed: r.closed, holiday: r.holiday, times, series };
}

// ---------------------------------------------------------------- book, walk in, reschedule
/** The booking being moved: still scheduled, and one this person may move. */
async function movable(clinic, user, limit, id) {
  const a = await loadAppt(clinic, id);
  if (a.status !== 'confirmed') throw new HttpError(409, 'NOT_MOVABLE', `This appointment is ${statusLabel(a.status).toLowerCase()}; only scheduled ones can be moved.`);
  if (!mayTouch(limit, a.practitioner_id)) throw new HttpError(403, 'FORBIDDEN', 'You can only move your own appointments.');
  if (insideCutoff(clinic, a) && !mayMoveLate(user)) {
    throw new HttpError(403, 'INSIDE_CUTOFF', 'This booking is inside the cancellation cutoff. Moving it needs the “Move bookings inside the cutoff” permission: ask a manager.');
  }
  return a;
}
function checkFuture(clinic, date, time) {
  checkDate(date);
  if (!TIME.test(String(time ?? ''))) throw validationError({ time: 'Choose a time' });
  const now = clinicNow(clinic);
  if (date < now.date || (date === now.date && mins(time) < now.minutes)) throw validationError({ time: 'Choose a time from now on' });
}
const releaseHold = (db, id) => db.query(`UPDATE appointments SET status = 'released', hold_expires_at = NULL, updated_at = now() WHERE id = $1 AND status = 'held'`, [id]);

/**
 * "Hold … and continue", as in the portal: keeps the time for the clinic's hold minutes while the desk fills in the
 * details, so nobody else (online or at the desk) can take it. `replaceHoldId`: this person's earlier hold, let go.
 */
export async function holdTime({ clinic, user }, body) {
  const limit = await limitOf(user, manageScope(user));
  const q = body ?? {};
  const original = q.rescheduleOf ? await movable(clinic, user, limit, q.rescheduleOf) : null;
  const service = await deskService(clinic, original ? original.service_id : q.serviceId, original?.extra_service_ids ?? [], original ? original.care_specialty : q.care);
  checkFuture(clinic, q.date, q.time);
  const minutes = rulesOf(clinic).checkoutHoldMinutes;
  const { row, data } = await tx(async (t) => {
    await lockClinic(t, clinic.id);
    const prev = await deskHold(clinic, user, q.replaceHoldId, t);
    if (prev) await releaseHold(t, prev.id);
    const loaded = await loadDesk(clinic, q.date, q.date, t);
    loaded.practitioners = loaded.practitioners.filter((p) => mayTouch(limit, p.id));
    const p = deskPractitioner(loaded, service, q.practitionerId);
    if (!p && !original) requireCare(loaded, service);
    const entry = timesOn(loaded, namedFor(service, p), q.date, { practitionerId: p?.id, skip: original ? [original.id] : [], notice: 0 }).times.find((x) => x.time === q.time);
    if (!entry?.free) throw new HttpError(409, 'TAKEN', 'Someone else just took that time. Choose another.');
    const who = p?.id ?? assignPractitioner(loaded, q.date, entry);
    const starts = zonedInstant(q.date, q.time, loaded.tz);
    const ends = new Date(starts.getTime() + service.duration_min * 60_000);
    const made = (await t.query(
      `INSERT INTO appointments (clinic_id, service_id, practitioner_id, chose_practitioner, starts_at, ends_at, busy_until, resource_ids, status,
                                 hold_expires_at, price, deposit, source, booked_by, extra_service_ids, service_label, terms, urgent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'held', now() + make_interval(mins => $9), $10, 0, 'desk', $11, $12, $13, $14, $15) RETURNING *`,
      [
        clinic.id, service.id, who, !!p, starts, ends, new Date(ends.getTime() + service.buffer_min * 60_000), entry.resources[who] ?? [], minutes,
        service.price, user.id, service.ids?.slice(1) ?? [], service.ids ? service.name : null, JSON.stringify(termsNow(clinic)), service.kind === 'emergency',
      ],
    )).rows[0];
    return { row: made, data: loaded };
  });
  const w = whenOf(clinic, row.starts_at);
  return {
    hold: {
      id: row.id, date: w.date, time: w.time, endTime: whenOf(clinic, row.ends_at).time, when: w.label,
      practitionerId: row.practitioner_id, practitioner: practitionerName(data.practitioners.find((p) => p.id === row.practitioner_id)), rooms: roomNames(data, row.resource_ids),
      secondsLeft: Math.max(0, Math.floor((new Date(row.hold_expires_at) - Date.now()) / 1000)),
    },
  };
}
/** The desk left the booking, or changed its service or practitioner: the held time is free again. */
export async function dropHold({ clinic, user }, id) {
  manageScope(user);
  const hold = await deskHold(clinic, user, id);
  if (hold) await releaseHold({ query }, hold.id);
  return { ok: true };
}

/** Allergies and conditions told at booking join the patient's medical alerts (the ones not there yet). */
async function addAlerts(t, clinic, patient, intake) {
  const known = new Set((patient.alerts ?? []).map((a) => a.slice(a.indexOf(':') + 1).trim().toLowerCase()));
  const row = (await t.query('SELECT alerts FROM clinic_patients WHERE clinic_id = $1 AND patient_id = $2 FOR UPDATE', [clinic.id, patient.id])).rows[0];
  const alerts = [...(row?.alerts ?? [])];
  const before = alerts.length;
  for (const [kind, list] of [['allergy', intake.allergies], ['condition', intake.conditions]]) {
    for (const item of list.split(/[,;\n]/).map((x) => x.trim().slice(0, 80)).filter(Boolean)) {
      if (known.has(item.toLowerCase()) || alerts.length >= 20) continue;
      known.add(item.toLowerCase());
      alerts.push({ id: crypto.randomBytes(4).toString('hex'), kind, text: item });
    }
  }
  if (alerts.length > before) await t.query('UPDATE clinic_patients SET alerts = $3, updated_at = now() WHERE clinic_id = $1 AND patient_id = $2', [clinic.id, patient.id, JSON.stringify(alerts)]);
}

const bookSchema = z.object({
  patientId: z.string({ error: 'Choose the patient' }).refine(isUuid, 'Choose the patient'),
  serviceId: z.string({ error: 'Choose a service' }).min(1, 'Choose a service'),
  care: z.string().max(60).default(''), // the kind of care an emergency or "Others" visit needs
  practitionerId: z.string().default('any'),
  mode: z.enum(['scheduled', 'walk_in']).default('scheduled'),
  date: z.string().default(''),
  time: z.string().default(''),
  holdId: z.string().nullable().default(null), // the time held for this booking (POST /desk/hold)
  reason: z.string().trim().max(300, 'Use at most 300 characters').default(''),
  // The health questions, as in the portal.
  allergies: z.string().trim().max(300, 'Use at most 300 characters').default(''),
  conditions: z.string().trim().max(500, 'Use at most 500 characters').default(''),
  note: z.string().trim().max(300, 'Use at most 300 characters').default(''),
  notify: z.boolean().default(true),
  repeat: z.object({ everyWeeks: z.number().int(), count: z.number().int().min(2, 'At least 2 visits').max(12, 'At most 12 visits') }).nullable().default(null),
  rescheduleOf: z.string().nullable().default(null),
  rescheduleReason: z.string().trim().default(''),
  // FD-17: also send a link to pay this deposit online.
  depositAmount: z.union([z.string(), z.number()]).nullable().default(null),
});

/** The patient's contact for messages: their own mobile / email, the account's, or their guardian's. */
export async function contactOf(patientId) {
  return (await query(
    `SELECT p.name, coalesce(p.mobile, acc.mobile, g.mobile, gacc.mobile) AS mobile, coalesce(p.email, acc.email, g.email, gacc.email) AS email
       FROM patients p LEFT JOIN patient_accounts acc ON acc.id = p.account_id
       LEFT JOIN patients g ON g.id = p.guardian_id LEFT JOIN patient_accounts gacc ON gacc.id = g.account_id
      WHERE p.id = $1`,
    [patientId],
  )).rows[0];
}

/** Booking confirmation (or "moved"), with the rest of a series listed; then the intake form request. */
async function notifyBooked(clinic, rows, service, moved) {
  const repeats = rows.length > 1 ? ` (and ${rows.length - 1} more: ${rows.slice(1).map((r) => whenOf(clinic, r.starts_at).label).join('; ')})` : '';
  const { sent } = await sendForAppointment(clinic, moved ? 'booking_moved' : 'booking_confirmed', rows[0].id, { repeats });
  if (!moved) await sendIntakeRequest(clinic, rows[0].id, (await formsDueFor([rows[0].id])).get(rows[0].id));
  for (const r of rows) {
    await query(`UPDATE appointments SET reminders = coalesce(reminders, '{}'::jsonb) || $2 WHERE id = $1`, [r.id, JSON.stringify({ sentBy: sent })]);
  }
  return sent;
}

/** Is the practitioner, or a room or equipment, already taken in this stretch? (`start`, `until`: ms) */
export function clashes(data, practitionerId, resources, start, until) {
  const during = data.appointments.filter((a) => a.start < until && a.until > start);
  if (during.some((a) => a.practitioner_id === practitionerId)) return true;
  return (resources ?? []).some((id) => {
    const room = data.rooms.get(id);
    const takes = room?.category === 'room' ? Math.max(1, room.capacity ?? 1) : 1;
    return during.filter((a) => (a.resource_ids ?? []).includes(id)).length >= takes;
  });
}

/** A walk-in: now, with the practitioner (or whoever offering the service is working now and least busy today). */
function walkInPractitioner(data, service, p, today) {
  if (p) return p.id;
  const now = clinicNow(data.clinic).minutes;
  const who = offering(data, service);
  const working = who.filter((x) => sessionsOn(data, x, today.date).some((s) => mins(s.from) <= now && now < mins(s.to)));
  const pick = (working.length ? working : who).map((x) => x.id);
  if (!pick.length) throw validationError({ practitionerId: 'No practitioner offers this service' });
  return assignPractitioner(data, today.date, { who: pick });
}

/**
 * Books at the desk. Scheduled: a free time (and with `repeat`, the whole series); walk-in: now, already arrived;
 * `rescheduleOf`: moves that booking to the new time (the old one is cancelled as "Rescheduled"; its deposit, note
 * and series place move with it). Returns { appointments, skipped, sent }.
 */
export async function bookAppointment({ clinic, user, ip }, body) {
  const scope = manageScope(user);
  const limit = await limitOf(user, scope);
  const v = parse(bookSchema, body ?? {});
  const patient = await patientBrief(clinic, user, v.patientId);
  const today = clinicNow(clinic);
  let original = null;
  if (v.rescheduleOf) {
    original = await movable(clinic, user, limit, v.rescheduleOf);
    if (original.patient_id !== patient.id) throw new HttpError(409, 'CHANGED', 'That booking is for someone else. Reload the page.');
    if (!RESCHEDULE_REASONS.includes(v.rescheduleReason)) throw validationError({ rescheduleReason: 'Choose a reason' });
    v.mode = 'scheduled';
    v.repeat = null;
  }
  const service = await deskService(clinic, original ? original.service_id : v.serviceId, original?.extra_service_ids ?? [], original ? original.care_specialty : v.care);
  if (!original && !v.reason && service.kind && service.kind !== 'regular') {
    throw validationError({ reason: service.kind === 'emergency' ? 'Write what the emergency is' : 'Write the service they need' });
  }
  if (v.mode === 'walk_in' || original) v.depositAmount = null;
  if (v.depositAmount != null) v.depositAmount = depositAmount(v.depositAmount, service.price);
  if (v.mode === 'walk_in') {
    v.date = today.date;
    v.repeat = null;
  } else checkFuture(clinic, v.date, v.time);
  const everyDays = v.repeat ? (REPEAT_WEEKS.includes(v.repeat.everyWeeks) ? v.repeat.everyWeeks * 7 : null) : 0;
  if (everyDays === null) throw validationError({ 'repeat.everyWeeks': 'Choose how often' });
  const count = v.repeat?.count ?? 1;
  const intake = !original && (v.allergies || v.conditions) ? { allergies: v.allergies, conditions: v.conditions } : null;
  const account = (await query('SELECT account_id FROM patients WHERE id = $1', [patient.id])).rows[0]?.account_id ?? null;

  const { rows } = await tx(async (t) => {
    await lockClinic(t, clinic.id);
    if (original) {
      // Read again now that it is locked: someone may have cancelled, moved or checked it in meanwhile.
      await t.query('SELECT 1 FROM appointments WHERE id = $1 FOR UPDATE', [original.id]);
      const now = await loadAppt(clinic, original.id, t);
      if (now.status !== 'confirmed') throw new HttpError(409, 'NOT_MOVABLE', `This appointment is ${statusLabel(now.status).toLowerCase()} now, so it can’t be moved.`);
      original = now;
    }
    // Let go of the held time in the same step, so it is free for this booking and nobody gets in between.
    const held = await deskHold(clinic, user, v.holdId, t);
    if (held) await releaseHold(t, held.id);
    const data = await loadDesk(clinic, v.date, addDays(v.date, everyDays * (count - 1) + 14), t);
    data.practitioners = data.practitioners.filter((p) => mayTouch(limit, p.id));
    const p = deskPractitioner(data, service, v.practitionerId);
    if (!p && !original) requireCare(data, service);
    const skip = original ? [original.id] : [];
    let visits;
    if (v.mode === 'walk_in') {
      const who = walkInPractitioner(data, service, p, today);
      visits = [{ no: 1, practitionerId: who, start: new Date(Math.floor(Date.now() / 60_000) * 60_000), resources: service.resource_ids ?? [] }];
      if (!visits[0].resources.length) {
        const from = visits[0].start.getTime();
        visits[0].resources = freeRoom(data, today.date, from, from + (service.duration_min + service.buffer_min) * 60_000) ?? [];
      }
    } else {
      const entry = timesOn(data, namedFor(service, p), v.date, { practitionerId: p?.id, skip, notice: 0 }).times.find((x) => x.time === v.time);
      if (!entry?.free) throw new HttpError(409, 'TAKEN', 'That time isn’t free any more. Choose another.');
      // "Any available" keeps the practitioner shown with the held time.
      const kept = held && entry.who.includes(held.practitioner_id) && held.starts_at.getTime() === zonedInstant(v.date, v.time, data.tz).getTime() ? held.practitioner_id : null;
      const who = p?.id ?? kept ?? assignPractitioner(data, v.date, entry);
      const plan = count > 1 ? planSeries(data, namedFor(service, p), who, { date: v.date, time: v.time }, everyDays, count, skip) : [{ no: 1, date: v.date, time: v.time, resources: entry.resources[who] ?? [] }];
      visits = plan.filter((x) => !x.failed).map((x) => ({ ...x, practitionerId: who, start: zonedInstant(x.date, x.time, data.tz) }));
    }
    const seriesId = visits.length > 1 ? crypto.randomUUID() : original?.series_id ?? null;
    const out = [];
    for (const [i, x] of visits.entries()) {
      const ends = new Date(x.start.getTime() + service.duration_min * 60_000);
      const busy = new Date(ends.getTime() + service.buffer_min * 60_000);
      const walk = v.mode === 'walk_in';
      // A walk-in goes in even when the practitioner or the room is busy: marked, as the database refuses other overlaps.
      const overlap = walk && clashes(data, x.practitionerId, x.resources, x.start.getTime(), busy.getTime());
      out.push((await t.query(
        `INSERT INTO appointments (clinic_id, account_id, patient_id, service_id, practitioner_id, chose_practitioner, starts_at, ends_at, busy_until,
                                   resource_ids, status, confirmed_at, arrived_at, price, deposit, source, booked_by, desk_note, series_id, series_no, series_of,
                                   rescheduled_from, reschedules, extra_service_ids, service_label, reason, terms, overlap_ok, urgent, intake, care_specialty)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30) RETURNING *`,
        [
          clinic.id, account, patient.id, service.id, x.practitionerId, original ? original.chose_practitioner : !!p, x.start, ends, busy,
          x.resources, walk ? 'arrived' : 'confirmed', walk ? new Date() : null, service.price, original ? original.deposit : 0,
          walk ? 'walk_in' : original?.source ?? 'desk', original?.booked_by ?? user.id, v.note || original?.desk_note || null,
          seriesId, visits.length > 1 ? i + 1 : original?.series_no ?? null, visits.length > 1 ? visits.length : original?.series_of ?? null,
          original?.id ?? null, original ? original.reschedules + 1 : 0, service.ids?.slice(1) ?? [], service.ids ? service.name : null, original ? original.reason : v.reason || null,
          // A booking keeps the cancellation rules it was made under, also when it is moved.
          JSON.stringify(original?.terms ?? termsNow(clinic)), overlap, original?.urgent ?? service.kind === 'emergency',
          original?.intake || intake ? JSON.stringify(original?.intake ?? intake) : null,
          // Given to someone of another kind on purpose: no longer kept.
          service.care && data.practitioners.find((y) => y.id === x.practitionerId)?.specialties?.includes(service.care) ? service.care : null,
        ],
      )).rows[0]);
    }
    if (original) {
      await t.query(
        `UPDATE appointments SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'clinic', cancel_reason = 'Rescheduled', updated_at = now() WHERE id = $1`,
        [original.id],
      );
      await t.query(`UPDATE patient_payments SET appointment_id = $2, updated_at = now() WHERE appointment_id = $1 AND (status IN ('paid', 'pending') OR link_id IS NOT NULL)`, [original.id, out[0].id]);
      await t.query('UPDATE payment_links SET appointment_id = $2 WHERE appointment_id = $1', [original.id, out[0].id]);
      // Forms filled in for the booking stay with it.
      await t.query('UPDATE patient_form_responses SET appointment_id = $2 WHERE appointment_id = $1', [original.id, out[0].id]);
    }
    // Booked: no longer waiting for this service, and offers of this time end.
    for (const r of out) await settleWaitlist(t, r);
    // A "remind to book later" (visit step 8) for this service is done once it is booked.
    await t.query(`UPDATE patient_recalls SET status = 'booked' WHERE clinic_id = $1 AND patient_id = $2 AND status = 'due' AND (service_id IS NULL OR service_id = $3)`, [
      clinic.id, patient.id, service.id,
    ]);
    await t.query('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [clinic.id, patient.id]);
    if (intake && user.permissions?.['patients.edit'] === true) await addAlerts(t, clinic, patient, intake);
    const first = whenOf(clinic, out[0].starts_at);
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: original ? 'appointment.rescheduled' : v.mode === 'walk_in' ? 'appointment.walk_in' : 'appointment.booked',
      clinicId: clinic.id, targetType: 'appointment', targetId: out[0].id, ip,
      meta: { ref: out[0].ref, patient: patient.patientNo, service: service.name, when: first.label, visits: out.length, ...(original ? { from: whenOf(clinic, original.starts_at).label, was: original.ref, insideCutoff: insideCutoff(clinic, original), reason: v.rescheduleReason } : {}) },
    }, t);
    if (v.notify) await queueMessage(t, clinic.id, original ? 'booking_moved' : 'booking_confirmed', { appointmentId: out[0].id });
    if (v.mode === 'walk_in') await patientArrived(t, out[0].id, { actorId: user.id, walkIn: true });
    else {
      await appointmentChanged(t, out[0].id, original ? 'moved' : 'booked', { actorId: user.id, visits: out.length });
      if (v.notify) await tellPatient(t, out[0].id, original ? 'moved' : 'booked');
    }
    return { rows: out };
  });
  // A walk-in gets the confirmation too (9.2); the moved booking's old time goes to the waiting list.
  const sent = v.notify ? await notifyBooked(clinic, rows, service, !!original) : [];
  if (original) await offerFreedTime(clinic.id, original);
  // The booking stands even when the link can't be sent: the desk is told why.
  let payLink = null;
  if (v.depositAmount != null) {
    payLink = await sendDepositLink({ clinic, user, ip }, rows[0], v.depositAmount, whenOf(clinic, rows[0].starts_at).label).catch((err) => ({ error: err.message }));
  }
  const names = new Map((await query('SELECT id, coalesce(display_name, name) AS name FROM clinic_users WHERE id = ANY($1)', [[...new Set(rows.map((r) => r.practitioner_id))]])).rows.map((r) => [r.id, r.name]));
  return {
    appointments: rows.map((r) => {
      const w = whenOf(clinic, r.starts_at);
      return { id: r.id, ref: r.ref, date: w.date, time: w.time, endTime: whenOf(clinic, r.ends_at).time, when: w.label, practitioner: names.get(r.practitioner_id), status: r.status, statusLabel: statusLabel(r.status) };
    }),
    skipped: count > 1 ? count - rows.length : 0,
    sent,
    ...(payLink ? { payLink } : {}),
  };
}

/** "Add to waiting list instead": the patient waits for the service (with a practitioner, or anyone). */
export async function addToWaitlist({ clinic, user, ip }, body) {
  manageScope(user);
  if (!rulesOf(clinic).waitlist) throw new HttpError(409, 'NO_WAITLIST', 'The waiting list is turned off in Booking rules.');
  const patient = await patientBrief(clinic, user, body?.patientId);
  if (String(body?.serviceId ?? '').includes(',')) throw validationError({ serviceId: 'The waiting list takes one service at a time' });
  const service = await deskService(clinic, body?.serviceId);
  const today = clinicNow(clinic).date;
  const p = deskPractitioner(await loadDesk(clinic, today, today), service, body?.practitionerId);
  const existing = (await query(
    `SELECT id FROM waitlist_entries WHERE clinic_id = $1 AND patient_id = $2 AND service_id = $3 AND practitioner_id IS NOT DISTINCT FROM $4 AND status = 'waiting'`,
    [clinic.id, patient.id, service.id, p?.id ?? null],
  )).rows[0];
  if (existing) return { id: existing.id, already: true };
  const account = (await query('SELECT account_id FROM patients WHERE id = $1', [patient.id])).rows[0]?.account_id ?? null;
  const row = (await query(
    `INSERT INTO waitlist_entries (clinic_id, account_id, patient_id, service_id, practitioner_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [clinic.id, account, patient.id, service.id, p?.id ?? null],
  )).rows[0];
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'waitlist.added', clinicId: clinic.id, targetType: 'patient', targetId: patient.id, ip, meta: { service: service.name } });
  return { id: row.id, already: false };
}

/**
 * "Offer slot": tells the waiting patient the next free time for their service (by SMS and email) so they can call to
 * take it. The entry stays on the list, marked as offered, until they are booked.
 */
export async function offerWaitlist({ clinic, user, ip }, id) {
  manageScope(user);
  const w = isUuid(id) ? (await query(`SELECT * FROM waitlist_entries WHERE id = $1 AND clinic_id = $2 AND status = 'waiting'`, [id, clinic.id])).rows[0] : null;
  if (!w) throw new HttpError(404, 'NOT_FOUND', 'That person isn’t on the waiting list any more.');
  const service = (await query('SELECT * FROM clinic_services WHERE id = $1', [w.service_id])).rows[0];
  const today = clinicNow(clinic);
  const last = addDays(today.date, 13);
  const firstFree = (data, opts) => {
    for (let i = 0; i < 14; i++) {
      const d = addDays(today.date, i);
      const t = timesOn(data, service, d, { practitionerId: w.practitioner_id, ...opts }).times
        .find((x) => x.free && (d > today.date || mins(x.time) >= today.minutes + 30));
      if (t) return { date: d, time: t.time, practitionerId: w.practitioner_id ?? t.who[0] };
    }
    return null;
  };
  // A time the patient can book from the link in the message; without one, any the desk could give them by phone.
  const online = service.is_active && service.online_booking && clinic.onboarding?.booking_published;
  const hit = (online && firstFree(await loadBookingData(clinic, today.date, last), {}))
    || firstFree(await loadDesk(clinic, today.date, last), { notice: 0 });
  if (!hit) throw new HttpError(409, 'NO_FREE_TIME', `No free time for ${service.name} in the next two weeks.`);
  const when = `${dayLabel(hit.date)}, ${hit.time}`;
  if (!messageSettings(clinic).auto.waitlist_offer.on) throw new HttpError(409, 'MESSAGE_OFF', `Waiting-list offers are turned off in Messages. Call them instead: ${when} is free.`);
  const practitionerId = hit.practitionerId;
  const r = await offerTime(clinic, service, [w], { practitionerId, at: zonedInstant(hit.date, hit.time, clinic.timezone || 'UTC'), by: user.id, ip });
  if (!r.sent.length && !r.later) throw new HttpError(409, 'NO_CONTACT', `The offer couldn’t be sent on any of the patient’s channels. Call them instead: ${when} is free.`);
  return { when, sent: r.sent, ...(r.later ? { later: whenOf(clinic, r.later).label } : {}) };
}

export async function removeFromWaitlist({ clinic, user, ip }, id) {
  manageScope(user);
  const r = isUuid(id) ? await query(`UPDATE waitlist_entries SET status = 'removed', updated_at = now() WHERE id = $1 AND clinic_id = $2 AND status = 'waiting' RETURNING patient_id, contact_name`, [id, clinic.id]) : { rowCount: 0 };
  if (!r.rowCount) throw new HttpError(404, 'NOT_FOUND', 'That person isn’t on the waiting list any more.');
  const w = r.rows[0];
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'waitlist.removed', clinicId: clinic.id, targetType: w.patient_id ? 'patient' : 'waitlist', targetId: w.patient_id ?? id, ip, meta: w.patient_id ? {} : { name: w.contact_name } });
  return { ok: true };
}

// ---------------------------------------------------------------- the visit day
const ACTIONS = {
  check_in: { from: ['confirmed'], to: 'arrived', set: 'arrived_at = now()', label: 'checked in' },
  send_in: { from: ['arrived'], to: 'in_treatment', set: 'started_at = now()', label: 'sent in' },
  undo_check_in: { from: ['arrived'], to: 'confirmed', set: 'arrived_at = NULL, started_at = NULL, called_at = NULL', label: 'put back to scheduled' },
  // Only while the clinic keeps no clinical records here: otherwise signing the visit completes it.
  complete: { from: ['arrived', 'in_treatment'], to: 'completed', set: 'completed_at = now()', label: 'completed' },
  leave: { from: ['arrived'], to: 'cancelled', set: `cancelled_at = now(), cancelled_by = 'patient'`, label: 'marked as left' },
  no_show: { from: ['confirmed'], to: 'no_show', set: null, label: 'marked no-show' },
  undo_no_show: { from: ['no_show'], to: 'confirmed', set: 'deposit_outcome = NULL', label: 'put back to scheduled' },
  cancel: { from: ['confirmed'], to: 'cancelled', set: `cancelled_at = now(), cancelled_by = 'clinic'`, label: 'cancelled' },
};
const LEFT = 'Left without being seen';
/**
 * What this person can do next with an appointment, as the queue's buttons. `may`: { manage, checkIn } for it; someone
 * who records vitals (a nurse) checks in, the rest is for those who manage the bookings.
 */
function actionsFor(a, clinic, may = { manage: true, checkIn: true }) {
  const today = clinicNow(clinic).date;
  const day = whenOf(clinic, a.starts_at).date;
  // A no-show is marked once the clinic's grace time after the start has passed.
  const late = new Date(a.starts_at).getTime() + rulesOf(clinic).noShowGraceMinutes * 60_000 <= Date.now();
  const checkIn = day === today && may.checkIn ? ['check_in'] : [];
  if (!may.manage) return a.status === 'confirmed' ? checkIn : a.status === 'arrived' && may.checkIn ? ['send_in'] : [];
  const complete = clinicalRecordsOn(clinic) ? [] : ['complete'];
  if (a.status === 'confirmed') return [...checkIn, ...(late ? ['no_show'] : []), 'reschedule', 'cancel'];
  if (a.status === 'arrived') return ['send_in', ...complete, ...(a.source === 'walk_in' ? [] : ['undo_check_in']), 'leave'];
  if (a.status === 'in_treatment') return complete;
  // They came after all: the same day, a no-show goes back to scheduled.
  if (a.status === 'no_show') return [...(day === today ? ['undo_no_show'] : []), 'rebook'];
  if (a.status === 'cancelled') return ['rebook'];
  return [];
}

/** Who may do what with an appointment of a practitioner: (practitionerId) → { manage, checkIn }. */
export async function mayOf(user) {
  const manage = user.permissions?.['appointments.manage'] ?? 'none';
  const own = await ownIds(user);
  return (practitionerId) => {
    const mine = own.includes(practitionerId);
    const manages = manage === 'all' || (manage === 'own' && mine);
    return { manage: manages, checkIn: manages || (mine && user.permissions?.['clinical.vitals'] === true) };
  };
}

/** Checked in by mistake: only while nothing was written in the visit, which then goes. */
async function dropEmptyVisit(t, a) {
  const v = (await t.query('SELECT * FROM visits WHERE appointment_id = $1 FOR UPDATE', [a.id])).rows[0];
  if (!v) return;
  const filled = (x) => (Array.isArray(x) ? x.length : x && typeof x === 'object' ? Object.keys(x).length : String(x ?? '').trim()) > 0 || (typeof x === 'string' && x.trim() !== '');
  const used = v.signed_at || [v.complaint, v.history, v.notes, v.vitals, v.diagnoses, v.prescription, v.procedure_draft].some(filled)
    || (await t.query('SELECT 1 FROM patient_documents WHERE visit_id = $1 UNION ALL SELECT 1 FROM treatment_plans WHERE visit_id = $1 UNION ALL SELECT 1 FROM lab_orders WHERE visit_id = $1 UNION ALL SELECT 1 FROM referrals WHERE visit_id = $1 LIMIT 1', [v.id])).rows.length;
  if (used) throw new HttpError(409, 'VISIT_STARTED', 'Something was already recorded in this visit, so the check-in can’t be undone.');
  await t.query('DELETE FROM visits WHERE id = $1', [v.id]);
}

/** A no-show goes back to scheduled only today, while no money moved because of it and no one else has the time. */
async function checkUndoNoShow(t, clinic, a) {
  if (whenOf(clinic, a.starts_at).date !== clinicNow(clinic).date) throw new HttpError(409, 'NOT_TODAY', 'Only a no-show from today can be undone. Book them again instead.');
  if (a.deposit_outcome && a.deposit_outcome !== 'kept') throw new HttpError(409, 'REFUND_STARTED', 'Their deposit is already being refunded, so this can’t be undone. Add them as a walk-in instead.');
  if ((await t.query(`SELECT 1 FROM invoices WHERE missed_appointment_id = $1 AND status <> 'cancelled' LIMIT 1`, [a.id])).rowCount) {
    throw new HttpError(409, 'CHARGED', 'They were already charged for the missed visit. Cancel that invoice in Refunds, or add them as a walk-in.');
  }
  const taken = await t.query(
    `SELECT 1 FROM appointments WHERE practitioner_id = $1 AND id <> $2 AND status IN ('confirmed', 'arrived', 'in_treatment') AND NOT overlap_ok AND starts_at < $4 AND busy_until > $3 LIMIT 1`,
    [a.practitioner_id, a.id, a.starts_at, a.busy_until],
  );
  if (taken.rowCount && !a.overlap_ok) throw new HttpError(409, 'TAKEN', 'Someone else has that time now. Add them as a walk-in instead.');
}

export async function setStatus({ clinic, user, ip }, id, body) {
  const act = ACTIONS[body?.action];
  if (!act) throw validationError({ action: 'Choose what to do' });
  const nurseMay = ['check_in', 'send_in'].includes(body.action) && user.permissions?.['clinical.vitals'] === true;
  if (!nurseMay) manageScope(user);
  const mayDo = await mayOf(user);
  if (body.action === 'complete' && clinicalRecordsOn(clinic)) {
    throw new HttpError(409, 'SIGN_TO_COMPLETE', 'The visit is completed when the practitioner signs it.');
  }
  const reason = String(body?.reason ?? '').trim();
  if (body.action === 'cancel' && !DESK_CANCEL_REASONS.includes(reason)) throw validationError({ reason: 'Choose a reason' });
  const out = await tx(async (t) => {
    // Locked before it is read, so two people acting at once can't both change it.
    if (isUuid(id)) await t.query('SELECT 1 FROM appointments WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id]);
    const a = await loadAppt(clinic, id, t);
    const may = mayDo(a.practitioner_id);
    if (!(nurseMay ? may.checkIn : may.manage)) throw new HttpError(403, 'FORBIDDEN', 'You can only change your own appointments.');
    if (body.action === 'undo_check_in' && a.source === 'walk_in') throw new HttpError(409, 'WRONG_STATUS', 'A walk-in has no booking to go back to. Mark them as left instead.');
    if (!act.from.includes(a.status)) throw new HttpError(409, 'WRONG_STATUS', `This appointment is ${statusLabel(a.status).toLowerCase()}, so it can’t be ${act.label}.`);
    if (body.action === 'check_in' && whenOf(clinic, a.starts_at).date !== clinicNow(clinic).date) throw new HttpError(409, 'NOT_TODAY', 'Only today’s appointments can be checked in.');
    if (body.action === 'undo_no_show') await checkUndoNoShow(t, clinic, a);
    const grace = rulesOf(clinic).noShowGraceMinutes;
    if (body.action === 'no_show' && new Date(a.starts_at).getTime() + grace * 60_000 > Date.now()) {
      throw new HttpError(409, 'NOT_YET', grace ? `An appointment can be marked no-show ${grace} minutes after its start.` : 'An appointment can be marked no-show once its time has started.');
    }
    let depositOutcome = null;
    let charged = null;
    if (body.action === 'no_show') {
      // The clinic's no-show rule (A02.6): keep the deposit, or refund it; "charge" keeps it and the desk bills the rest.
      const paid = (await t.query(`SELECT * FROM patient_payments WHERE appointment_id = $1 AND status = 'paid'`, [a.id])).rows[0];
      if (paid) {
        depositOutcome = termsOf(clinic, a).lateCancel === 'refund' ? await refundDeposit(t, clinic, { appointment: a, payment: paid, why: 'No-show (the clinic refunds no-shows)', by: user.id }) : 'kept';
        await t.query('UPDATE appointments SET deposit_outcome = $2 WHERE id = $1', [a.id, depositOutcome]);
      }
      if (termsOf(clinic, a).lateCancel === 'charge') charged = await chargeMissed(t, clinic, a, { by: user.id, why: 'missed appointment' });
    }
    if (body.action === 'undo_check_in') await dropEmptyVisit(t, a);
    // Without a visit to bill, a paid deposit waits on the patient's account and comes off the invoice reception raises.
    if (body.action === 'complete') await keepRestOfDeposits(t, clinic, a, user.id);
    if (body.action === 'leave') {
      // They came: never billed as missed. A manager decides on the deposit in Refunds.
      const paid = (await t.query(`SELECT * FROM patient_payments WHERE appointment_id = $1 AND status = 'paid'`, [a.id])).rows[0];
      if (paid) depositOutcome = await refundDeposit(t, clinic, { appointment: a, payment: paid, why: LEFT, by: user.id });
      await t.query('UPDATE appointments SET cancel_reason = $2, deposit_outcome = $3 WHERE id = $1', [a.id, LEFT, depositOutcome]);
    }
    if (body.action === 'cancel') {
      const paid = (await t.query(`SELECT * FROM patient_payments WHERE appointment_id = $1 AND status = 'paid'`, [a.id])).rows[0];
      if (paid) {
        // The clinic cancelling refunds the deposit; the patient cancelling late follows the clinic's policy.
        const late = reason === 'Patient asked' && insideCutoff(clinic, a) && termsOf(clinic, a).lateCancel !== 'refund';
        depositOutcome = late ? 'kept' : await refundDeposit(t, clinic, { appointment: a, payment: paid, why: `Cancelled by the clinic: ${reason}`, by: user.id });
      }
      if (reason === 'Patient asked' && insideCutoff(clinic, a) && termsOf(clinic, a).lateCancel === 'charge') {
        charged = await chargeMissed(t, clinic, a, { by: user.id, why: 'cancelled late' });
      }
      await t.query(`UPDATE appointments SET cancel_reason = $2, deposit_outcome = $3 WHERE id = $1`, [a.id, reason, depositOutcome]);
    }
    const row = (await t.query(`UPDATE appointments SET status = $2, ${act.set ? `${act.set}, ` : ''}updated_at = now() WHERE id = $1 RETURNING *`, [a.id, act.to])).rows[0];
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: `appointment.${body.action}`, clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip,
      meta: { ref: a.ref, from: a.status, to: act.to, ...(reason ? { reason } : {}), ...(depositOutcome ? { deposit: depositOutcome } : {}), ...(charged ? { charged } : {}) },
    }, t);
    if (body.action === 'cancel') {
      await queueMessage(t, clinic.id, 'booking_cancelled', { appointmentId: a.id });
      await tellPatient(t, a.id, 'cancelled');
    }
    if (body.action === 'check_in') await patientArrived(t, a.id, { actorId: user.id });
    if (body.action === 'cancel' || body.action === 'no_show') await appointmentChanged(t, a.id, body.action === 'cancel' ? 'cancelled' : 'no_show', { actorId: user.id });
    return { row, depositOutcome, charged };
  });
  const sent = body.action === 'cancel' ? (await sendForAppointment(clinic, 'booking_cancelled', out.row.id)).sent : undefined;
  if (body.action === 'cancel') await offerFreedTime(clinic.id, out.row);
  return { status: out.row.status, statusLabel: statusLabel(out.row.status), ...(body?.action === 'check_in' ? { token: out.row.token_no } : {}), depositOutcome: out.depositOutcome, ...(out.charged ? { charged: out.charged } : {}), ...(sent ? { sent } : {}) };
}

/** POST /appointments/:id/call: the patient is called from the waiting room; the queue shows when, so nobody calls twice. */
export async function callPatient({ clinic, user, ip }, id) {
  const mayDo = await mayOf(user);
  const a = await loadAppt(clinic, id);
  const may = mayDo(a.practitioner_id);
  if (!may.manage && !may.checkIn) throw new HttpError(403, 'FORBIDDEN', 'You can only call your own patients.');
  const row = (await query(`UPDATE appointments SET called_at = now(), updated_at = now() WHERE id = $1 AND status = 'arrived' RETURNING called_at`, [a.id])).rows[0];
  if (!row) throw new HttpError(409, 'WRONG_STATUS', `This appointment is ${statusLabel(a.status).toLowerCase()}, so the patient can’t be called.`);
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'appointment.called', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref } });
  await tellPatient(null, a.id, 'turn');
  return { calledAt: row.called_at };
}

export async function setDeskNote({ clinic, user, ip }, id, body) {
  const scope = manageScope(user);
  const limit = await limitOf(user, scope);
  const a = await loadAppt(clinic, id);
  if (!mayTouch(limit, a.practitioner_id)) throw new HttpError(403, 'FORBIDDEN', 'You can only change your own appointments.');
  const note = String(body?.note ?? '').trim();
  if (note.length > 300) throw validationError({ note: 'Use at most 300 characters' });
  await query('UPDATE appointments SET desk_note = $2, updated_at = now() WHERE id = $1', [a.id, note || null]);
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'appointment.note', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref } });
  return { note };
}

// ---------------------------------------------------------------- one day's appointments (R01 queue, R02 calendar)
export const DAY_SELECT = `
  SELECT a.*, coalesce(a.service_label, s.name) AS service, s.duration_min, coalesce(u.display_name, u.name) AS practitioner,
         p.name AS patient, p.patient_no, to_char(p.date_of_birth, 'YYYY-MM-DD') AS dob, p.allergies, p.conditions, p.account_id AS patient_account, cp.alerts,
         cp.created_at AS patient_since, b.name AS booked_by_name,
         (SELECT json_build_object('signed', v.signed_at IS NOT NULL, 'closed', v.closed_at IS NOT NULL, 'ready', v.ready_at IS NOT NULL) FROM visits v WHERE v.appointment_id = a.id) AS visit,
         (SELECT json_build_object('amount', pp.amount, 'status', pp.status) FROM patient_payments pp
           WHERE pp.appointment_id = a.id AND pp.kind = 'deposit' AND pp.status IN ('paid', 'pending', 'refunded') ORDER BY pp.created_at DESC LIMIT 1) AS payment
    FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinic_users u ON u.id = a.practitioner_id
    LEFT JOIN patients p ON p.id = a.patient_id
    LEFT JOIN clinic_patients cp ON cp.clinic_id = a.clinic_id AND cp.patient_id = a.patient_id
    LEFT JOIN clinic_users b ON b.id = a.booked_by`;

function alertLabels(r) {
  const own = (r.alerts ?? []).map((a) => a.text && `${a.kind === 'allergy' ? 'Allergy' : a.kind === 'condition' ? 'Condition' : 'Alert'}: ${a.text}`).filter(Boolean);
  return r.patient_account ? withPortalAlerts(own, r) : own;
}

export function apptJson(r, clinic, data, today, mayDo = null) {
  const w = whenOf(clinic, r.starts_at);
  const end = whenOf(clinic, r.ends_at);
  const now = Date.now();
  const minutesSince = (at) => (at ? Math.max(0, Math.round((now - new Date(at).getTime()) / 60_000)) : null);
  const age = r.dob ? Number(today.slice(0, 4)) - Number(r.dob.slice(0, 4)) - (today.slice(5) < r.dob.slice(5) ? 1 : 0) : null;
  const held = r.status === 'held';
  return {
    id: r.id, ref: r.ref, date: w.date, time: w.time, endTime: end.time, when: `${w.label} to ${end.time}`,
    startMin: mins(w.time), endMin: w.date === end.date ? mins(end.time) : 24 * 60,
    status: r.status, statusLabel: held ? (r.source === 'desk' ? 'Held at the desk' : 'Held online') : statusLabel(r.status),
    patient: held ? null : { id: r.patient_id, name: r.patient, patientNo: r.patient_no, minor: age != null && age < 18, alerts: alertLabels(r), isNew: r.patient_since && new Date(r.patient_since) > new Date(now - 86_400_000) },
    service: r.service, serviceId: r.service_id, practitionerId: r.practitioner_id, practitioner: r.practitioner,
    // What the patient said it's for (an emergency or "Others" always says).
    reason: r.reason ?? '', urgent: !!r.urgent,
    rooms: roomNames(data, r.resource_ids), roomIds: r.resource_ids ?? [],
    source: r.source, walkIn: r.source === 'walk_in', bookedBy: r.booked_by_name ?? null, bookedAt: r.created_at, note: r.desk_note ?? '',
    series: r.series_of ? `${r.series_no} of ${r.series_of}` : null,
    deposit: r.payment ? { amount: Number(r.payment.amount), status: r.payment.status } : null,
    token: ['arrived', 'in_treatment', 'completed'].includes(r.status) ? r.token_no : null,
    // What the patient said in the portal today, until the desk checks them in.
    said: r.status === 'confirmed' && r.arrival_said ? { status: r.arrival_said, minutes: r.arrival_late_min, time: whenOf(clinic, r.arrival_said_at).time } : null,
    waitingMin: r.status === 'arrived' ? minutesSince(r.arrived_at) : null,
    // The waiting room: when they were last called, and the nurse's "ready".
    calledAt: r.status === 'arrived' && r.called_at ? whenOf(clinic, r.called_at).time : null, ready: r.status === 'arrived' && !!r.visit?.ready,
    inTreatmentMin: r.status === 'in_treatment' ? minutesSince(r.started_at) : null,
    cancelReason: r.cancel_reason, holdMinutes: held ? Math.max(0, Math.ceil((new Date(r.hold_expires_at).getTime() - now) / 60_000)) : null,
    actions: held ? [] : actionsFor(r, clinic, mayDo?.(r.practitioner_id)),
    canNote: ['confirmed', 'arrived', 'in_treatment'].includes(r.status) && !!mayDo?.(r.practitioner_id)?.manage,
    // The visit screens: open once checked in; signed and not closed means it is waiting to be billed.
    visit: clinicalRecordsOn(clinic) && ['arrived', 'in_treatment', 'completed'].includes(r.status) ? { signed: !!r.visit?.signed, closed: !!r.visit?.closed } : null,
  };
}

/** The appointments of one day, or of `date` to `last`. */
async function dayAppointments(clinic, date, limit, data, { withHolds = false, user, last = date } = {}) {
  const mayDo = await mayOf(user);
  const tz = clinic.timezone || 'UTC';
  const { rows } = await query(
    `${DAY_SELECT}
      WHERE a.clinic_id = $1 AND a.starts_at >= $2 AND a.starts_at < $3
        AND (a.status NOT IN ('held', 'released') OR ($5 AND a.status = 'held' AND a.hold_expires_at > now()))
        AND NOT (a.status = 'cancelled' AND a.cancel_reason = 'Rescheduled')
        AND ($4::uuid[] IS NULL OR a.practitioner_id = ANY($4))
      ORDER BY a.starts_at, a.created_at`,
    [clinic.id, zonedInstant(date, '00:00', tz), zonedInstant(addDays(last, 1), '00:00', tz), limit, withHolds],
  );
  return rows.map((r) => apptJson(r, clinic, data, date, mayDo));
}

/** The desk note: one line for everyone at the desk today ("Dr. Rao running 10 min late"). */
const deskNoteOf = (clinic) => {
  const n = clinic.settings?.desk_note;
  return n && n.date === clinicNow(clinic).date ? n.text : '';
};
export async function saveDeskNote({ clinic, user, ip }, body) {
  manageScope(user);
  const text = String(body?.text ?? '').trim();
  if (text.length > 300) throw validationError({ text: 'Use at most 300 characters' });
  await query(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{desk_note}', $2::jsonb), updated_at = now() WHERE id = $1`, [
    clinic.id, JSON.stringify({ text, date: clinicNow(clinic).date, by: user.id }),
  ]);
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'desk.note', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { note: text || 'Cleared' } });
  return { text };
}

/** R01 Today: the counts, the queue, the waiting list, what needs attention and the desk note. */
export async function today(clinic, user) {
  const scope = calendarScope(user);
  const limit = await limitOf(user, scope);
  const date = clinicNow(clinic).date;
  const data = await loadDesk(clinic, date, date);
  const queue = await dayAppointments(clinic, date, limit, data, { user });
  // Forms still to fill in before they are seen: handed over at the desk, or on their phone.
  const formsDue = await formsDueFor(queue.filter((a) => ['confirmed', 'arrived'].includes(a.status)).map((a) => a.id));
  for (const a of queue) a.formsDue = formsDue.get(a.id)?.length ?? 0;
  const counts = { confirmed: 0, arrived: 0, in_treatment: 0, completed: 0, no_show: 0, cancelled: 0 };
  for (const a of queue) if (a.status in counts) counts[a.status]++;
  const tz = clinic.timezone || 'UTC';
  const billing = ['view', 'full'].includes(user.permissions?.['billing.invoices']);
  const patientIds = [...new Set(queue.map((a) => a.patient?.id).filter(Boolean))];
  const [waitlist, pending, failed, recalls, dues, overnight] = await Promise.all([
    query(
      `SELECT w.id, w.offered_at, w.offer_at, w.offer_expires_at, w.offer_practitioner_id, w.created_at, p.id AS patient_id, coalesce(p.name, w.contact_name) AS patient,
              coalesce(w.contact_mobile, p.mobile, acc.mobile) AS contact_mobile, s.name AS service, coalesce(u.display_name, u.name) AS practitioner, count(*) OVER ()::int AS total
         FROM waitlist_entries w JOIN clinic_services s ON s.id = w.service_id LEFT JOIN patients p ON p.id = w.patient_id
         LEFT JOIN patient_accounts acc ON acc.id = coalesce(p.account_id, w.account_id) LEFT JOIN clinic_users u ON u.id = w.practitioner_id
        WHERE w.clinic_id = $1 AND w.status = 'waiting' AND ($2::uuid[] IS NULL OR w.practitioner_id IS NULL OR w.practitioner_id = ANY($2))
        ORDER BY w.created_at LIMIT 100`,
      [clinic.id, limit],
    ),
    query(
      `SELECT p.name FROM patient_payments pp JOIN appointments a ON a.id = pp.appointment_id LEFT JOIN patients p ON p.id = a.patient_id
        WHERE pp.clinic_id = $1 AND pp.status = 'pending' AND a.starts_at >= now() - interval '1 day'`,
      [clinic.id],
    ),
    query(`SELECT count(*)::int AS n FROM message_log WHERE clinic_id = $1 AND patient_id IS NOT NULL AND status = 'failed' AND created_at > now() - interval '1 day'`, [clinic.id]),
    // Follow-ups to book: "remind to book later" from visit step 8, from their date.
    query(
      `SELECT r.id, r.label, to_char(r.remind_on, 'YYYY-MM-DD') AS remind_on, r.service_id, p.id AS patient_id, p.name AS patient, p.patient_no
         FROM patient_recalls r JOIN patients p ON p.id = r.patient_id
        WHERE r.clinic_id = $1 AND r.status = 'due' AND r.remind_on <= $2::date ORDER BY r.remind_on LIMIT 20`,
      [clinic.id, date],
    ),
    // FD-03: what each patient in the queue still owes on issued invoices.
    billing && patientIds.length ? query(
      `SELECT patient_id, sum(greatest(total - credited - (paid - refunded), 0)) AS due FROM invoices
        WHERE clinic_id = $1 AND status = 'issued' AND patient_id = ANY($2) GROUP BY patient_id`,
      [clinic.id, patientIds],
    ) : { rows: [] },
    // FD-05: online bookings made since 6 pm yesterday, for any day ahead.
    query(
      `SELECT a.id, a.starts_at, a.created_at, p.id AS patient_id, p.name AS patient, coalesce(a.service_label, s.name) AS service
         FROM appointments a JOIN clinic_services s ON s.id = a.service_id LEFT JOIN patients p ON p.id = a.patient_id
        WHERE a.clinic_id = $1 AND a.source = 'online' AND a.status = 'confirmed' AND a.created_at >= $2 AND a.starts_at > now()
          AND ($3::uuid[] IS NULL OR a.practitioner_id = ANY($3))
        ORDER BY a.created_at DESC LIMIT 10`,
      [clinic.id, zonedInstant(addDays(date, -1), '18:00', tz), limit],
    ),
  ]);
  const dueOf = new Map(dues.rows.map((r) => [r.patient_id, Math.round(Number(r.due) * 100) / 100]));
  for (const a of queue) a.due = billing ? (dueOf.get(a.patient?.id) ?? 0) : null;
  const attention = [];
  if (failed.rows[0].n) attention.push({ key: 'messages', text: `${failed.rows[0].n} message${failed.rows[0].n === 1 ? '' : 's'} to patients failed to send in the last day. Call them to confirm.` });
  if (pending.rows.length) {
    const names = pending.rows.map((r) => r.name).filter(Boolean).slice(0, 3).join(', ');
    attention.push({ key: 'deposits', text: `${pending.rows.length} online deposit${pending.rows.length === 1 ? '' : 's'} pending gateway confirmation${names ? ` (${names})` : ''}. Not counted as paid.` });
  }
  return {
    date,
    dateLabel: dayLabel(date),
    counts,
    queue,
    practitioners: data.practitioners.filter((p) => mayTouch(limit, p.id)).map((p) => ({ id: p.id, name: practitionerName(p) })),
    waitlist: rulesOf(clinic).waitlist ? waitlist.rows.map((w) => ({
      id: w.id, patientId: w.patient_id, patient: w.patient ?? 'Patient', mobile: w.contact_mobile, service: w.service, practitioner: w.practitioner ?? 'any practitioner',
      offeredAt: w.offered_at, offer: offerOf(w, clinic), since: w.created_at,
    })) : null,
    waitlistTotal: waitlist.rows[0]?.total ?? 0,
    attention,
    newOnline: overnight.rows.map((r) => ({ id: r.id, patientId: r.patient_id, patient: r.patient ?? 'Patient', service: r.service, when: whenOf(clinic, r.starts_at).label, bookedAt: r.created_at })),
    followUps: recalls.rows.map((r) => ({ id: r.id, label: r.label, remindOn: r.remind_on, serviceId: r.service_id, patientId: r.patient_id, patient: r.patient, patientNo: r.patient_no })),
    deskNote: deskNoteOf(clinic),
    cancelReasons: DESK_CANCEL_REASONS,
    canBook: user.permissions?.['appointments.manage'] && user.permissions['appointments.manage'] !== 'none',
    canScreen: user.permissions?.['appointments.manage'] === 'all',
    canRegister: user.permissions?.['patients.edit'] === true, clinicalRecords: clinicalRecordsOn(clinic),
    canBill: user.permissions?.['billing.invoices'] === 'full',
  };
}

/**
 * R02 Calendar, one day: a column per practitioner (their hours, or leave) or per room, the appointments in each, and
 * the live checkout holds.
 */
export async function calendarDay(clinic, user, q) {
  const scope = calendarScope(user);
  const limit = await limitOf(user, scope);
  const now = clinicNow(clinic);
  const date = q.date && DATE.test(q.date) ? q.date : now.date;
  const by = q.by === 'room' ? 'room' : 'practitioner';
  const data = await loadDesk(clinic, date, date);
  const appts = (await dayAppointments(clinic, date, limit, data, { withHolds: true, user })).filter((a) => q.cancelled === '1' || a.status !== 'cancelled');
  const holiday = data.holidays.get(date) ?? null;
  let columns;
  if (by === 'room') {
    const rooms = [...data.rooms.values()].filter((r) => r.is_active).sort((a, b) => a.name.localeCompare(b.name));
    columns = rooms.map((r) => ({ id: r.id, name: r.name, sub: r.category === 'room' ? 'Room' : 'Equipment', sessions: [], appointments: appts.filter((a) => a.roomIds.includes(r.id)) }));
    // Clinic hours shade the room columns.
    const open = clinic.opening_hours?.[['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'][(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7]] ?? [];
    for (const c of columns) c.sessions = holiday && !holiday.open_from ? [] : open.map((s) => ({ from: s.from, to: s.to }));
  } else {
    columns = data.practitioners.filter((p) => mayTouch(limit, p.id)).map((p) => {
      const sessions = sessionsOn(data, p, date);
      const leave = leaveOn(data, p, date);
      const hours = sessions.length ? `${sessions[0].from} to ${sessions[sessions.length - 1].to}` : leave ? 'On leave' : 'Not working';
      return { id: p.id, name: practitionerName(p), sub: `${p.specialty ?? ''}${p.specialty ? ' · ' : ''}${hours}`.trim(), sessions: sessions.map((s) => ({ from: s.from, to: s.to })), leave: !!leave, appointments: appts.filter((a) => a.practitionerId === p.id) };
    });
  }
  const allMins = [
    ...columns.flatMap((c) => c.sessions.flatMap((s) => [mins(s.from), mins(s.to)])),
    ...appts.flatMap((a) => [a.startMin, a.endMin]),
  ];
  const from = allMins.length ? Math.floor(Math.min(...allMins) / 60) * 60 : 9 * 60;
  const to = allMins.length ? Math.ceil(Math.max(...allMins) / 60) * 60 : 18 * 60;
  return {
    date, dateLabel: dayLabel(date), today: now.date, nowMin: date === now.date ? now.minutes : null, by,
    from, to: Math.max(to, from + 60), holiday: holiday ? { name: holiday.name, closed: !holiday.open_from } : null,
    columns, cancelReasons: DESK_CANCEL_REASONS,
    canBook: !!user.permissions?.['appointments.manage'] && user.permissions['appointments.manage'] !== 'none',
  };
}

/** Sessions merged into the fewest stretches: ["09:00-13:00", "12:00-18:00"] → ["09:00-18:00"]. */
function mergeSessions(list) {
  const sorted = list.map((x) => [mins(x.from), mins(x.to)]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [f, t] of sorted) {
    const last = out[out.length - 1];
    if (last && f <= last[1]) last[1] = Math.max(last[1], t);
    else out.push([f, t]);
  }
  const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return out.map(([f, t]) => ({ from: hm(f), to: hm(t) }));
}

/**
 * R02 Calendar, one week (Monday to Sunday): a column per day, for everyone or one practitioner or room. Shading shows
 * when no one (or not that practitioner) works; the clinic's hours shade the room view.
 */
export async function calendarWeek(clinic, user, q) {
  const scope = calendarScope(user);
  const limit = await limitOf(user, scope);
  const now = clinicNow(clinic);
  const asked = q.date && DATE.test(q.date) ? q.date : now.date;
  const start = addDays(asked, -((new Date(`${asked}T00:00:00Z`).getUTCDay() + 6) % 7));
  const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const by = q.by === 'room' ? 'room' : 'practitioner';
  const data = await loadDesk(clinic, start, dates[6]);
  const practitioners = data.practitioners.filter((p) => mayTouch(limit, p.id));
  const rooms = [...data.rooms.values()].filter((r) => r.is_active).sort((a, b) => a.name.localeCompare(b.name));
  const options = by === 'room' ? rooms.map((r) => ({ id: r.id, name: r.name })) : practitioners.map((p) => ({ id: p.id, name: practitionerName(p) }));
  const who = options.some((o) => o.id === q.who) ? q.who : '';
  const days = [];
  for (const date of dates) {
    const holiday = data.holidays.get(date) ?? null;
    const all = (await dayAppointments(clinic, date, limit, data, { withHolds: true, user })).filter((a) => a.status !== 'cancelled');
    let sessions;
    let leave = false;
    let appointments;
    if (by === 'room') {
      const open = clinic.opening_hours?.[['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'][(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7]] ?? [];
      sessions = holiday && !holiday.open_from ? [] : open.map((x) => ({ from: x.from, to: x.to }));
      appointments = who ? all.filter((a) => a.roomIds.includes(who)) : all.filter((a) => a.roomIds.length);
    } else if (who) {
      const p = practitioners.find((x) => x.id === who);
      sessions = sessionsOn(data, p, date).map((x) => ({ from: x.from, to: x.to }));
      leave = !sessions.length && !!leaveOn(data, p, date);
      appointments = all.filter((a) => a.practitionerId === who);
    } else {
      sessions = mergeSessions(practitioners.flatMap((p) => sessionsOn(data, p, date)));
      appointments = all;
    }
    days.push({ date, label: dayLabel(date), holiday: holiday ? { name: holiday.name, closed: !holiday.open_from } : null, sessions, leave, appointments });
  }
  const allMins = days.flatMap((d) => [...d.sessions.flatMap((x) => [mins(x.from), mins(x.to)]), ...d.appointments.flatMap((a) => [a.startMin, a.endMin])]);
  const from = allMins.length ? Math.floor(Math.min(...allMins) / 60) * 60 : 9 * 60;
  const to = allMins.length ? Math.ceil(Math.max(...allMins) / 60) * 60 : 18 * 60;
  return {
    view: 'week', date: asked, start, end: dates[6], today: now.date, nowMin: dates.includes(now.date) ? now.minutes : null, by, who, options,
    from, to: Math.max(to, from + 60), days, cancelReasons: DESK_CANCEL_REASONS,
    canBook: !!user.permissions?.['appointments.manage'] && user.permissions['appointments.manage'] !== 'none',
  };
}

/** Calendar, one month: whole weeks from Monday, each day with its bookings, for everyone or one practitioner or room. */
export async function calendarMonth(clinic, user, q) {
  const limit = await limitOf(user, calendarScope(user));
  const now = clinicNow(clinic);
  const asked = q.date && DATE.test(q.date) ? q.date : now.date;
  const month = asked.slice(0, 7);
  const monday = (d) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
  const start = monday(`${month}-01`);
  const lastDay = addDays(`${addDays(`${month}-01`, 31).slice(0, 7)}-01`, -1);
  const end = addDays(monday(lastDay), 6);
  const by = q.by === 'room' ? 'room' : 'practitioner';
  const data = await loadDesk(clinic, start, end);
  const rooms = [...data.rooms.values()].filter((r) => r.is_active).sort((a, b) => a.name.localeCompare(b.name));
  const options = by === 'room' ? rooms.map((r) => ({ id: r.id, name: r.name })) : data.practitioners.filter((p) => mayTouch(limit, p.id)).map((p) => ({ id: p.id, name: practitionerName(p) }));
  const who = options.some((o) => o.id === q.who) ? q.who : '';
  const all = (await dayAppointments(clinic, start, limit, data, { user, last: end }))
    .filter((a) => a.status !== 'cancelled' && (by === 'room' ? (who ? a.roomIds.includes(who) : a.roomIds.length > 0) : !who || a.practitionerId === who));
  const byDay = Map.groupBy(all, (a) => a.date);
  const days = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const holiday = data.holidays.get(d) ?? null;
    days.push({
      date: d, label: dayLabel(d), inMonth: d.startsWith(month), holiday: holiday ? { name: holiday.name, closed: !holiday.open_from } : null,
      appointments: (byDay.get(d) ?? []).map((a) => ({ id: a.id, date: d, time: a.time, status: a.status, statusLabel: a.statusLabel, patient: a.patient, service: a.service, practitioner: a.practitioner })),
    });
  }
  return {
    view: 'month', date: asked, start, end, today: now.date, by, who, options, days, cancelReasons: DESK_CANCEL_REASONS,
    canBook: !!user.permissions?.['appointments.manage'] && user.permissions['appointments.manage'] !== 'none',
  };
}

/** One appointment for the calendar's side panel. */
export async function appointmentDetail(clinic, user, id) {
  const scope = calendarScope(user);
  const limit = await limitOf(user, scope);
  const r = isUuid(id) ? (await query(`${DAY_SELECT} WHERE a.id = $1 AND a.clinic_id = $2`, [id, clinic.id])).rows[0] : null;
  if (!r || r.status === 'released' || !mayTouch(limit, r.practitioner_id)) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that appointment.');
  const date = whenOf(clinic, r.starts_at).date;
  const data = await loadDesk(clinic, date, date);
  const a = apptJson(r, clinic, data, clinicNow(clinic).date, await mayOf(user));
  const sentBy = r.reminders?.sentBy ?? [];
  const booked = `${r.source === 'online' ? 'Online' : r.source === 'walk_in' ? 'Walk-in' : `At the desk${r.booked_by_name ? ` by ${r.booked_by_name}` : ''}`} · ${shortDay(whenOf(clinic, r.created_at).date)}`;
  // A deposit can be asked for by link until it is paid.
  const mayAsk = a.actions.includes('reschedule') && onlinePaymentsOn(clinic) && new Date(r.starts_at) > new Date() && !['paid', 'pending'].includes(r.payment?.status);
  return {
    appointment: {
      ...a, booked, confirmationSentBy: sentBy, payLink: await lastLink({ appointmentId: r.id }),
      depositLink: mayAsk ? { suggested: depositFor(rulesOf(clinic), await deskService(clinic, r.service_id, r.extra_service_ids ?? []).catch(() => ({ price: r.price }))) || '' } : null,
    },
  };
}

/** POST /appointments/:id/deposit-link { depositAmount }. */
export async function askDeposit(ctx, id, body) {
  const limit = await limitOf(ctx.user, manageScope(ctx.user));
  const a = await loadAppt(ctx.clinic, id);
  if (!mayTouch(limit, a.practitioner_id)) throw new HttpError(403, 'FORBIDDEN', 'You can only change your own appointments.');
  return sendDepositLink(ctx, a, body?.depositAmount, whenOf(ctx.clinic, a.starts_at).label);
}
