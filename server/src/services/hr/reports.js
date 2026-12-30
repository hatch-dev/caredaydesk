// HR reports: employees, attendance, leave and payroll for a period, one row per person or added up by department.
// Each needs the permission of what it shows. Taking one out of the app is written in the audit log.
import { query } from '../../db.js';
import { validationError } from '../../lib/http.js';
import { can, deny, isDay, r2 } from '../../lib/records.js';
import { addDays } from '../../lib/zonedTime.js';
import { attendanceOn, attendanceReport } from '../attendance.js';
import { leaveSettings } from '../leave.js';
import { clinicToday } from '../staff.js';
import { departmentsOf, employees, hrFor, jobOf, log, personJson } from './kit.js';

const KINDS = [
  { key: 'employees', label: 'Employees', needs: 'hr.people' }, { key: 'attendance', label: 'Attendance', needs: 'attendance.staff' }, { key: 'leave', label: 'Leave', needs: 'hr.leave' },
  { key: 'payroll', label: 'Payroll', needs: 'hr.payroll' },
];
// kind of a column: text, day, number, minutes, money. Numbers are added up.
const col = (key, label, type = 'text') => ({ key, label, type });
const ADDS = ['number', 'minutes', 'money'];
const overlap = (a, b, from, to) => (a > from ? a : from) <= (b < to ? b : to);

export async function hrReport(ctx, q = {}) {
  hrFor(ctx);
  const { clinic, user } = ctx;
  const kinds = KINDS.filter((k) => can(user, k.needs) && (k.key !== 'attendance' || attendanceOn(clinic)));
  if (!kinds.length) throw deny('HR reports');
  const kind = kinds.find((k) => k.key === q.kind)?.key ?? kinds[0].key;
  const today = clinicToday(clinic);
  const to = isDay(q.to) ? q.to : today;
  // Payroll comes a month later, so this month alone would be empty.
  let from = isDay(q.from) && q.from <= to ? q.from : kind === 'payroll' ? `${to.slice(0, 4)}-01-01` : `${to.slice(0, 7)}-01`;
  if (from < addDays(to, -1100)) from = addDays(to, -1100);
  const people = await employees(clinic, { left: true });
  const by = new Map(people.map((p) => [p.id, p]));
  const base = (p) => ({ id: p.id, name: p.name, job: jobOf(p), department: p.department ?? 'No department', departmentId: p.department_id });
  let cols;
  let rows;
  if (kind === 'employees') {
    cols = [col('no', 'Number'), col('type', 'Employment'), col('status', 'Status'), col('joined', 'Joined', 'day'), col('left', 'Left', 'day')];
    rows = people.map((p) => ({ ...base(p), no: p.employee_no, type: personJson(p).typeLabel, status: personJson(p).statusLabel, joined: p.joined_on, left: p.status === 'disabled' ? p.last_day ?? p.deactivated_at?.toISOString().slice(0, 10) ?? null : p.last_day, gone: p.status === 'disabled', here: p.status === 'disabled' ? 0 : 1 }));
  } else if (kind === 'attendance') {
    const r = await attendanceReport(clinic, user, { from, to });
    cols = [col('workingDays', 'Working days', 'number'), col('present', 'Present', 'number'), col('half_day', 'Half days', 'number'), col('late', 'Late', 'number'), col('left_early', 'Left early', 'number'), col('absent', 'Absent', 'number'), col('leave', 'Leave', 'number'), col('workedMinutes', 'Worked', 'minutes'), col('overtimeMinutes', 'Overtime', 'minutes')];
    rows = r.rows.filter((x) => by.has(x.id)).map((x) => ({ ...x, ...base(by.get(x.id)) }));
  } else if (kind === 'leave') {
    const types = leaveSettings(clinic).types;
    cols = [...types.map((t) => col(`t_${t.key}`, t.name, 'number')), col('other', 'Other', 'number'), col('days', 'Total days', 'number'), col('waiting', 'Waiting', 'number')];
    const { rows: list } = await query(`SELECT clinic_user_id AS id, leave_type, status, coalesce(days, end_date - start_date + 1)::int AS days, to_char(start_date, 'YYYY-MM-DD') AS a, to_char(end_date, 'YYYY-MM-DD') AS b FROM clinic_staff_leave
      WHERE clinic_id = $1 AND kind = 'leave' AND status IN ('approved', 'pending') AND start_date BETWEEN $2::date AND $3::date`, [clinic.id, from, to]);
    const known = new Set(types.map((t) => t.key));
    rows = people.map((p) => {
      const mine = list.filter((l) => l.id === p.id && overlap(l.a, l.b, from, to));
      const sum = (f) => mine.filter(f).reduce((n, l) => n + l.days, 0);
      const ok = (l) => l.status === 'approved';
      return { ...base(p), ...Object.fromEntries(types.map((t) => [`t_${t.key}`, sum((l) => ok(l) && l.leave_type === t.key)])), other: sum((l) => ok(l) && !known.has(l.leave_type)), days: sum(ok), waiting: sum((l) => l.status === 'pending'), gone: p.status === 'disabled' };
    }).filter((r) => !r.gone || r.days);
  } else {
    cols = [col('months', 'Payslips', 'number'), col('gross', 'Gross', 'money'), col('less', 'Deductions', 'money'), col('net', 'Net pay', 'money')];
    // Every month that begins in the period, once its payroll is approved.
    const { rows: list } = await query(`SELECT p.clinic_user_id AS id, count(*)::int AS months, sum(p.gross) AS gross, sum(p.deductions) AS less, sum(p.net) AS net FROM hr_payslips p JOIN hr_pay_runs r ON r.id = p.run_id
      WHERE p.clinic_id = $1 AND r.status IN ('approved', 'paid') AND r.month BETWEEN date_trunc('month', $2::date) AND $3::date GROUP BY 1`, [clinic.id, from, to]);
    rows = list.map((x) => ({ ...base(by.get(x.id)), months: x.months, gross: r2(x.gross), less: r2(x.less), net: r2(x.net) })).sort((a, b) => a.name.localeCompare(b.name));
  }
  if (q.department) rows = rows.filter((r) => (q.department === 'none' ? !r.departmentId : r.departmentId === q.department));
  const sums = cols.filter((c) => ADDS.includes(c.type));
  const total = (list) => Object.fromEntries(sums.map((c) => [c.key, r2(list.reduce((n, r) => n + (r[c.key] ?? 0), 0))]));
  const groups = [...new Set(rows.map((r) => r.department))].sort((a, b) => (a === 'No department') - (b === 'No department') || a.localeCompare(b)).map((name) => {
    const list = rows.filter((r) => r.department === name);
    return { name, people: kind === 'employees' ? list.filter((r) => !r.gone).length : list.length, ...total(list) };
  });
  return { kind, kinds: kinds.map(({ key, label }) => ({ key, label })), from, to, today, period: kind !== 'employees', cols, sums, rows, groups, totals: { people: groups.reduce((n, g) => n + g.people, 0), ...total(rows) }, departments: await departmentsOf(clinic) };
}

export async function exportReport(ctx, q = {}) {
  if (!['csv', 'pdf'].includes(q.as)) throw validationError({ as: 'Choose CSV or PDF' });
  const r = await hrReport(ctx, q);
  await log({ query }, ctx, 'exported', null, { what: `${r.kinds.find((k) => k.key === r.kind).label}, ${q.as.toUpperCase()}`, from: r.from, to: r.to });
  return r;
}
