// Free times for online booking (P03, P04): a practitioner's weekly hours, with their leave and changed hours, the
// clinic's holidays and shorter days, the room and equipment a service needs, buffers, the minimum notice, and every
// confirmed appointment or live hold. Nothing here writes; holds are placed in booking.js under a clinic lock, which
// checks the slot again with this code.
import { describeSpecialties } from '../catalog.js';
import { pool } from '../db.js';
import { HttpError } from '../lib/http.js';
import { addDays, dayKeyOf, hhmm, localParts, mins, zonedInstant } from '../lib/zonedTime.js';

// A02.6 Booking rules (see bookingRules.js), with these defaults until the clinic saves its own.
export const DEFAULT_RULES = {
  minNoticeHours: 2, maxDaysAhead: 60, checkoutHoldMinutes: 10, depositMode: 'none', depositValue: null,
  freeCancellationHours: 24, lateCancel: 'keep', rescheduleLimit: 1, waitlist: true,
  // Reception marks a no-show this long after the start (R01).
  noShowGraceMinutes: 15,
  // A time freed by a cancellation is held for the people waiting this long (P04, R01).
  waitlistOfferMinutes: 30,
};
// online: a payment gateway is connected (A02.8); without one no deposit is asked for online.
export const rulesOf = (clinic) => ({ ...DEFAULT_RULES, ...(clinic.settings?.booking_rules ?? {}), online: clinic.settings?.payments?.online?.status === 'connected' });

/** The rules a booking was made under (its cancellation terms are kept with it), over the clinic's other rules. */
export const termsOf = (clinic, a) => ({ ...rulesOf(clinic), ...(a?.terms ?? {}) });
/** What a new booking keeps of today's rules. */
export const termsNow = (clinic) => {
  const { freeCancellationHours, lateCancel, rescheduleLimit } = rulesOf(clinic);
  return { freeCancellationHours, lateCancel, rescheduleLimit };
};
/** CS-09: does the clinic keep clinical records here? Off: visits are booked, checked in and marked completed only. */
export const clinicalRecordsOn = (clinic) => clinic.settings?.clinicalRecords !== false;

/** The deposit to book a service online: the service's own deposit if it has one, else the clinic-wide rule. */
export function depositFor(rules, service) {
  if (!rules.online) return 0;
  if (service.parts) return Math.round(service.parts.reduce((n, s) => n + depositFor(rules, s), 0) * 100) / 100;
  if (service.deposit != null) return Number(service.deposit);
  const price = service.price == null ? null : Number(service.price);
  if (rules.depositMode === 'fixed' && rules.depositValue) return price == null ? Number(rules.depositValue) : Math.min(Number(rules.depositValue), price);
  if (rules.depositMode === 'percent' && rules.depositValue && price) return Math.round(price * Number(rules.depositValue)) / 100;
  return 0;
}
/**
 * Several services in one visit, as one service: the names joined, the times and prices added up, the longest buffer,
 * every room and piece of equipment. The first service is the booking's own (appointments.service_id).
 */
export function combineServices(list) {
  if (list.length === 1) return list[0];
  const price = list.every((s) => s.price != null) ? list.reduce((n, s) => n + Number(s.price), 0) : null;
  return {
    ...list[0],
    ids: list.map((s) => s.id),
    parts: list,
    name: list.map((s) => s.name).join(' + '),
    description: '',
    duration_min: list.reduce((n, s) => n + s.duration_min, 0),
    buffer_min: Math.max(...list.map((s) => s.buffer_min)),
    resource_ids: [...new Set(list.flatMap((s) => s.resource_ids ?? []))],
    price,
    deposit: null,
  };
}

/** The clinic's emergency times by weekday ({ mon: [{ from, to }] }); none unless emergency booking is on. */
export function emergencyWindows(clinic) {
  const e = clinic.settings?.emergency;
  const out = {};
  if (!e?.enabled) return out;
  for (const w of e.windows ?? []) for (const d of w.days ?? []) (out[d] ??= []).push({ from: w.from, to: w.to });
  return out;
}

export const clinicNow = (clinic) => localParts(Date.now(), clinic.timezone || 'UTC');

