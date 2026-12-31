// Staff attendance: checking in and out of work, what each day comes to (present, late, absent...), the lists for those
// who may see everyone, and corrections. Times are the server's; days are the clinic's own. A day is closed after it
// ends (closeDays): people who were expected and never came are then absent.
import { z } from 'zod';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { PERSON_SETTINGS } from '../lib/clinicRoles.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { networkOf } from '../lib/network.js';
import { can, deny, missing, perm, staffWho } from '../lib/records.js';
import { addDays, dayKeyOf, localParts, mins, zonedInstant } from '../lib/zonedTime.js';
import { changesBy, clip, plannedDays, sessionsOn } from './availability.js';
import { TIME } from './clinicWorkspace.js';
import { notify } from './notifications.js';
import { isUuid } from './overview.js';
import { managesClinic, roleLabelOf } from './roles.js';
import { clinicToday, deviceOf } from './staff.js';

/** An open check-in older than this was forgotten: it is marked, and no check-out time is made up. */
export const FORGOTTEN_HOURS = 16;
export const DEFAULT_GRACE = 10;
/** A finished day with less than this part of its expected hours worked is a half day. */
export const HALF_DAY = 0.75;
const PAGE = 200;
const MAX_RANGE = 366;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (s) => DAY.test(s ?? '') && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && addDays(s, 0) === s;

export const attendanceOn = (clinic) => clinic.settings?.attendance?.on === true;
const graceOf = (clinic) => clinic.settings?.attendance?.graceMinutes ?? DEFAULT_GRACE;
/** The clinic's own internet connections, saved from the clinic itself. */
const networksOf = (clinic) => clinic.settings?.attendance?.networks ?? [];
const MAX_NETWORKS = 5;
const tzOf = (clinic) => clinic.timezone || 'UTC';
const seesAll = (user) => can(user, 'attendance.staff');
export const corrects = (user) => perm(user, 'attendance.staff') === 'manage';

export function requireOn(clinic) {
  if (!attendanceOn(clinic)) throw new HttpError(404, 'MODULE_OFF', 'Attendance is turned off for this clinic.');
}
export function requireAll(user) {
  if (!seesAll(user)) throw deny('everyone’s attendance');
}

// ---------------------------------------------------------------- people and the hours expected of them
export const PEOPLE = `
  SELECT u.id, u.clinic_id, coalesce(u.display_name, u.name) AS name, u.role, u.status, u.is_practitioner, u.weekly_schedule, u.work_hours, u.attendance_counted,
         coalesce(u.activated_at, u.created_at) AS joined_at, u.deactivated_at, r.name AS role_name, ${PERSON_SETTINGS}
    FROM clinic_users u LEFT JOIN clinic_roles r ON r.clinic_id = u.clinic_id AND r.key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END`;

export const roleOf = (p) => roleLabelOf(p.role, p.role_name ? { name: p.role_name } : null);
/** The owner isn't late or absent unless they choose to be. */
export const countedOf = (p) => p.attendance_counted ?? p.role !== 'owner';
/** Nor is anyone on the day attendance is turned on: they may have been at work for hours. */
const countsOn = (clinic, p, date) => countedOf(p) && date > (clinic.settings?.attendance?.since ?? '');
const manages = (p) => p.role === 'owner' || managesClinic({ key: p.role === 'admin' ? 'manager' : p.role, settings: p.role_settings ?? {} });

