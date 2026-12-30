// The HR overview (what waits, who is off, what comes up), the alerts in the top bar, and the daily reminders.
import { query } from '../../db.js';
import { can, moduleOn, staffWho } from '../../lib/records.js';
import { addDays } from '../../lib/zonedTime.js';
import { attendanceOn, dayName, todayList } from '../attendance.js';
import { waitingRequests } from '../attendanceRequests.js';
import { balancesOf, waitingForMe } from '../leave.js';
import { notify } from '../notifications.js';
import { clinicToday } from '../staff.js';
import { employees, hrFor, manages } from './kit.js';
import { noticesPage, noticesWaiting } from './notices.js';
import { lastRun, mySlips, payrollWaiting } from './payroll.js';
import { reviewsWaiting } from './performance.js';
import { changesWaiting, myNextDays } from './shifts.js';

export const HR_KEYS = ['hr.people', 'hr.leave', 'hr.shifts', 'hr.payroll', 'hr.reviews', 'hr.hiring', 'hr.notices'];
const EXPIRY_DAYS = 30;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const expiring = (clinic, today, days) => query(
  `SELECT x.id, x.name, to_char(x.expires_on, 'YYYY-MM-DD') AS day, x.clinic_user_id AS "personId", coalesce(u.display_name, u.name) AS person FROM hr_documents x JOIN clinic_users u ON u.id = x.clinic_user_id
    WHERE x.clinic_id = $1 AND u.status <> 'disabled' AND x.expires_on <= $2::date + $3::int ORDER BY x.expires_on LIMIT 50`, [clinic.id, today, days]);

export async function overview(ctx) {
  const { clinic, user } = ctx;
  hrFor(ctx);
  if (!HR_KEYS.some((k) => can(user, k))) hrFor(ctx, 'hr.people', 'the HR portal');
  const today = clinicToday(clinic);
  const people = await employees(clinic);
  const records = can(user, 'hr.people');
  const waiting = [];
  const add = (n, label, path) => { if (n) waiting.push({ n, label, path }); };
  if (can(user, 'hr.leave')) add(await waitingForMe(clinic, user), 'leave requests', 'hr/leave');
  add(await changesWaiting(clinic, user), 'shift changes', 'hr/shifts');
  if (attendanceOn(clinic) && user.permissions?.['attendance.staff'] === 'manage') add((await waitingRequests(clinic, user)).rows.length, 'attendance corrections', 'attendance?tab=requests');
  for (const r of await payrollWaiting(clinic, user)) add(1, `payroll to approve: ${r.name}`, `hr/payroll/${r.id}`);
  if (records) add((await query(`SELECT count(DISTINCT o.clinic_user_id)::int AS n FROM hr_onboarding o JOIN clinic_users u ON u.id = o.clinic_user_id WHERE o.clinic_id = $1 AND o.done_at IS NULL AND u.status <> 'disabled'`, [clinic.id])).rows[0].n, 'people being onboarded', 'hr/people');
  const off = can(user, 'hr.leave') ? (await query(
    `SELECT l.id, coalesce(u.display_name, u.name) AS name, to_char(l.start_date, 'YYYY-MM-DD') AS "from", to_char(l.end_date, 'YYYY-MM-DD') AS "to" FROM clinic_staff_leave l JOIN clinic_users u ON u.id = l.clinic_user_id
      WHERE l.clinic_id = $1 AND l.kind = 'leave' AND l.status = 'approved' AND u.status <> 'disabled' AND l.end_date >= $2::date AND l.start_date <= $2::date + 14 ORDER BY l.start_date`, [clinic.id, today])).rows : [];
  const coming = [];
  if (records) {
    for (const p of people) {
      if (p.probation_ends && p.probation_ends <= addDays(today, EXPIRY_DAYS)) coming.push({ day: p.probation_ends, text: `${p.name}’s probation ${p.probation_ends < today ? 'ended' : 'ends'}`, path: `hr/people/${p.id}` });
      if (p.last_day && p.last_day <= addDays(today, EXPIRY_DAYS)) coming.push({ day: p.last_day, text: `${p.name}’s last day`, path: `hr/people/${p.id}` });
    }
    for (const d of (await expiring(clinic, today, EXPIRY_DAYS)).rows) coming.push({ day: d.day, text: `${d.person}: ${d.name} ${d.day < today ? 'expired' : 'expires'}`, late: d.day < today, path: `hr/people/${d.personId}?tab=documents` });
  }
  if (can(user, 'hr.hiring')) {
    for (const i of (await query(`SELECT to_char(i.starts_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day, c.name, c.job_id FROM hr_interviews i JOIN hr_candidates c ON c.id = i.candidate_id WHERE i.clinic_id = $1 AND i.status = 'planned' ORDER BY i.starts_at LIMIT 20`, [clinic.id, clinic.timezone || 'UTC'])).rows) coming.push({ day: i.day, text: `Interview with ${i.name}`, late: i.day < today, path: `hr/recruitment?job=${i.job_id}` });
  }
  for (const h of (await query(`SELECT to_char(day, 'YYYY-MM-DD') AS day, name FROM clinic_holidays WHERE clinic_id = $1 AND day BETWEEN $2::date AND $2::date + 30`, [clinic.id, today])).rows) coming.push({ day: h.day, text: `Holiday: ${h.name}`, path: 'hr/announcements' });
  coming.sort((a, b) => a.day.localeCompare(b.day));
  const sees = attendanceOn(clinic) && ['view', 'manage'].includes(user.permissions?.['attendance.staff']);
  const c = sees ? (await todayList(clinic, user)).counts : null;
  const by = new Map();
  if (records) for (const p of people) { const k = p.department_id ?? 'none'; by.set(k, { id: k, name: p.department ?? 'No department', n: (by.get(k)?.n ?? 0) + 1 }); }
  return {
    today, waiting, off, coming, leave: can(user, 'hr.leave'),
    attendance: c && { came: c.working + c.finished, expected: c.working + c.finished + c.notIn, notIn: c.notIn }, payroll: can(user, 'hr.payroll') ? await lastRun(clinic) : null,
    counts: { people: people.length, probation: records ? people.filter((p) => p.status === 'active' && p.employment_status === 'probation').length : null, offToday: can(user, 'hr.leave') ? off.filter((o) => o.from <= today).length : null, openings: can(user, 'hr.hiring') ? (await query(`SELECT count(*)::int AS n FROM hr_jobs WHERE clinic_id = $1 AND status = 'open'`, [clinic.id])).rows[0].n : null,
      candidates: can(user, 'hr.hiring') ? (await query(`SELECT count(*)::int AS n FROM hr_candidates c JOIN hr_jobs j ON j.id = c.job_id WHERE c.clinic_id = $1 AND j.status = 'open' AND c.stage NOT IN ('hired', 'rejected')`, [clinic.id])).rows[0].n : null },
    departments: [...by.values()].sort((a, b) => (a.id === 'none') - (b.id === 'none') || b.n - a.n), canInvite: user.canManageStaff || manages(user),
  };
}

