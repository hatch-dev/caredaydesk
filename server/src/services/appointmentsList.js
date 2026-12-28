// Appointments: the clinic's appointments across dates (the Calendar and Today show one day or week). Filtered by
// patient, dates, practitioner, status and where they were booked, 25 a page; "Not closed" finds past days' visits
// still open. Who sees what follows calendar.view (own: theirs and those they assist); a mobile number only shows, and
// is only searched, for patients the person may see.
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { addDays, zonedInstant } from '../lib/zonedTime.js';
import { clinicNow } from './availability.js';
import { DAY_SELECT, DESK_CANCEL_REASONS, apptJson, calendarScope, limitOf, mayOf } from './desk.js';
import { ownIds } from './ownScope.js';

export const APPOINTMENTS_PER_PAGE = 25;
const PRINT_MAX = 500;
const EXPORT_MAX = 5000;
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? '')) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && addDays(d, 0) === d;
const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id ?? ''));
const RANGES = ['today', 'tomorrow', 'next7', 'past30', 'open', 'any', 'custom'];
const STATUSES = ['confirmed', 'arrived', 'in_treatment', 'completed', 'no_show', 'cancelled'];
const SOURCES = ['online', 'desk', 'walk_in'];
const LONGEST = 366; // days in a range of one's own

/** The dates asked for: { range, from, to } in the clinic's days (null: no limit on that side). */
function rangeOf(q, today) {
  const range = RANGES.includes(q.range) ? q.range : 'today';
  if (range === 'tomorrow') return { range, from: addDays(today, 1), to: addDays(today, 1) };
  if (range === 'next7') return { range, from: today, to: addDays(today, 6) };
  if (range === 'past30') return { range, from: addDays(today, -30), to: addDays(today, -1) };
  if (range === 'open') return { range, from: null, to: addDays(today, -1) };
  if (range === 'any') return { range, from: null, to: null };
  if (range === 'custom') {
    let from = isDate(q.from) ? q.from : isDate(q.to) ? q.to : today;
    let to = isDate(q.to) ? q.to : from;
    if (from > to) [from, to] = [to, from];
    if (to > addDays(from, LONGEST - 1)) to = addDays(from, LONGEST - 1);
    return { range, from, to };
  }
  return { range, from: today, to: today };
}

// Not holds, nor the old time of a moved booking (as on Today and the Calendar).
const REAL = `a.status NOT IN ('held', 'released') AND NOT (a.status = 'cancelled' AND a.cancel_reason IS NOT DISTINCT FROM 'Rescheduled')`;
const OPEN = `a.status IN ('confirmed', 'arrived', 'in_treatment')`;

async function filtersOf(clinic, user, q) {
  const limit = await limitOf(user, calendarScope(user));
  const tz = clinic.timezone || 'UTC';
  const today = clinicNow(clinic).date;
  const r = rangeOf(q, today);
  const params = [clinic.id, limit];
  const add = (v) => `$${params.push(v)}`;
  const base = `a.clinic_id = $1 AND ${REAL} AND ($2::uuid[] IS NULL OR a.practitioner_id = ANY($2))`;
  const where = [base];
  if (r.from) where.push(`a.starts_at >= ${add(zonedInstant(r.from, '00:00', tz))}`);
  if (r.to) where.push(`a.starts_at < ${add(zonedInstant(addDays(r.to, 1), '00:00', tz))}`);
  if (r.range === 'open') where.push(OPEN);
  const practitioner = isUuid(q.practitioner) ? q.practitioner : '';
  if (practitioner) where.push(`a.practitioner_id = ${add(practitioner)}`);
  const status = STATUSES.includes(q.status) ? q.status : '';
  if (status) where.push(`a.status = ${add(status)}`);
  const source = SOURCES.includes(q.source) ? q.source : '';
  if (source) where.push(`a.source = ${add(source)}`);
  // Whose mobile this person may see: everyone's, their own patients', or no one's.
  const view = user.permissions?.['patients.view'] || 'none';
  const mine = view === 'own' ? await ownIds(user) : null;
  const seesMobile = (practitionerId) => view === 'all' || (view === 'own' && mine.includes(practitionerId));
  const text = String(q.q ?? '').trim().slice(0, 60);
  const search = text.length >= 2 ? text : '';
  if (search) {
    const like = add(`%${search.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`);
    const any = [`lower(p.name) LIKE ${like}`, `lower(p.patient_no) LIKE ${like}`, `lower(a.ref) LIKE ${like}`];
    const num = search.replace(/\D/g, '');
    // Digits are a mobile number only when nothing but a number was typed ("CDD-48213" is a reference).
    if (num.length >= 3 && /^[\d\s+()-]+$/.test(search) && view !== 'none') {
      any.push(`(regexp_replace(coalesce(p.mobile, acc.mobile, ''), '\\D', '', 'g') LIKE ${add(`%${num}%`)}${mine ? ` AND a.practitioner_id = ANY(${add(mine)})` : ''})`);
    }
    where.push(`(${any.join(' OR ')})`);
  }
  // Days gone by read newest first; from today on, in the order they happen.
  const order = r.range === 'any' || r.to < today ? 'DESC' : 'ASC';
  return { ...r, today, tz, limit, params, base, where: where.join(' AND '), order, practitioner, status, source, search, seesMobile };
}

