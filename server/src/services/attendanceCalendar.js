// The attendance calendar: a day, a week, a month or a year of one person's or everyone's attendance, with totals, and
// the same records for its CSV file. Everyone has their own; everyone's is for those who may see it.
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { deny } from '../lib/records.js';
import { addDays } from '../lib/zonedTime.js';
import { DAYS, HALF_DAY, PEOPLE, STATUSES, closeDays, current, daysOff, has, isDay, loadCalendar, readDay, requireAll, requireOn, roleOf, totalsOf, wordsOf } from './attendance.js';
import { isUuid } from './overview.js';
import { clinicToday } from './staff.js';

const VIEWS = ['day', 'week', 'month', 'year'];

/** The first and last day of the view's period around a day. Weeks start on Monday. */
export function periodOf(view, date) {
  if (view === 'week') { const from = addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7)); return { from, to: addDays(from, 6) }; }
  if (view === 'month') { const from = `${date.slice(0, 7)}-01`; return { from, to: addDays(`${addDays(from, 31).slice(0, 7)}-01`, -1) }; }
  if (view === 'year') return { from: `${date.slice(0, 4)}-01-01`, to: `${date.slice(0, 4)}-12-31` };
  return { from: date, to: date };
}

/** Reads the period: { …, people: [{ person, active, days: [readDay + asked, entries], totals }] }, days matching the status only. */
async function load(clinic, user, q) {
  requireOn(clinic);
  if (user.role === 'support') throw deny('attendance');
  const mine = q.mine === '1';
  if (!mine) requireAll(user);
  await closeDays(clinic);
  const today = clinicToday(clinic);
  const view = VIEWS.includes(q.view) ? q.view : 'month';
  const date = isDay(q.date) && q.date <= today ? q.date : today;
  const { from, to } = periodOf(view, date);
  const last = to < today ? to : today;
  const staff = (await query(`${PEOPLE} WHERE u.clinic_id = $1 AND u.status <> 'invited' ORDER BY lower(coalesce(u.display_name, u.name)), u.id`, [clinic.id])).rows;
  const one = mine ? user.id : isUuid(q.person) ? q.person : null;
  const wanted = staff.filter((p) => (!one || p.id === one) && (mine || !q.role || p.role === q.role));
  const ids = wanted.map((p) => p.id);
  const status = [...STATUSES, 'away'].includes(q.status) ? q.status : null;
  const [{ rows }, asked, cal, first] = await Promise.all([
    query(`${DAYS} WHERE d.clinic_id = $1 AND d.day BETWEEN $2::date AND $3::date AND d.clinic_user_id = ANY($4) ORDER BY d.day`, [clinic.id, from, last, ids]),
    query(`SELECT clinic_user_id, to_char(day, 'YYYY-MM-DD') AS day FROM attendance_requests WHERE clinic_id = $1 AND status = 'waiting' AND day BETWEEN $2::date AND $3::date`, [clinic.id, from, last]),
    loadCalendar(clinic, today, today),
    query(`SELECT to_char(min(day), 'YYYY-MM-DD') AS day FROM attendance_days WHERE clinic_id = $1 AND ($2::uuid IS NULL OR clinic_user_id = $2)`, [clinic.id, one]),
  ]);
  const waiting = new Set(asked.rows.map((r) => r.clinic_user_id + r.day));
  const by = new Map(ids.map((id) => [id, []]));
  for (const r of rows) by.get(r.clinic_user_id).push(r);
  const people = [];
  for (const p of wanted) {
    const list = by.get(p.id);
    // Today isn't closed: it is worked out as it stands, also for those who haven't come.
    if (last === today && p.status === 'active' && !list.some((r) => r.day === today)) list.push(current(clinic, cal, p, today, null));
    if (!list.length && p.status !== 'active' && !one) continue; // left before this period
    const days = list.map((r) => {
      const d = r.day === today ? current(clinic, cal, p, today, r.id ? r : null) : r;
      return { ...readDay(clinic, d, d.entries), entries: d.entries, asked: waiting.has(p.id + r.day) };
    });
    const shown = status ? days.filter((d) => has(d, status)) : days;
    if (status && !shown.length && !one) continue;
    people.push({ person: { id: p.id, name: p.name, role: roleOf(p) }, days: shown, all: days, totals: totalsOf(days, today) });
  }
  return { view, date, from, to, last, today, mine, status, staff, people, first: first.rows[0].day ?? today, holidays: await daysOff(clinic, from, to) };
}

const KEYS = ['workingDays', ...STATUSES, 'workedMinutes', 'expectedMinutes'];
const sumOf = (list) => Object.fromEntries(KEYS.map((k) => [k, list.reduce((n, t) => n + t[k], 0)]));

/**
 * GET /attendance/calendar?view=&date=&person=&role=&status=&mine=1. The status decides which days show; the totals are
 * always those of the whole period, up to yesterday. A year of several people comes as totals per month.
 */
export async function calendar(clinic, user, q = {}) {
  const c = await load(clinic, user, q);
  const single = c.mine || isUuid(q.person);
  const perMonth = c.view === 'year' && !single;
  const months = Array.from({ length: 12 }, (_, i) => `${c.from.slice(0, 4)}-${String(i + 1).padStart(2, '0')}`);
  return {
    view: c.view, date: c.date, from: c.from, to: c.to, today: c.today, first: c.first, single, halfDay: HALF_DAY * 100, holidays: c.holidays,
    totals: sumOf(c.people.map((p) => p.totals)),
    people: c.people.map(({ person, days, all, totals }) => ({
      person, totals,
      ...(perMonth ? { months: months.map((m) => ({ month: m, ...totalsOf(all.filter((d) => d.date.startsWith(m)), c.today) })) } : { days: days.map(({ entries, breaks, expectedMinutes, overdue, ...d }) => d) }),
    })),
    ...(c.mine ? {} : {
      options: {
        people: c.staff.map((p) => ({ id: p.id, name: p.name })),
        roles: [...new Map(c.staff.map((p) => [p.role, roleOf(p)]))].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label)),
      },
    }),
  };
}

/** The calendar's records for a file, with each person's totals. Taking them out of the app is kept in the audit log. */
export async function exportCalendar({ clinic, user, ip }, q = {}) {
  const c = await load(clinic, user, q);
  const tz = clinic.timezone || 'UTC';
  const rows = c.people.flatMap(({ person: p, days }) => days.map(({ entries, ...d }) => ({ ...d, name: p.name, role: p.role, times: entries.length ? wordsOf(entries, null, tz) : '' })))
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  await audit({
    actorType: 'clinic_user', actorId: user.id, action: 'attendance.exported', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { what: c.mine ? 'Own calendar' : 'Calendar', from: c.from, to: c.last },
  });
  return { from: c.from, to: c.last, rows, people: c.people.map(({ person, totals }) => ({ ...person, ...totals })), totals: sumOf(c.people.map((p) => p.totals)) };
}