/** GET /my-hr: what waits for the person themselves, for the tabs of their HR page. */
export async function myOverview(ctx) {
  hrFor(ctx);
  const { clinic, user } = ctx;
  const one = async (sql) => (await query(sql, [clinic.id, user.id])).rows[0].n;
  return {
    leave: can(user, 'hr.leave') ? 0 : await waitingForMe(clinic, user),
    shifts: await one(`SELECT count(*)::int AS n FROM hr_shift_requests WHERE clinic_id = $1 AND swap_with = $2 AND status = 'colleague'`),
    performance: await reviewsWaiting(clinic, user), notices: await noticesWaiting(clinic, user),
    interviews: await one(`SELECT count(*)::int AS n FROM hr_interviews WHERE clinic_id = $1 AND interviewer_id = $2 AND status = 'planned'`),
    hasInterviews: !!(await one(`SELECT count(*)::int AS n FROM hr_interviews WHERE clinic_id = $1 AND interviewer_id = $2 AND status <> 'cancelled'`)),
    details: await one(`SELECT count(*)::int AS n FROM hr_onboarding WHERE clinic_id = $1 AND clinic_user_id = $2 AND by_employee AND done_at IS NULL`),
  };
}

/** GET /my-hr/home: a person's own HR at a glance. What to do comes first; the rest is what they look up most. */
export async function myHome(ctx) {
  const n = await myOverview(ctx);
  const { clinic, user } = ctx;
  const today = clinicToday(clinic);
  const [next, { slips }, { notices, holidays }, balances, leave] = [await myNextDays(ctx, 7), await mySlips(ctx), await noticesPage(ctx), await balancesOf(clinic, user.id, Number(today.slice(0, 4))), (await query(
    `SELECT id, status, to_char(start_date, 'YYYY-MM-DD') AS "from", to_char(end_date, 'YYYY-MM-DD') AS "to" FROM clinic_staff_leave
      WHERE clinic_user_id = $1 AND kind = 'leave' AND status IN ('approved', 'pending') AND end_date >= $2::date ORDER BY start_date LIMIT 3`, [user.id, today])).rows];
  const confirm = notices.filter((x) => x.needsMe).length;
  const todo = [
    [confirm, confirm === 1 ? 'announcement to confirm' : 'announcements to confirm', 'notices'], [n.performance, n.performance === 1 ? 'review waits for you' : 'reviews wait for you', 'performance'],
    [n.shifts, n.shifts === 1 ? 'colleague asks to swap a shift' : 'colleagues ask to swap a shift', 'shifts'], [n.interviews, n.interviews === 1 ? 'interview to hold' : 'interviews to hold', 'interviews'],
    [n.details, n.details === 1 ? 'onboarding step to do' : 'onboarding steps to do', 'details'],
  ].filter(([k]) => k).map(([k, text, tab]) => ({ n: k, text, tab }));
  return { today, todo, next, balances, leave, slip: slips[0] ?? null, notices: notices.filter((x) => x.mine).slice(0, 3).map(({ id, kind, title, at, fresh }) => ({ id, kind, title, at, fresh })), holidays: holidays.slice(0, 3) };
}