async function rowsOf(clinic, user, f, count, offset = 0) {
  const [{ rows }, rooms, mayDo] = await Promise.all([
    query(
      `${DAY_SELECT.replace('SELECT a.*,', 'SELECT a.*, coalesce(p.mobile, acc.mobile) AS mobile,')}
         LEFT JOIN patient_accounts acc ON acc.id = p.account_id
        WHERE ${f.where} ORDER BY a.starts_at ${f.order}, a.id LIMIT ${count} OFFSET ${offset}`,
      f.params,
    ),
    query('SELECT id, name FROM clinic_rooms WHERE clinic_id = $1', [clinic.id]),
    mayOf(user),
  ]);
  const data = { rooms: new Map(rooms.rows.map((r) => [r.id, r])) };
  return rows.map((r) => {
    const a = apptJson(r, clinic, data, f.today, mayDo);
    return { ...a, patient: { ...a.patient, name: a.patient.name ?? 'Patient', mobile: f.seesMobile(r.practitioner_id) ? r.mobile ?? '' : '' } };
  });
}

const totalOf = async (f) => Number((await query(
  `SELECT count(*) AS n FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id LEFT JOIN patient_accounts acc ON acc.id = p.account_id WHERE ${f.where}`,
  f.params,
)).rows[0].n);
const canExport = (user) => user.permissions?.['calendar.view'] === 'all';

/** GET /appointments: one page, or with all=1 the whole filtered list for printing (up to 500). */
export async function listAppointments(clinic, user, q = {}) {
  const f = await filtersOf(clinic, user, q);
  const total = await totalOf(f);
  const all = q.all === '1';
  const size = all ? PRINT_MAX : APPOINTMENTS_PER_PAGE;
  const pages = all ? 1 : Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, Math.floor(Number(q.page)) || 1), pages);
  const [rows, open, people] = await Promise.all([
    rowsOf(clinic, user, f, size, (page - 1) * size),
    query(`SELECT count(*)::int AS n FROM appointments a WHERE ${f.base} AND ${OPEN} AND a.starts_at < $3`, [clinic.id, f.limit, zonedInstant(f.today, '00:00', f.tz)]),
    // Those who see patients, and anyone who left but still has appointments here.
    query(
      `SELECT u.id, coalesce(u.display_name, u.name) AS name FROM clinic_users u
        WHERE u.clinic_id = $1 AND ($2::uuid[] IS NULL OR u.id = ANY($2))
          AND ((u.is_practitioner AND u.status <> 'disabled') OR EXISTS (SELECT 1 FROM appointments a WHERE a.clinic_id = $1 AND a.practitioner_id = u.id))
        ORDER BY 2`,
      [clinic.id, f.limit],
    ),
  ]);
  return {
    appointments: rows, total, page, pages, pageSize: size, truncated: all && total > size,
    range: f.range, from: f.from, to: f.to, today: f.today, q: f.search, practitioner: f.practitioner, status: f.status, source: f.source,
    notClosed: open.rows[0].n, practitioners: people.rows, cancelReasons: DESK_CANCEL_REASONS, canExport: canExport(user),
  };
}

/** POST /appointments/export: the filtered rows for a CSV file (up to 5,000), noted in the audit log. */
export async function exportAppointments({ clinic, user, ip }, q = {}) {
  calendarScope(user);
  if (!canExport(user)) throw new HttpError(403, 'FORBIDDEN', 'Only people who see every practitioner’s appointments can download the list.');
  const f = await filtersOf(clinic, user, q);
  const [total, rows] = await Promise.all([totalOf(f), rowsOf(clinic, user, f, EXPORT_MAX)]);
  await audit({
    actorType: 'clinic_user', actorId: user.id, action: 'appointment.exported', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip,
    meta: { rows: rows.length, range: f.range, ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) },
  });
  return { appointments: rows, total, truncated: total > rows.length, today: f.today, from: f.from, to: f.to };
}