/** Leave and holidays between two days, to work out who is expected when. */
export async function loadCalendar(clinic, from, to, db = { query }) {
  const leave = (await db.query(
    `SELECT clinic_user_id, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, kind, sessions, leave_type
       FROM clinic_staff_leave WHERE clinic_id = $1 AND status = 'approved' AND end_date >= $2::date AND start_date <= $3::date`, [clinic.id, from, to])).rows;
  const holidays = (await db.query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, name, open_from, open_to FROM clinic_holidays WHERE clinic_id = $1 AND day BETWEEN $2::date AND $3::date`, [clinic.id, from, to])).rows;
  return { clinic, leaveBy: changesBy(leave, await plannedDays(clinic, from, to, db)), holidays: new Map(holidays.map((h) => [h.day, h])) };
}

/** The days the clinic was closed for a holiday: [{ day, name }]. */
export const daysOff = async (clinic, from, to) => (await query(
  `SELECT to_char(day, 'YYYY-MM-DD') AS day, name FROM clinic_holidays WHERE clinic_id = $1 AND day BETWEEN $2::date AND $3::date AND open_from IS NULL ORDER BY day`, [clinic.id, from, to])).rows;

/** What a day is for someone: { kind, expected }. Practitioners work their bookable hours, everyone else their own or the clinic's. */
export function expectedOn(cal, p, date) {
  const { clinic } = cal;
  const away = (cal.leaveBy.get(p.id) ?? []).find((l) => l.start_date <= date && l.end_date >= date);
  if (away?.kind === 'leave') return { kind: 'leave', expected: [] };
  const holiday = cal.holidays.get(date);
  let sessions;
  if (p.is_practitioner) sessions = sessionsOn(cal, p, date);
  else sessions = clip(away ? away.sessions ?? [] : (p.work_hours ?? clinic.opening_hours)?.[dayKeyOf(date)] ?? [], holiday);
  sessions = sessions.map(({ from, to }) => ({ from, to })).sort((a, b) => mins(a.from) - mins(b.from));
  if (sessions.length) return { kind: 'work', expected: sessions };
  return { kind: holiday && !holiday.open_from ? 'holiday' : 'off', expected: [] };
}

/** The same without their leave: the hours they would have worked, and the leave itself. */
export function plannedOn(cal, p, date) {
  const own = cal.leaveBy.get(p.id) ?? [];
  const leave = own.find((l) => l.kind === 'leave' && l.start_date <= date && l.end_date >= date) ?? null;
  return { ...expectedOn(leave ? { ...cal, leaveBy: new Map([[p.id, own.filter((l) => l.kind !== 'leave')]]) } : cal, p, date), leave };
}
/** Minutes of a session. One that doesn't end after it starts is a night shift, ending the next morning. */
export const spanOf = (s) => { const n = mins(s.to) - mins(s.from); return n > 0 ? n : n + 1440; };
/** Work past the expected hours counts as overtime from this many minutes a day. */
export const OVERTIME_FROM = 30;

// ---------------------------------------------------------------- what a day comes to
const LABEL = {
  working: 'Working', present: 'Present', no_check_out: 'No check-out', not_in: 'Not in yet', absent: 'Absent', leave: 'On leave', holiday: 'Holiday', off: 'Day off', not_counted: 'Not in',
};
export const STATUSES = ['present', 'half_day', 'late', 'left_early', 'no_check_out', 'absent', 'leave'];
const minutesOf = (from, to) => Math.floor(to / 60_000) - Math.floor(from / 60_000);

/**
 * One person's day. `d`: { day, kind, expected, grace, counted, marked }; `entries`: [{ in, out, missed }] in order.
 * Late and left early compare whole minutes, as the page shows them.
 */
export function readDay(clinic, d, entries, now = Date.now()) {
  const tz = tzOf(clinic);
  const today = localParts(now, tz).date;
  const kind = d.marked ?? d.kind;
  const at = (t) => zonedInstant(d.day, t, tz).getTime();
  const list = entries.map((e) => ({ ...e, in: new Date(e.in).getTime(), out: e.out ? new Date(e.out).getTime() : null }));
  const open = list.find((e) => !e.out && !e.missed) ?? null;
  const missed = list.some((e) => e.missed);
  const worked = list.reduce((n, e) => n + (e.out ? minutesOf(e.in, e.out) : 0), 0);
  const expectedMinutes = kind === 'work' ? d.expected.reduce((n, s) => n + spanOf(s), 0) : 0;
  const judged = kind === 'work' && d.counted && d.expected.length > 0;
  const start = judged ? at(d.expected[0].from) : 0;
  const last = d.expected.at(-1);
  const end = judged ? zonedInstant(mins(last.to) > mins(last.from) ? d.day : addDays(d.day, 1), last.to, tz).getTime() : 0;
  let late = 0;
  let early = 0;
  let half = false;
  let status;
  if (list.length) {
    const lateBy = judged ? minutesOf(start, list[0].in) : 0;
    if (lateBy > d.grace) late = lateBy;
    // Out for lunch isn't leaving early: only said once their hours are over.
    const earlyBy = judged && !open && !missed && now >= end ? minutesOf(list.at(-1).out, end) : 0;
    if (earlyBy > d.grace) early = earlyBy;
    half = judged && !open && !missed && now >= end && worked < expectedMinutes * HALF_DAY;
    status = open ? 'working' : missed ? 'no_check_out' : 'present';
  } else if (kind !== 'work') status = kind;
  else if (!d.counted) status = 'not_counted';
  else status = d.day < today ? 'absent' : 'not_in';
  // Finished days only; on a day off or a holiday all of it. Not for people whose attendance isn't counted.
  const extra = d.counted && list.length && !open && !missed && (kind !== 'work' || now >= end) ? worked - expectedMinutes : 0;
  return {
    date: d.day, kind, status, statusLabel: LABEL[status], late, early, half, overtime: extra >= OVERTIME_FROM ? extra : 0, expected: kind === 'work' ? d.expected : [], expectedMinutes, workedMinutes: worked,
    firstIn: list[0] ? new Date(list[0].in).toISOString() : null,
    lastOut: list.length && !open && !missed ? new Date(list.at(-1).out).toISOString() : null,
    openSince: open ? new Date(open.in).toISOString() : null,
    // Expected by now, and not in.
    overdue: status === 'not_in' && now > start + (d.grace + 1) * 60_000,
    breaks: Math.max(0, list.length - 1),
    // Checked in from another connection than the clinic's: something to ask about, not proof.
    away: list.some((e) => e.away === true),
  };
}
export const has = (r, status) => (status === 'away' ? r.away : status === 'half_day' ? r.half : status === 'late' ? r.late > 0 : status === 'left_early' ? r.early > 0 : status === 'present' ? !!r.firstIn : r.status === status);

// ---------------------------------------------------------------- reading saved days
export const DAYS = `
  SELECT d.id, d.clinic_user_id, to_char(d.day, 'YYYY-MM-DD') AS day, d.kind, d.expected, d.grace_minutes AS grace, d.counted, d.marked, d.closed_at,
         coalesce((SELECT json_agg(json_build_object('id', e.id, 'in', e.in_at, 'out', e.out_at, 'missed', e.missed_out, 'away', e.in_away, 'inIp', e.in_ip, 'inDevice', e.in_device,
                                                     'outIp', e.out_ip, 'outDevice', e.out_device) ORDER BY e.in_at) FROM attendance_entries e WHERE e.day_id = d.id), '[]') AS entries
    FROM attendance_days d`;

/** The day as it stands: a day still running follows today's hours and leave, not those at the check-in. */
export const current = (clinic, cal, p, date, row) => (row?.closed_at
  ? row
  : { ...expectedOn(cal, p, date), grace: graceOf(clinic), counted: countsOn(clinic, p, date), marked: null, entries: [], ...(row ? { id: row.id, marked: row.marked, entries: row.entries } : {}), day: date });

export async function person(clinic, id, db = { query }) {
  const p = isUuid(id) && (await db.query(`${PEOPLE} WHERE u.id = $1 AND u.clinic_id = $2`, [id, clinic.id])).rows[0];
  if (!p) throw missing('person');
  return p;
}
export const dayRow = async (db, userId, date) => (await db.query(`${DAYS} WHERE d.clinic_user_id = $1 AND d.day = $2::date`, [userId, date])).rows[0];

/** The person's row for a day, made when it isn't there yet. */
export async function ensureDay(t, clinic, p, date) {
  const found = await dayRow(t, p.id, date);
  if (found) return found;
  const e = expectedOn(await loadCalendar(clinic, date, date, t), p, date);
  await t.query(
    `INSERT INTO attendance_days (clinic_id, clinic_user_id, day, kind, expected, grace_minutes, counted) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (clinic_user_id, day) DO NOTHING`,
    [clinic.id, p.id, date, e.kind, JSON.stringify(e.expected), graceOf(clinic), countsOn(clinic, p, date)],
  );
  return dayRow(t, p.id, date);
}

/** Marks check-ins nobody ended for a long time. `userId`: one person's only. */
const markForgotten = (db, clinicId, userId = null) => db.query(
  `UPDATE attendance_entries e SET missed_out = true FROM attendance_days d
    WHERE d.id = e.day_id AND d.clinic_id = $1 AND ($2::uuid IS NULL OR e.clinic_user_id = $2) AND e.out_at IS NULL AND NOT e.missed_out AND e.in_at < now() - make_interval(hours => $3)`,
  [clinicId, userId, FORGOTTEN_HOURS],
);

// ---------------------------------------------------------------- closing the days that ended
/**
 * Closes every finished day not closed yet: keeps its hours as they were, and adds a row for everyone who was expected
 * or on leave and didn't come. Safe to run at any time, twice, or after a gap. A suspended clinic couldn't check anyone
 * in, so nobody is absent there.
 */
export async function closeDays(clinic) {
  if (!attendanceOn(clinic)) return 0;
  await markForgotten({ query }, clinic.id);
  const last = addDays(clinicToday(clinic), -1);
  if (clinic.attendance_closed_to && clinic.attendance_closed_to >= last) return 0;
  return tx(async (t) => {
    const c = (await t.query('SELECT * FROM clinics WHERE id = $1 FOR NO KEY UPDATE', [clinic.id])).rows[0];
    if (!c || !attendanceOn(c)) return 0;
    const since = c.settings.attendance.since ?? addDays(last, 1);
    const next = c.attendance_closed_to ? addDays(c.attendance_closed_to, 1) : since;
    const from = next > since ? next : since;
    if (from > last) return 0;
    const people = (await t.query(`${PEOPLE} WHERE u.clinic_id = $1 AND u.status <> 'invited'`, [c.id])).rows;
    const cal = await loadCalendar(c, from, last, t);
    const tz = tzOf(c);
    let days = 0;
    for (let date = from; date <= last; date = addDays(date, 1)) {
      const came = new Set((await t.query('SELECT clinic_user_id FROM attendance_days WHERE clinic_id = $1 AND day = $2::date', [c.id, date])).rows.map((r) => r.clinic_user_id));
      for (const p of people) {
        const e = expectedOn(cal, p, date);
        const counted = countsOn(c, p, date);
        if (!came.has(p.id)) {
          // From the day after they joined, until the day they left.
          const here = localParts(p.joined_at, tz).date < date && (p.status === 'active' || (p.deactivated_at && localParts(p.deactivated_at, tz).date > date));
          if (!here || !counted || c.status === 'suspended' || !['work', 'leave'].includes(e.kind)) continue;
        }
        await t.query(
          `INSERT INTO attendance_days (clinic_id, clinic_user_id, day, kind, expected, grace_minutes, counted, closed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
           ON CONFLICT (clinic_user_id, day) DO UPDATE SET kind = EXCLUDED.kind, expected = EXCLUDED.expected, grace_minutes = EXCLUDED.grace_minutes, counted = EXCLUDED.counted, closed_at = now()
           WHERE attendance_days.closed_at IS NULL`,
          [c.id, p.id, date, e.kind, JSON.stringify(e.expected), graceOf(c), counted],
        );
      }
      days += 1;
    }
    await t.query('UPDATE clinics SET attendance_closed_to = $2 WHERE id = $1', [c.id, last]);
    return days;
  });
}

// ---------------------------------------------------------------- the person's own
/** The Dashboard's card: where they are in their day. */
export async function myState(clinic, user) {
  if (!attendanceOn(clinic) || user.role === 'support') return { on: false };
  await markForgotten({ query }, clinic.id, user.id);
  const today = clinicToday(clinic);
  const p = await person(clinic, user.id);
  const [row, cal, open] = await Promise.all([
    dayRow({ query }, p.id, today),
    loadCalendar(clinic, today, today),
    query('SELECT in_at FROM attendance_entries WHERE clinic_user_id = $1 AND out_at IS NULL AND NOT missed_out', [p.id]),
  ]);
  const d = current(clinic, cal, p, today, row);
  // A shift that began yesterday is still open: they are working, whatever today says.
  return { on: true, name: p.name, today: readDay(clinic, d, d.entries), openSince: open.rows[0]?.in_at ?? null };
}

const stamp = (at) => ({ ip: at.ip ?? null, device: String(at.device ?? '').slice(0, 400) || null });

function mayCheck({ clinic, user }) {
  if (user.role === 'support') throw deny('attendance');
  requireOn(clinic);
}
/** One at a time per person, so two presses record one check-in. */
export const lockPerson = (t, id) => t.query('SELECT 1 FROM clinic_users WHERE id = $1 FOR NO KEY UPDATE', [id]);

export async function checkIn(ctx) {
  mayCheck(ctx);
  const { clinic, user } = ctx;
  const { ip, device } = stamp(ctx);
  const from = networkOf(ip);
  const away = networksOf(clinic).length && from ? !networksOf(clinic).includes(from) : null;
  await tx(async (t) => {
    await lockPerson(t, user.id);
    await markForgotten(t, clinic.id, user.id);
    const d = await ensureDay(t, clinic, await person(clinic, user.id, t), clinicToday(clinic));
    await t.query(
      `INSERT INTO attendance_entries (day_id, clinic_user_id, in_at, in_ip, in_device, in_away) VALUES ($1, $2, now(), $3, $4, $5)
       ON CONFLICT (clinic_user_id) WHERE out_at IS NULL AND NOT missed_out DO NOTHING`,
      [d.id, user.id, ip, device, away],
    );
  });
  return myState(clinic, user);
}

export async function checkOut(ctx) {
  mayCheck(ctx);
  const { clinic, user } = ctx;
  await tx(async (t) => {
    await lockPerson(t, user.id);
    await markForgotten(t, clinic.id, user.id);
    await endOpen(t, user.id, stamp(ctx));
  });
  return myState(clinic, user);
}

/** Ends someone's open check-in now (also when they are deactivated). */
export const endOpen = (t, userId, { ip = null, device = null } = {}) => t.query(
  'UPDATE attendance_entries SET out_at = greatest(now(), in_at), out_ip = $2, out_device = $3 WHERE clinic_user_id = $1 AND out_at IS NULL AND NOT missed_out', [userId, ip, device],
);

/** Totals of finished days (today isn't over, so it isn't in them). */
export function totalsOf(rows, today) {
  const done = rows.filter((r) => r.date < today);
  const count = (s) => done.filter((r) => has(r, s)).length;
  return {
    workingDays: done.filter((r) => r.expected.length > 0).length, ...Object.fromEntries(STATUSES.map((s) => [s, count(s)])),
    workedMinutes: done.reduce((n, r) => n + r.workedMinutes, 0), expectedMinutes: done.reduce((n, r) => n + r.expectedMinutes, 0),
    overtimeMinutes: done.reduce((n, r) => n + r.overtime, 0),
  };
}

// ---------------------------------------------------------------- everyone's
/** Who is in now, who isn't yet, who is away. */
export async function todayList(clinic, user) {
  requireOn(clinic);
  requireAll(user);
  await closeDays(clinic);
  const today = clinicToday(clinic);
  const [people, rows, open, cal] = await Promise.all([
    query(`${PEOPLE} WHERE u.clinic_id = $1 AND u.status = 'active' ORDER BY lower(coalesce(u.display_name, u.name))`, [clinic.id]),
    query(`${DAYS} WHERE d.clinic_id = $1 AND d.day = $2::date`, [clinic.id, today]),
    query('SELECT e.clinic_user_id, e.in_at, e.in_away FROM attendance_entries e JOIN attendance_days d ON d.id = e.day_id WHERE d.clinic_id = $1 AND d.day < $2::date AND e.out_at IS NULL AND NOT e.missed_out', [clinic.id, today]),
    loadCalendar(clinic, today, today),
  ]);
  const by = new Map(rows.rows.map((r) => [r.clinic_user_id, r]));
  // Still on a shift that began yesterday.
  const since = new Map(open.rows.map((r) => [r.clinic_user_id, r]));
  const list = people.rows.map((p) => {
    const d = current(clinic, cal, p, today, by.get(p.id));
    const r = readDay(clinic, d, d.entries);
    const over = since.get(p.id);
    // The day attendance is turned on isn't counted for anyone, but who is expected and not in is still said.
    if (r.status === 'not_counted' && countedOf(p)) Object.assign(r, { status: 'not_in', statusLabel: LABEL.not_in });
    return { person: { id: p.id, name: p.name, role: roleOf(p) }, ...r, ...(over ? { status: 'working', statusLabel: LABEL.working, openSince: over.in_at, away: r.away || over.in_away === true, overdue: false, sinceYesterday: true } : {}) };
  });
  const order = ['working', 'not_in', 'no_check_out', 'present', 'leave', 'not_counted', 'holiday', 'off'];
  list.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  const n = (...s) => list.filter((r) => s.includes(r.status)).length;
  return { today, rows: list, counts: { working: n('working'), finished: n('present'), notIn: n('not_in'), leave: n('leave') } };
}

function rangeOf(clinic, q) {
  const today = clinicToday(clinic);
  const to = isDay(q.to) && q.to <= today ? q.to : today;
  let from = isDay(q.from) && q.from <= to ? q.from : `${to.slice(0, 7)}-01`;
  if (from < addDays(to, 1 - MAX_RANGE)) from = addDays(to, 1 - MAX_RANGE);
  return { from, to, today };
}

/** Everyone's days, newest first, with filters: from, to, person, role, status, page. */
export async function records(clinic, user, q = {}) {
  requireOn(clinic);
  requireAll(user);
  await closeDays(clinic);
  const { from, to, today } = rangeOf(clinic, q);
  const people = (await query(`${PEOPLE} WHERE u.clinic_id = $1 AND u.status <> 'invited' ORDER BY lower(coalesce(u.display_name, u.name))`, [clinic.id])).rows;
  const by = new Map(people.map((p) => [p.id, p]));
  const wanted = people.filter((p) => (!isUuid(q.person) || p.id === q.person) && (!q.role || p.role === q.role)).map((p) => p.id);
  const cal = await loadCalendar(clinic, today, today);
  const { rows } = await query(
    `${DAYS} JOIN clinic_users u ON u.id = d.clinic_user_id WHERE d.clinic_id = $1 AND d.day BETWEEN $2::date AND $3::date AND d.clinic_user_id = ANY($4) ORDER BY d.day DESC, lower(coalesce(u.display_name, u.name))`,
    [clinic.id, from, to, wanted],
  );
  let list = rows.map((r) => {
    const p = by.get(r.clinic_user_id);
    const d = r.day === today ? current(clinic, cal, p, today, r) : r;
    return { person: { id: p.id, name: p.name, role: roleOf(p) }, ...readDay(clinic, d, d.entries) };
  });
  if ([...STATUSES, 'away'].includes(q.status)) list = list.filter((r) => has(r, q.status));
  const page = Math.max(1, Math.floor(Number(q.page)) || 1);
  const roles = [...new Map(people.map((p) => [p.role, roleOf(p)]))].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label));
  return {
    from, to, today, page, total: list.length, pages: Math.max(1, Math.ceil(list.length / PAGE)), rows: list.slice((page - 1) * PAGE, page * PAGE),
    people: people.map((p) => ({ id: p.id, name: p.name })), roles, statuses: [['present', 'Present'], ['half_day', 'Half day'], ['late', 'Late'], ['left_early', 'Left early'], ['no_check_out', 'No check-out'], ['absent', 'Absent'], ['leave', 'On leave'], ...(networksOf(clinic).length || q.status === 'away' ? [['away', 'Not on clinic internet']] : [])],
  };
}

/** The days between two dates, with their person: [{ person, judged, ...readDay }], by day and then name. */
export async function daysBetween(clinic, from, to) {
  const { rows } = await query(
    `SELECT x.*, p.name, p.role, p.role_name FROM (${DAYS} WHERE d.clinic_id = $1 AND d.day BETWEEN $2::date AND $3::date) x JOIN (${PEOPLE} WHERE u.clinic_id = $1) p ON p.id = x.clinic_user_id
      ORDER BY x.day, lower(p.name), p.id`,
    [clinic.id, from, to],
  );
  return rows.map((r) => {
    const d = readDay(clinic, r, r.entries);
    return { person: { id: r.clinic_user_id, name: r.name, role: roleOf(r) }, entries: r.entries, ...d };
  });
}
/** The finished days of one day, for the morning's alerts. */
export const finishedDay = (clinic, day) => daysBetween(clinic, day, day);

/** Today isn't over, so neither the report nor its file has it. */
const finishedUntil = (clinic, to) => { const last = addDays(clinicToday(clinic), -1); return to < last ? to : last; };

/** Reports, Attendance: one row per person for the range. */
export async function attendanceReport(clinic, user, { from, to }) {
  requireOn(clinic);
  requireAll(user);
  await closeDays(clinic);
  const until = finishedUntil(clinic, to);
  const by = new Map();
  for (const d of from <= until ? await daysBetween(clinic, from, until) : []) by.set(d.person.id, [...(by.get(d.person.id) ?? []), d]);
  const rows = [...by.values()].map((days) => ({ ...days[0].person, ...totalsOf(days, addDays(until, 1)) })).sort((a, b) => a.name.localeCompare(b.name));
  const keys = ['workingDays', ...STATUSES, 'workedMinutes', 'expectedMinutes', 'overtimeMinutes'];
  return { until, rows, totals: Object.fromEntries(keys.map((k) => [k, rows.reduce((n, r) => n + r[k], 0)])) };
}

const EXPORTS = { summary: 'Summary', days: 'Day by day', pdf: 'PDF' };
/** The report was taken out of the app: kept in the audit log. `days`: with every finished day of the range. */
export async function exportAttendance({ clinic, user, ip }, q = {}) {
  requireOn(clinic);
  requireAll(user);
  if (!Object.hasOwn(EXPORTS, q.what ?? '')) throw validationError({ what: 'Choose what to export' });
  const { from, to } = rangeOf(clinic, q);
  await closeDays(clinic);
  const until = finishedUntil(clinic, to);
  const tz = tzOf(clinic);
  const rows = q.what === 'days' && from <= until ? (await daysBetween(clinic, from, until)).map(({ person: p, entries, ...d }) => ({ ...d, name: p.name, role: p.role, times: entries.length ? wordsOf(entries, null, tz) : '' })) : [];
  await audit({
    actorType: 'clinic_user', actorId: user.id, action: 'attendance.exported', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { what: EXPORTS[q.what], from, to: until < from ? to : until },
  });
  return { rows };
}

// ---------------------------------------------------------------- one day, and correcting it
/** Nobody corrects their own times but the owner, and only the owner those of people who manage the clinic. */
export const mayCorrect = (user, p) => corrects(user) && (user.role === 'owner' || (p.id !== user.id && !manages(p)));
/** The people who may correct this person's attendance. */
export const correctorsOf = (clinic, p, db) => staffWho(clinic.id, (s, u) => s['attendance.staff'] === 'manage' && (u.role === 'owner' || (u.id !== p.id && !manages(p))), db);

export async function dayDetail(clinic, user, id, date) {
  requireOn(clinic);
  if (user.role === 'support') throw deny('attendance');
  if (id !== user.id) requireAll(user);
  const today = clinicToday(clinic);
  if (!isDay(date) || date > today) throw missing('day');
  await closeDays(clinic);
  const p = await person(clinic, id);
  const row = await dayRow({ query }, p.id, date);
  const d = row && date < today ? row : current(clinic, await loadCalendar(clinic, date, date), p, date, row);
  const tz = tzOf(clinic);
  const time = (iso) => (iso ? localParts(iso, tz).time : '');
  const all = seesAll(user);
  const { rows: history } = await query(
    `SELECT l.id, l.created_at, l.meta, coalesce(u.display_name, u.name) AS who FROM audit_log l LEFT JOIN clinic_users u ON u.id = l.actor_id
      WHERE l.clinic_id = $1 AND l.action = 'attendance.corrected' AND l.target_id = $2 AND l.meta->>'day' = $3 ORDER BY l.id DESC`,
    [clinic.id, p.id, date],
  );
  const asked = (await query(
    `SELECT r.id, r.entries, r.reason, r.status, r.answer, coalesce(u.display_name, u.name) AS who FROM attendance_requests r LEFT JOIN clinic_users u ON u.id = r.decided_by
      WHERE r.clinic_user_id = $1 AND r.day = $2::date ORDER BY r.created_at DESC LIMIT 1`, [p.id, date])).rows[0];
  const me = p.id === user.id;
  return {
    // Accepted, it shows in the corrections.
    request: ['waiting', 'declined'].includes(asked?.status) ? { id: asked.id, status: asked.status, times: askedWords(asked.entries), reason: asked.reason, answer: asked.answer, who: asked.who } : null,
    canAsk: me && !mayCorrect(user, p) && asked?.status !== 'waiting' && !recordProblem(clinic, p, date, row),
    person: { id: p.id, name: p.name, role: roleOf(p), me }, ...readDay(clinic, d, d.entries),
    recorded: !!row, marked: d.marked === 'leave', onLeave: d.kind === 'leave',
    entries: d.entries.map((e) => ({
      id: e.id, in: time(e.in), out: time(e.out), missed: e.missed, away: e.away === true, nextDay: !!e.out && localParts(e.out, tz).date > date,
      // Where it was done from is for those who look after attendance.
      ...(all ? { from: [e.inDevice && deviceOf(e.inDevice), e.inIp].filter(Boolean).join(' · '), to: [e.outDevice && deviceOf(e.outDevice), e.outIp].filter(Boolean).join(' · ') } : {}),
    })),
    history: history.map((h) => ({ id: String(h.id), at: h.created_at, who: h.who ?? 'Former staff', from: h.meta.from, to: h.meta.to, reason: h.meta.reason })),
    canCorrect: mayCorrect(user, p), today,
  };
}

export const entriesSchema = z.array(z.object({ in: z.string().trim().default(''), out: z.string().trim().nullish().transform((v) => v ?? '') })).max(10, 'Up to 10 check-ins a day');
const correction = z.object({
  entries: entriesSchema.default([]),
  leave: z.boolean().default(false),
  reason: z.string({ error: 'Say why it is corrected' }).trim().min(3, 'Say why it is corrected').max(300, 'Use at most 300 characters'),
});

/** The day's times in words, for the history: "09:04–13:00, 14:00–no check-out". */
export const wordsOf = (list, marked, tz) => (list.length
  ? list.map((e) => `${localParts(e.in, tz).time}–${e.out ? localParts(e.out, tz).time : e.missed ? 'no check-out' : 'still working'}`).join(', ')
  : marked === 'leave' ? 'On leave' : 'No check-in');
/** The same for the times someone asked for. */
export const askedWords = (entries) => entries.map((e) => `${e.in}–${e.out || 'still working'}`).join(', ');
/** "Mon, 28 Dec" */
export const dayName = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Why nothing can be recorded for that day, or null. */
export function recordProblem(clinic, p, date, existing) {
  if (!existing && date < (clinic.settings?.attendance?.since ?? clinicToday(clinic))) return new HttpError(409, 'BEFORE_START', 'Attendance wasn’t recorded yet on that day.');
  if (localParts(p.joined_at, tzOf(clinic)).date > date) return new HttpError(409, 'BEFORE_JOINING', 'They hadn’t joined the clinic yet on that day.');
  return null;
}

/**
 * Checks the times a day should have (`entries`, by the clinic's clock) against the day as it is (`d`, null when nothing is
 * recorded) and the days around it: { before, next, fields }, with the problems in `fields`. A check-out earlier than its
 * check-in is after midnight. Times left as they were keep their exact moment, device and address.
 */
export async function planDay(t, clinic, p, date, d, entries) {
  const tz = tzOf(clinic);
  const today = clinicToday(clinic);
  const now = Date.now();
  const fields = {};
  const before = (d?.entries ?? []).map((e) => ({ ...e, in: new Date(e.in).getTime(), out: e.out ? new Date(e.out).getTime() : null }));
  const next = entries.map((e, i) => {
    if (!TIME.test(e.in)) { fields[`entries.${i}`] = 'Enter the check-in time'; return null; }
    if (e.out && !TIME.test(e.out)) { fields[`entries.${i}`] = 'Enter the check-out time'; return null; }
    const same = before.find((b) => localParts(b.in, tz).time === e.in);
    const start = same?.in ?? zonedInstant(date, e.in, tz).getTime();
    let end = null;
    if (e.out) {
      const late = mins(e.out) < mins(e.in);
      end = same?.out && localParts(same.out, tz).time === e.out ? same.out : zonedInstant(late ? addDays(date, 1) : date, e.out, tz).getTime();
      // Both in the same minute: the check-in's seconds must not put it after its check-out.
      if (end < start) end = start;
      if (end - start > FORGOTTEN_HOURS * 3_600_000) { fields[`entries.${i}`] = late ? 'The check-out is before the check-in' : `More than ${FORGOTTEN_HOURS} hours: check the times`; return null; }
    }
    if (start > now || (end && end > now)) { fields[`entries.${i}`] = 'That time hasn’t come yet'; return null; }
    // Only a check-out that was already missing may stay so.
    const missed = !end && (!!same?.missed || e.missed === true);
    if (!end && !missed && date < today && !(same && !same.out)) { fields[`entries.${i}`] = 'Enter the check-out time'; return null; }
    return { start, end, missed, keep: same ?? null, i };
  });
  if (Object.keys(fields).length) return { before, next, fields };
  next.sort((a, b) => a.start - b.start);
  // The days around it too: a night shift may run into the next morning.
  const around = (await t.query(
    `SELECT e.in_at, coalesce(e.out_at, CASE WHEN e.missed_out THEN e.in_at ELSE now() END) AS until FROM attendance_entries e JOIN attendance_days x ON x.id = e.day_id
      WHERE e.clinic_user_id = $1 AND x.day BETWEEN $2::date - 1 AND $2::date + 1 AND x.day <> $2::date`, [p.id, date])).rows
    .map((r) => ({ start: new Date(r.in_at).getTime(), end: new Date(r.until).getTime() }));
  const stop = (e) => e.end ?? (e.missed ? e.start : now);
  next.forEach((e, i) => {
    const prev = next[i - 1];
    if (prev && (e.start < stop(prev) || e.start === prev.start)) fields[`entries.${e.i}`] = 'It overlaps the check-in before it';
    else if (!e.end && !e.missed && i < next.length - 1) fields[`entries.${e.i}`] = 'Enter the check-out time';
    else if (around.some((a) => e.start < a.end && a.start < stop(e))) fields[`entries.${e.i}`] = 'It overlaps a check-in on the day before or after';
  });
  if (next.some((e) => !e.end && !e.missed)
    && (await t.query('SELECT 1 FROM attendance_entries WHERE clinic_user_id = $1 AND day_id IS DISTINCT FROM $2 AND out_at IS NULL AND NOT missed_out', [p.id, d?.id ?? null])).rowCount) {
    fields[`entries.${next.at(-1).i}`] = 'They are still checked in from another day';
  }
  return { before, next, fields };
}
/** What a plan changes, in words: { from, to }. */
export const changeOf = (clinic, d, plan, marked = null) => ({
  from: wordsOf(plan.before, d?.marked ?? null, tzOf(clinic)), to: wordsOf(plan.next.map((e) => ({ in: e.start, out: e.end, missed: e.missed })), marked, tzOf(clinic)),
});

/** Saves a checked plan, with the reason in the audit log, and tells the person. `asked`: it is what they asked for. */
export async function savePlan(t, { clinic, user, ip }, p, date, d, plan, { marked = null, reason, asked = false }) {
  const { from, to } = changeOf(clinic, d, plan, marked);
  await t.query('DELETE FROM attendance_entries WHERE day_id = $1', [d.id]);
  for (const e of plan.next) {
    const k = e.keep;
    const sameOut = k && k.out === e.end;
    await t.query(
      `INSERT INTO attendance_entries (day_id, clinic_user_id, in_at, out_at, missed_out, in_ip, in_device, out_ip, out_device, in_away) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [d.id, p.id, new Date(e.start), e.end ? new Date(e.end) : null, e.missed, k?.inIp ?? null, k?.inDevice ?? null, sameOut ? k.outIp : null, sameOut ? k.outDevice : null, k?.away ?? null],
    );
  }
  // A finished day that had no row yet is closed with it, so its hours are kept too.
  await t.query('UPDATE attendance_days SET marked = $2, closed_at = CASE WHEN day < $3::date THEN coalesce(closed_at, now()) ELSE closed_at END WHERE id = $1', [d.id, marked, clinicToday(clinic)]);
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'attendance.corrected', clinicId: clinic.id, targetType: 'clinic_user', targetId: p.id, meta: { name: p.name, day: date, from, to, reason, ...(asked ? { asked } : {}) }, ip }, t);
  await notify(t, clinic.id, [p.id], {
    kind: 'attendance.corrected', path: `attendance?day=${date}`,
    title: asked ? `Accepted: your correction for ${dayName(date)}` : `Your attendance of ${dayName(date)} was corrected`, body: asked ? `Now ${to}` : `${from} → ${to} · ${reason}`,
  }, user.id);
}