/** Alerts for the top bar (leave has its own). */
export async function hrWaiting(clinic, user) {
  if (!moduleOn(clinic, 'hr') || user.role === 'support') return [];
  const out = [];
  const shifts = await changesWaiting(clinic, user);
  if (shifts) out.push({ key: 'shifts:approve', title: `${plural(shifts, 'shift change')} to approve`, detail: 'Staff asked to change or swap a shift.', path: 'hr/shifts' });
  for (const r of await payrollWaiting(clinic, user)) out.push({ key: `payroll:${r.id}`, title: `${r.name} payroll to approve`, detail: 'Check the payslips, then approve it or send it back.', path: `hr/payroll/${r.id}` });
  return out;
}

/** Once a day (dailyNotifications.js): documents running out, probation ending, and today's interviews. */
export async function hrDaily(clinic) {
  if (!moduleOn(clinic, 'hr')) return;
  const today = clinicToday(clinic);
  const db = { query };
  const keepers = await staffWho(clinic.id, (s) => s['hr.people'] === 'manage');
  for (const d of (await expiring(clinic, today, EXPIRY_DAYS)).rows) {
    const gone = d.day < today;
    await notify(db, clinic.id, [...keepers, d.personId], { kind: 'hr.expiring', title: `${d.person}: ${d.name} ${gone ? 'has expired' : `expires on ${dayName(d.day)}`}`, body: 'Add the renewed document.', path: 'my-hr?tab=details', once: `hr-doc:${d.id}:${d.day}:${gone ? 'gone' : 'soon'}` });
  }
  const soon = await query(
    `SELECT e.clinic_user_id AS id, coalesce(u.display_name, u.name) AS name, to_char(e.probation_ends, 'YYYY-MM-DD') AS day FROM hr_employees e JOIN clinic_users u ON u.id = e.clinic_user_id
      WHERE e.clinic_id = $1 AND u.status <> 'disabled' AND e.employment_status = 'probation' AND e.probation_ends <= $2::date + 7`, [clinic.id, today]);
  for (const p of soon.rows) await notify(db, clinic.id, keepers, { kind: 'hr.probation', title: `${p.name}’s probation ends on ${dayName(p.day)}`, body: 'Confirm them, or extend it.', path: `hr/people/${p.id}`, once: `hr-probation:${p.id}:${p.day}` });
  const talks = await query(
    `SELECT i.id, i.interviewer_id, c.name, to_char(i.starts_at AT TIME ZONE $3, 'HH24:MI') AS time FROM hr_interviews i JOIN hr_candidates c ON c.id = i.candidate_id
      WHERE i.clinic_id = $1 AND i.status = 'planned' AND (i.starts_at AT TIME ZONE $3)::date = $2::date`, [clinic.id, today, clinic.timezone || 'UTC']);
  for (const i of talks.rows) await notify(db, clinic.id, [i.interviewer_id], { kind: 'interview', title: `Interview today at ${i.time}: ${i.name}`, path: 'my-hr?tab=interviews', once: `hr-interview:${i.id}:${today}` });
}