// Online: the practitioners shown to patients (active: their invite accepted, P03). The desk (opts.desk) books everyone. Someone who hasn't saved hours of
// their own works the clinic's opening hours (see hoursOf).
const practitionerSelect = (desk) => `
  SELECT id, name, display_name, specialty, specialties, qualifications, languages, service_ids, weekly_schedule, photo_path, practitioner_type
    FROM clinic_users
   WHERE clinic_id = $1 AND is_practitioner AND ${desk ? "status <> 'disabled'" : "status = 'active' AND show_online"}`;
// Appointments that take up time: booked, held at checkout, and the visit day's arrived / in treatment / completed.
export const BUSY_STATUSES = ['confirmed', 'arrived', 'in_treatment', 'completed'];

/**
 * Everything needed to work out free times from `from` to `to` (clinic dates, inclusive): the practitioners patients
 * can book, their leave, the clinic's holidays, its rooms, and the appointments and live holds in that window.
 */
export async function loadBookingData(clinic, from, to, db = pool, { desk = false } = {}) {
  const tz = clinic.timezone || 'UTC';
  const start = zonedInstant(from, '00:00', tz);
  const end = zonedInstant(addDays(to, 1), '00:00', tz);
  // In parallel on the pool; one after another on a transaction's client (a client runs one query at a time).
  const all = db === pool ? (qs) => Promise.all(qs.map((f) => f())) : async (qs) => { const out = []; for (const f of qs) out.push(await f()); return out; };
  const [practitioners, leave, holidays, rooms, appointments, planned] = await all([
    () => db.query(`${practitionerSelect(desk)} ORDER BY lower(coalesce(display_name, name))`, [clinic.id]),
    () => db.query(
      `SELECT clinic_user_id, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, kind, sessions
         FROM clinic_staff_leave WHERE clinic_id = $1 AND status = 'approved' AND end_date >= $2::date AND start_date <= $3::date`,
      [clinic.id, from, to],
    ),
    () => db.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day, name, open_from, open_to FROM clinic_holidays WHERE clinic_id = $1 AND day BETWEEN $2::date AND $3::date`, [clinic.id, from, to]),
    // `care`: the specialties whose services name the room (a physio gym); none: a room for anyone.
    () => db.query(
      `SELECT r.id, r.name, r.category, r.capacity, r.is_active, to_char(r.out_until, 'YYYY-MM-DD') AS out_until,
              ARRAY(SELECT DISTINCT s.specialty FROM clinic_services s
                     WHERE s.clinic_id = r.clinic_id AND s.is_active AND s.kind = 'regular' AND s.specialty IS NOT NULL AND r.id = ANY(s.resource_ids)) AS care
         FROM clinic_rooms r WHERE r.clinic_id = $1`,
      [clinic.id],
    ),
    () => db.query(
      `SELECT id, practitioner_id, starts_at, busy_until, resource_ids FROM appointments
        WHERE clinic_id = $1 AND (status = ANY($4) OR (status = 'held' AND hold_expires_at > now()))
          AND starts_at < $3 AND busy_until > $2`,
      [clinic.id, start, end, BUSY_STATUSES],
    ),
    () => plannedDays(clinic, from, to, db),
  ]);
  const leaveBy = changesBy(leave.rows, planned);
  return {
    clinic,
    tz,
    rules: rulesOf(clinic),
    emergency: emergencyWindows(clinic),
    practitioners: practitioners.rows,
    leaveBy,
    holidays: new Map(holidays.rows.map((h) => [h.day, h])),
    rooms: new Map(rooms.rows.map((r) => [r.id, r])),
    appointments: appointments.rows.map((a) => ({ ...a, start: new Date(a.starts_at).getTime(), until: new Date(a.busy_until).getTime() })),
  };
}

/** Days planned on the shift schedule (HR), as changed hours for one day each: [] is a day off. */
export async function plannedDays(clinic, from, to, db = pool) {
  if (clinic.settings?.modules?.hr === false) return [];
  return (await db.query(
    `SELECT clinic_user_id, to_char(day, 'YYYY-MM-DD') AS start_date, to_char(day, 'YYYY-MM-DD') AS end_date, 'hours' AS kind, sessions
       FROM hr_rota WHERE clinic_id = $1 AND day BETWEEN $2::date AND $3::date`, [clinic.id, from, to])).rows;
}
/** Each person's changes to their weekly hours. The first that covers a day counts: leave, then a planned shift, then changed hours. */
export function changesBy(leave, planned) {
  const by = new Map();
  for (const l of [...leave.filter((x) => x.kind === 'leave'), ...planned, ...leave.filter((x) => x.kind !== 'leave')]) by.set(l.clinic_user_id, [...(by.get(l.clinic_user_id) ?? []), l]);
  return by;
}

/** Sessions cut to a holiday's shorter hours; none when the clinic is closed. */
export function clip(sessions, holiday) {
  if (!holiday) return sessions;
  if (!holiday.open_from) return [];
  const a = mins(holiday.open_from);
  const b = mins(holiday.open_to);
  return sessions
    .map((s) => ({ ...s, from: hhmm(Math.max(mins(s.from), a)), to: hhmm(Math.min(mins(s.to), b)) }))
    .filter((s) => mins(s.from) < mins(s.to));
}

/** Sessions kept inside the clinic's opening hours that weekday (none on a day it is closed). */
function insideClinic(sessions, open) {
  if (!open) return sessions;
  return sessions.flatMap((s) => open.map((o) => ({ ...s, from: hhmm(Math.max(mins(s.from), mins(o.from))), to: hhmm(Math.min(mins(s.to), mins(o.to))) })))
    .filter((s) => mins(s.from) < mins(s.to));
}

/** A practitioner's weekly hours: their own once saved, until then the clinic's opening hours. */
export const hoursOf = (p, clinic) => p.weekly_schedule ?? clinic?.opening_hours ?? null;

/** A practitioner's sessions on a date: weekly hours, or their leave / changed hours, inside the clinic's holiday hours. */
export function sessionsOn(data, p, date) {
  const weekly = hoursOf(p, data.clinic)?.[dayKeyOf(date)] ?? [];
  const own = (data.leaveBy.get(p.id) ?? []).find((l) => l.start_date <= date && l.end_date >= date);
  let sessions = weekly;
  if (own) sessions = own.kind === 'leave' ? [] : (own.sessions ?? []).map((s) => ({ ...s, roomId: weekly[0]?.roomId ?? null }));
  return clip(insideClinic(sessions, data.clinic?.opening_hours?.[dayKeyOf(date)]), data.holidays.get(date));
}

/**
 * When a practitioner can see emergency visits on a date: the clinic's emergency times, on any day they work (not on
 * leave, not a clinic holiday; inside a shorter holiday day), even where those times fall in a break in their hours.
 */
export function emergencySessionsOn(data, p, date) {
  const working = sessionsOn(data, p, date);
  if (!working.length) return [];
  const wins = (data.emergency?.[dayKeyOf(date)] ?? []).map((w) => ({ from: w.from, to: w.to, roomId: working[0].roomId ?? null }));
  return clip(wins, data.holidays.get(date));
}

/** The practitioner's leave covering a date, if any ("On leave until 4 Jan"). */
export const leaveOn = (data, p, date) => (data.leaveBy.get(p.id) ?? []).find((l) => l.kind === 'leave' && l.start_date <= date && l.end_date >= date) ?? null;

const roomUsable = (r, date) => r && (r.is_active || (r.out_until && date >= r.out_until));
const capacityOf = (r) => (r.category === 'room' ? Math.max(1, r.capacity ?? 1) : 1);

/** Does anything already booked or held stop `p` (and the resources) being used from `start` to `until`? */
function isFree(data, p, start, until, resources, skip) {
  let busy = 0;
  const counts = new Map();
  for (const a of data.appointments) {
    if (skip.has(a.id) || a.start >= until || a.until <= start) continue;
    if (a.practitioner_id === p.id) return false;
    for (const r of resources) if (a.resource_ids.includes(r)) counts.set(r, (counts.get(r) ?? 0) + 1);
    busy++;
  }
  if (!busy) return true;
  return resources.every((r) => (counts.get(r) ?? 0) < capacityOf(data.rooms.get(r)));
}

/**
 * The rooms a visit with `p` can go in, best first: those of its kind of care, then those for anyone, then the others.
 * An emergency or "Others" visit (or `strict`) never goes in a room that is only for another kind of care.
 */
function roomsFor(data, date, service, p, strict = false) {
  const care = service.care ? [service.care] : (service.kind ?? 'regular') === 'regular' ? (service.parts ?? [service]).map((s) => s.specialty).filter(Boolean) : [];
  const want = care.length ? care : p?.specialties ?? [];
  const rank = (r) => (!r.care.length || !want.length ? 1 : r.care.some((k) => want.includes(k)) ? 0 : 2);
  return [...data.rooms.values()]
    .filter((r) => r.category === 'room' && roomUsable(r, date) && (rank(r) < 2 || !(strict || (service.kind ?? 'regular') !== 'regular')))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/**
 * A room for a visit that names none ("any free room"): the best of roomsFor still free from `start` to `until`.
 * null: every one is taken; [] when the clinic has none set up for it.
 */
function freeRoom(data, date, start, until, service, p, { skip = [], strict = false } = {}) {
  const rooms = roomsFor(data, date, service, p, strict);
  if (!rooms.length) return [];
  const skipSet = skip instanceof Set ? skip : new Set(skip);
  const hit = rooms.find((r) => isFree(data, { id: null }, start, until, [r.id], skipSet));
  return hit ? [hit.id] : null;
}

/**
 * The rooms of a visit that goes in even when it's busy (a walk-in, an urgent one squeezed in): the service's own, else a
 * free one that suits it, else the room the practitioner is in then. None of these: no room, for the desk to choose.
 */
export function roomsNow(data, date, start, until, service, p) {
  if (service.resource_ids?.length) return service.resource_ids;
  const free = freeRoom(data, date, start, until, service, p, { strict: true });
  if (free) return free;
  const rooms = roomsFor(data, date, service, p, true).map((r) => r.id);
  const theirs = data.appointments.filter((a) => a.practitioner_id === p?.id && a.start < until && a.until > start).flatMap((a) => a.resource_ids ?? []);
  return rooms.filter((id) => theirs.includes(id)).slice(0, 1);
}

/** Practitioners patients can book for a service. */
// Emergency visits: the practitioners the owner chose (none chosen: anyone). "Others": anyone. Several services need
// someone who offers them all.
const takers = (data, service) => {
  if (service.kind === 'emergency') {
    const only = data.clinic?.settings?.emergency?.practitionerIds ?? [];
    return only.length ? data.practitioners.filter((p) => only.includes(p.id)) : data.practitioners;
  }
  if (service.kind && service.kind !== 'regular') return data.practitioners;
  const ids = service.ids ?? [service.id];
  return data.practitioners.filter((p) => ids.every((id) => (p.service_ids ?? []).includes(id)));
};
/** Those practitioners; with `service.care` (the kind of care an emergency or "Others" visit needs), only of that kind. */
export const offering = (data, service) => takers(data, service).filter((p) => !service.care || (p.specialties ?? []).includes(service.care));

/**
 * The kinds of care to choose from for an emergency or "Others" visit: [{ key, label }]. None when it makes no
 * difference who takes it (one kind only, or everyone does them all).
 */
export function careChoices(data, service) {
  if (!service?.kind || service.kind === 'regular') return [];
  const who = takers(data, service);
  const kinds = describeSpecialties([...new Set(who.flatMap((p) => p.specialties ?? []))]);
  if (kinds.length < 2 || who.every((p) => kinds.every((k) => (p.specialties ?? []).includes(k.key)))) return [];
  return kinds.map(({ key, label }) => ({ key, label }));
}
/** "Any available" can't be given to just anyone: the kind of care must be known. */
export function requireCare(data, service) {
  const kinds = careChoices(data, service);
  if (kinds.length && !kinds.some((k) => k.key === service.care)) throw new HttpError(422, 'CARE_NEEDED', 'Choose the kind of care that is needed first.');
}

/**
 * The parts of a session (in minutes) a service may use: an emergency visit only inside the clinic's emergency times,
 * anything else only outside them.
 */
function piecesOf(data, s, date, service) {
  // CS-33: emergency times nobody took open to normal booking a set time before they start.
  const release = Number(data.clinic?.settings?.emergency?.releaseMinutes ?? 0);
  const kept = (w) => service.kind === 'emergency' || !release || Date.now() < zonedInstant(date, w.from, data.tz).getTime() - release * 60_000;
  const wins = (data.emergency?.[dayKeyOf(date)] ?? []).filter(kept).map((w) => [mins(w.from), mins(w.to)]).sort((x, y) => x[0] - y[0]);
  const a = mins(s.from);
  const b = mins(s.to);
  if (service.kind === 'emergency') return wins.map(([x, y]) => [Math.max(a, x), Math.min(b, y)]).filter(([x, y]) => x < y);
  const out = [];
  let at = a;
  for (const [x, y] of wins) {
    if (y <= at || x >= b) continue;
    if (x > at) out.push([at, x]);
    at = Math.max(at, y);
  }
  if (at < b) out.push([at, b]);
  return out;
}

/**
 * The times on one date for a service, with one practitioner or anyone who offers it: [{ time, free, who: [ids] }]
 * plus `closed` ('holiday' | 'closed' | null). Times inside the minimum notice are left out; a time is free when at
 * least one of them is free then. `skip`: appointment ids to ignore (the patient's own hold, or the booking being moved);
 * `notice`: hours of minimum notice (the clinic's rule unless given; the desk books with none).
 */
export function timesOn(data, service, date, { practitionerId = null, skip = [], now = Date.now(), notice = null } = {}) {
  const skipSet = new Set(skip);
  const holiday = data.holidays.get(date);
  if (holiday && !holiday.open_from) return { closed: 'holiday', holiday: holiday.name, times: [] };
  const who = offering(data, service).filter((p) => !practitionerId || p.id === practitionerId);
  // An emergency can be seen as soon as there is a free emergency time.
  const earliest = now + (notice ?? (service.kind === 'emergency' ? 0 : data.rules.minNoticeHours)) * 3_600_000;
  const byTime = new Map();
  let works = false;
  for (const p of who) {
    const working = sessionsOn(data, p, date);
    if (working.length) works = true;
    for (const s of service.kind === 'emergency' ? emergencySessionsOn(data, p, date) : working) {
      const named = service.resource_ids?.length ? service.resource_ids : s.roomId ? [s.roomId] : null;
      const usable = !named || named.every((r) => roomUsable(data.rooms.get(r), date));
      for (const [pa, pb] of piecesOf(data, s, date, service)) for (let t = pa; t + service.duration_min <= pb; t += service.duration_min + service.buffer_min) {
        const time = hhmm(t);
        const start = zonedInstant(date, time, data.tz).getTime();
        if (start < earliest) continue;
        const until = start + (service.duration_min + service.buffer_min) * 60_000;
        const entry = byTime.get(time) ?? { time, free: false, who: [], resources: {} };
        const resources = !usable || !isFree(data, p, start, until, named ?? [], skipSet) ? null : named ?? freeRoom(data, date, start, until, service, p, { skip: skipSet });
        if (resources) {
          entry.free = true;
          entry.who.push(p.id);
          entry.resources[p.id] = resources;
        }
        byTime.set(time, entry);
      }
    }
  }
  const times = [...byTime.values()].sort((a, b) => mins(a.time) - mins(b.time));
  return { closed: works ? null : 'closed', holiday: holiday?.name ?? null, times };
}

/** The first free time from `from` on, within `days` days: { date, time } or null. */
export function nextFree(data, service, from, days, opts = {}) {
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    const hit = timesOn(data, service, date, opts).times.find((t) => t.free);
    if (hit) return { date, time: hit.time };
  }
  return null;
}

/**
 * Who gets an "any available" booking: of those free at the time, the one with the fewest appointments that day
 * (so the work is shared), then by name.
 */
export function assignPractitioner(data, date, entry) {
  const dayStart = zonedInstant(date, '00:00', data.tz).getTime();
  const dayEnd = dayStart + 86_400_000;
  const load = (id) => data.appointments.filter((a) => a.practitioner_id === id && a.start >= dayStart && a.start < dayEnd).length;
  return [...entry.who].sort((a, b) => load(a) - load(b))[0];
}