/** Sets a day's check-ins and check-outs, or marks a missed day as leave, with a reason. */
export async function correctDay(ctx, id, date, body) {
  const { clinic, user } = ctx;
  requireOn(clinic);
  if (!corrects(user)) throw deny('correcting attendance');
  const today = clinicToday(clinic);
  if (!isDay(date) || date > today) throw missing('day');
  await closeDays(clinic);
  const v = parse(correction, body);
  await tx(async (t) => {
    await lockPerson(t, isUuid(id) ? id : null);
    const p = await person(clinic, id, t);
    if (!mayCorrect(user, p)) {
      throw new HttpError(403, 'OWNER_ONLY', p.id === user.id ? 'You can’t correct your own attendance. Ask the owner.' : 'Only the owner can correct the attendance of someone who manages the clinic.');
    }
    const existing = await dayRow(t, p.id, date);
    const problem = recordProblem(clinic, p, date, existing);
    if (problem) throw problem;
    const d = existing ?? await ensureDay(t, clinic, p, date);
    const plan = await planDay(t, clinic, p, date, d, v.entries);
    if (v.leave && v.entries.length) plan.fields.leave = 'Take off the check-ins first: someone on leave has none';
    else if (v.leave && date === today) plan.fields.leave = 'Enter today’s leave on their working hours page';
    if (Object.keys(plan.fields).length) throw validationError(plan.fields);
    const marked = v.leave ? 'leave' : null;
    const change = changeOf(clinic, d, plan, marked);
    if (change.from === change.to) throw validationError({ _: 'Nothing was changed.' }, 'Nothing was changed.');
    await savePlan(t, ctx, p, date, d, plan, { marked, reason: v.reason });
    // What they asked for that day is settled by it.
    await t.query(`UPDATE attendance_requests SET status = 'accepted', decided_by = $3, decided_at = now() WHERE clinic_user_id = $1 AND day = $2::date AND status = 'waiting'`, [p.id, date, user.id]);
  });
  return dayDetail(clinic, user, id, date);
}

// ---------------------------------------------------------------- settings (Clinic setup)
const saved = (clinic) => ({ on: attendanceOn(clinic), graceMinutes: graceOf(clinic), since: clinic.settings?.attendance?.since ?? null, networks: networksOf(clinic) });
/** `here`: the connection this is asked from, to save it as the clinic's. A support session isn't at the clinic. */
export const settingsJson = ({ clinic, user, ip }) => ({ ...saved(clinic), here: user.role === 'support' ? null : networkOf(ip) });

const settingsSchema = z.object({
  on: z.boolean({ error: 'Choose on or off' }).optional(),
  graceMinutes: z.coerce.number({ error: 'Enter the minutes' }).int('Use whole minutes').min(0, 'Use 0 to 120 minutes').max(120, 'Use 0 to 120 minutes').optional(),
  // The connection it is sent from becomes one of the clinic's: nobody has to look up an address.
  addNetwork: z.literal(true).optional(),
  removeNetwork: z.string().optional(),
});

/** Turning it on starts today: no one is absent for the days before, nor for the time it was off. */
export async function saveSettings(ctx, body) {
  const { clinic, user, ip } = ctx;
  const v = parse(settingsSchema, body);
  const before = saved(clinic);
  const { here } = settingsJson(ctx);
  const networks = before.networks.filter((n) => n !== v.removeNetwork);
  if (v.addNetwork) {
    if (!here) throw new HttpError(409, 'NO_NETWORK', 'This connection can’t be saved. Open this page at the clinic.');
    if (!networks.includes(here)) networks.push(here);
    if (networks.length > MAX_NETWORKS) throw new HttpError(409, 'TOO_MANY_NETWORKS', `Up to ${MAX_NETWORKS} connections. Remove one that isn’t used any more.`);
  }
  const next = { on: v.on ?? before.on, graceMinutes: v.graceMinutes ?? before.graceMinutes, since: before.since, networks };
  const today = clinicToday(clinic);
  // The days it was on are closed before it goes off.
  if (before.on && !next.on) await closeDays(clinic);
  const starts = next.on && !before.on;
  if (starts) next.since = today;
  const changed = [before.on !== next.on && `Attendance ${next.on ? 'on' : 'off'}`, before.graceMinutes !== next.graceMinutes && `Late after ${next.graceMinutes} minutes`,
    ...networks.filter((n) => !before.networks.includes(n)).map((n) => `Clinic internet ${n} added`), ...before.networks.filter((n) => !networks.includes(n)).map((n) => `Clinic internet ${n} removed`)].filter(Boolean);
  if (!changed.length) return { ...next, here, changed };
  await tx(async (t) => {
    await t.query(
      `UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{attendance}', $2::jsonb), updated_at = now(),
              attendance_closed_to = CASE WHEN $3 THEN greatest(attendance_closed_to, $4::date - 1) ELSE attendance_closed_to END WHERE id = $1`,
      [clinic.id, JSON.stringify(next), starts, today],
    );
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section: 'Attendance', changed } }, t);
  });
  return { ...next, here, changed };
}
