// Payroll: each person's salary (from a month on, with the earlier ones kept), and one pay run a month with a payslip each.
//
// A payslip is worked out from the salary, the hours planned and what attendance and leave say:
//   a day's pay     basic pay and allowances ÷ the days they were to work that month
//   unpaid days     unpaid leave, absences (where attendance is kept) and days before they joined or after they left
//   overtime        the minutes attendance counts × the hourly pay (basic ÷ planned hours) × their overtime rate
//   percentages     of the basic pay; for deductions, of the basic pay left after unpaid days
// Taxes aren't worked out: each clinic adds its own deductions. A run is a draft, is approved by someone other than who
// prepared it (except the owner), is then fixed and shown to the staff, and is marked paid.
import { query, tx } from '../../db.js';
import { validationError } from '../../lib/http.js';
import { can, deny, isDay, isUuid, missing, moduleOn, nextNo, numberOf, r2, staffWho, textOf } from '../../lib/records.js';
import { addDays, localParts } from '../../lib/zonedTime.js';
import { PEOPLE, attendanceOn, closeDays, daysBetween, loadCalendar, plannedOn, spanOf } from '../attendance.js';
import { leaveSettings } from '../leave.js';
import { notify } from '../notifications.js';
import { clinicToday } from '../staff.js';
import { employee, employees, hrFor, jobOf, log, throwIf, wrong } from './kit.js';
import { bankOf } from './people.js';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const isMonth = (m) => MONTH.test(String(m ?? '')) && m >= '2000-01';
export const lastDayOf = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
export const monthName = (month) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const RUN = { draft: 'Draft', submitted: 'Waiting for approval', approved: 'Approved', paid: 'Paid' };
const needPayroll = (ctx) => hrFor(ctx, 'hr.payroll', 'payroll');

// ---------------------------------------------------------------- salaries
const SALARY = `SELECT s.*, to_char(s.effective_from, 'YYYY-MM') AS month FROM hr_salaries s`;
const salaryJson = (s) => {
  const basic = Number(s.basic);
  const of = (p) => (p.unit === 'percent' ? r2((basic * p.value) / 100) : p.value);
  const sum = (kind) => s.parts.filter((p) => p.kind === kind).reduce((n, p) => n + of(p), 0);
  const allowances = r2(sum('allowance'));
  const deductions = r2(sum('deduction'));
  return { id: s.id, month: s.month, basic, parts: s.parts, overtimeTimes: Number(s.overtime_times), gross: r2(basic + allowances), deductions, net: r2(basic + allowances - deductions) };
};
/** Nobody but the owner changes their own salary, or the owner's. */
const mayPay = (user, p) => user.role === 'owner' || (p.id !== user.id && p.role !== 'owner');

/** GET /hr/payroll: the runs, and everyone with the salary they have now. */
export async function payrollPage(ctx) {
  needPayroll(ctx);
  const { clinic, user } = ctx;
  const month = clinicToday(clinic).slice(0, 7);
  const [people, salaries, runs] = [await employees(clinic), await query(`${SALARY} WHERE s.clinic_id = $1 ORDER BY s.effective_from DESC`, [clinic.id]), await query(
    `SELECT r.*, to_char(r.month, 'YYYY-MM') AS ym, to_char(r.paid_on, 'YYYY-MM-DD') AS paid, count(p.id)::int AS people, coalesce(sum(p.gross), 0) AS gross, coalesce(sum(p.deductions), 0) AS less, coalesce(sum(p.net), 0) AS net
       FROM hr_pay_runs r LEFT JOIN hr_payslips p ON p.run_id = r.id WHERE r.clinic_id = $1 GROUP BY r.id ORDER BY r.month DESC LIMIT 60`, [clinic.id])];
  return {
    month,
    runs: runs.rows.map((r) => ({ id: r.id, month: r.ym, name: monthName(r.ym), status: r.status, statusLabel: RUN[r.status], people: r.people, gross: Number(r.gross), less: Number(r.less), net: Number(r.net), paidOn: r.paid })),
    people: people.map((p) => {
      const mine = salaries.rows.filter((s) => s.clinic_user_id === p.id);
      const now = mine.find((s) => s.month <= month) ?? null;
      const next = mine.filter((s) => s.month > month).at(-1) ?? null;
      return { id: p.id, name: p.name, job: jobOf(p), salary: now && salaryJson(now), next: next && salaryJson(next), canEdit: mayPay(user, p) };
    }),
  };
}

export async function salaryHistory(ctx, id) {
  const own = id === ctx.user.id;
  if (own) hrFor(ctx); else needPayroll(ctx);
  const p = await employee(ctx.clinic, id);
  const { rows } = await query(`${SALARY} WHERE s.clinic_user_id = $1 ORDER BY s.effective_from DESC`, [p.id]);
  return { person: { id: p.id, name: p.name, job: jobOf(p) }, salaries: rows.map(salaryJson), canEdit: can(ctx.user, 'hr.payroll') && mayPay(ctx.user, p), month: clinicToday(ctx.clinic).slice(0, 7) };
}

/** Sets someone's salary from a month on. The same month again corrects it, unless that month is already approved. */
export async function saveSalary(ctx, id, body) {
  needPayroll(ctx);
  const { clinic, user } = ctx;
  const p = await employee(clinic, id);
  if (!mayPay(user, p)) throw deny(p.id === user.id ? 'changing your own salary' : 'the owner’s salary');
  const e = {};
  const basic = numberOf(body?.basic, 'basic', e, { msg: 'Enter the monthly basic pay', empty: undefined });
  const times = numberOf(body?.overtimeTimes, 'overtimeTimes', e, { max: 5, empty: 0, msg: 'Enter 0 to 5' });
  if (!isMonth(body?.month)) e.month = 'Choose a month';
  const parts = (Array.isArray(body?.parts) ? body.parts : []).slice(0, 20).map((x, i) => {
    const percent = x?.unit === 'percent';
    return {
      name: textOf(x?.name, 60, `parts.${i}`, e, 'Enter a name'), kind: x?.kind === 'deduction' ? 'deduction' : 'allowance', unit: percent ? 'percent' : 'amount',
      value: numberOf(x?.value, `parts.${i}`, e, { max: percent ? 100 : 10_000_000, msg: percent ? 'Enter 0 to 100' : 'Enter an amount', empty: undefined }),
    };
  });
  throwIf(e);
  await tx(async (t) => {
    await t.query('SELECT 1 FROM clinics WHERE id = $1 FOR NO KEY UPDATE', [clinic.id]);
    const fixed = (await t.query(`SELECT to_char(max(month), 'YYYY-MM') AS m FROM hr_pay_runs WHERE clinic_id = $1 AND status <> 'draft'`, [clinic.id])).rows[0].m;
    if (fixed && body.month <= fixed) throw validationError({ month: `${monthName(fixed)} is already submitted or paid. Choose a later month.` });
    await t.query(
      `INSERT INTO hr_salaries (clinic_id, clinic_user_id, effective_from, basic, parts, overtime_times, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (clinic_user_id, effective_from) DO UPDATE SET basic = EXCLUDED.basic, parts = EXCLUDED.parts, overtime_times = EXCLUDED.overtime_times, created_by = EXCLUDED.created_by, created_at = now()`,
      [clinic.id, p.id, `${body.month}-01`, basic, JSON.stringify(parts), times, user.id]);
    // Amounts stay out of the audit log: not everyone who reads it may see pay.
    await log(t, ctx, 'salary_set', p, { from: monthName(body.month) });
  });
  return { ok: true };
}

// ---------------------------------------------------------------- working a month out
/** What each payslip of the month comes to. `keep`: per person, the lines and overtime set by hand. */
async function workOut(clinic, month, keep, db) {
  const [first, last] = [`${month}-01`, lastDayOf(month)];
  const today = clinicToday(clinic);
  const tz = clinic.timezone || 'UTC';
  const people = await employees(clinic, { left: true }, db);
  const workers = new Map((await db.query(`${PEOPLE} WHERE u.clinic_id = $1`, [clinic.id])).rows.map((w) => [w.id, w]));
  const salaries = (await db.query(`${SALARY} WHERE s.clinic_id = $1 AND s.effective_from <= $2::date ORDER BY s.effective_from DESC`, [clinic.id, first])).rows;
  const cal = await loadCalendar(clinic, first, last, db);
  const until = last < today ? last : addDays(today, -1);
  const came = new Map();
  if (attendanceOn(clinic) && first <= until) for (const d of await daysBetween(clinic, first, until)) came.set(d.person.id, (came.get(d.person.id) ?? new Map()).set(d.date, d));
  const paid = new Map(leaveSettings(clinic).types.map((t) => [t.key, t.paid]));
  const out = [];
  const without = [];
  for (const p of people) {
    const gone = p.last_day ?? (p.status === 'disabled' && p.deactivated_at ? localParts(p.deactivated_at, tz).date : null);
    if ((p.status === 'disabled' && gone && gone < first) || (p.joined_on && p.joined_on > last) || (p.status === 'invited' && !p.joined_on)) continue;
    const s = salaries.find((x) => x.clinic_user_id === p.id);
    if (!s) { if (p.role !== 'owner') without.push({ id: p.id, name: p.name }); continue; }
    const days = { planned: 0, worked: 0, paidLeave: 0, unpaidLeave: 0, absent: 0, notHere: 0 };
    let minutes = 0;
    let extra = 0;
    for (let d = first; d <= last; d = addDays(d, 1)) {
      const seen = came.get(p.id)?.get(d);
      extra += seen?.overtime ?? 0;
      const plan = plannedOn(cal, workers.get(p.id), d);
      if (plan.kind !== 'work') continue;
      days.planned += 1;
      minutes += plan.expected.reduce((n, x) => n + spanOf(x), 0);
      if ((p.joined_on && d < p.joined_on) || (gone && d > gone)) days.notHere += 1;
      else if (plan.leave) days[paid.get(plan.leave.leave_type) === false ? 'unpaidLeave' : 'paidLeave'] += 1;
      else if (seen?.status === 'leave') days.paidLeave += 1;
      else if (seen?.status === 'absent') days.absent += 1;
      else days.worked += 1;
    }
    const mine = keep.get(p.id) ?? { extras: [], overtime_set: null };
    out.push({ person: p, extras: mine.extras, overtimeSet: mine.overtime_set, ...slip(p, s, days, minutes, extra, mine) });
  }
  return { slips: out, without };
}

const round = (list) => list.map((l) => ({ ...l, amount: r2(l.amount) })).filter((l) => l.amount !== 0);
function slip(p, s, days, minutes, extra, { extras, overtime_set: set }) {
  const basic = Number(s.basic);
  const of = (x, base) => (x.unit === 'percent' ? (base * x.value) / 100 : x.value);
  const allowances = s.parts.filter((x) => x.kind === 'allowance').map((x) => ({ name: x.name, amount: of(x, basic) }));
  const full = basic + allowances.reduce((n, x) => n + x.amount, 0);
  const off = days.unpaidLeave + days.absent + days.notHere;
  const share = days.planned ? off / days.planned : 0;
  const overtime = set ?? extra;
  const times = Number(s.overtime_times);
  const earnings = round([
    { name: 'Basic pay', amount: basic }, ...allowances,
    { name: `Overtime, ${hours(overtime)}`, amount: minutes && times ? (basic / minutes) * overtime * times : 0 },
    ...extras.filter((x) => x.amount > 0),
  ]);
  const deductions = round([
    { name: `Unpaid days: ${off} of ${days.planned}`, amount: full * share },
    ...s.parts.filter((x) => x.kind === 'deduction').map((x) => ({ name: x.name, amount: of(x, basic * (1 - share)) })),
    ...extras.filter((x) => x.amount < 0).map((x) => ({ name: x.name, amount: -x.amount })),
  ]);
  const sum = (l) => r2(l.reduce((n, x) => n + x.amount, 0));
  const [gross, less] = [sum(earnings), sum(deductions)];
  const bank = bankOf(p);
  return {
    gross, deductions: less, net: r2(gross - less),
    figures: {
      earnings, deductions, days, overtimeMinutes: overtime, overtimeFound: extra, overtimeTimes: times, name: p.name, employeeNo: p.employee_no, job: jobOf(p), department: p.department, joinedOn: p.joined_on,
      // Only enough of the account to recognise it.
      bank: bank.accountNo ? [bank.bankName, `account ending ${bank.accountNo.replace(/\s/g, '').slice(-4)}`].filter(Boolean).join(', ') : '',
    },
  };
}
const hours = (m) => `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;

async function fill(t, clinic, run) {
  const had = new Map((await t.query('SELECT clinic_user_id, extras, overtime_set FROM hr_payslips WHERE run_id = $1', [run.id])).rows.map((r) => [r.clinic_user_id, r]));
  const { slips } = await workOut(clinic, run.ym, had, t);
  await t.query('DELETE FROM hr_payslips WHERE run_id = $1 AND clinic_user_id <> ALL($2)', [run.id, slips.map((s) => s.person.id)]);
  for (const s of slips) {
    await t.query(
      `INSERT INTO hr_payslips (run_id, clinic_id, clinic_user_id, figures, extras, overtime_set, gross, deductions, net) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (run_id, clinic_user_id) DO UPDATE SET figures = EXCLUDED.figures, gross = EXCLUDED.gross, deductions = EXCLUDED.deductions, net = EXCLUDED.net`,
      [run.id, clinic.id, s.person.id, JSON.stringify(s.figures), JSON.stringify(s.extras), s.overtimeSet, s.gross, s.deductions, s.net]);
  }
  return slips.length;
}

// ---------------------------------------------------------------- a month's run
const RUNS = `SELECT r.*, to_char(r.month, 'YYYY-MM') AS ym, to_char(r.paid_on, 'YYYY-MM-DD') AS paid, coalesce(a.display_name, a.name) AS preparer, coalesce(b.display_name, b.name) AS approver, x.number AS expense
  FROM hr_pay_runs r LEFT JOIN clinic_users a ON a.id = r.prepared_by LEFT JOIN clinic_users b ON b.id = r.approved_by LEFT JOIN expenses x ON x.id = r.expense_id`;
async function loadRun(db, clinic, id, lock = false) {
  const r = isUuid(id) ? (await db.query(`${RUNS} WHERE r.id = $1 AND r.clinic_id = $2 ${lock ? 'FOR UPDATE OF r' : ''}`, [id, clinic.id])).rows[0] : null;
  if (!r) throw missing('payroll');
  return r;
}

export async function startRun(ctx, body) {
  needPayroll(ctx);
  const { clinic, user } = ctx;
  const month = body?.month;
  if (!isMonth(month)) throw validationError({ month: 'Choose a month' });
  if (month > clinicToday(clinic).slice(0, 7)) throw validationError({ month: 'That month hasn’t started yet' });
  if (attendanceOn(clinic)) await closeDays(clinic);
  await employees(clinic);
  return tx(async (t) => {
    const { rows: [made] } = await t.query('INSERT INTO hr_pay_runs (clinic_id, month, prepared_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id', [clinic.id, `${month}-01`, user.id]);
    if (!made) throw validationError({ month: `${monthName(month)} is already there` });
    if (!(await fill(t, clinic, { id: made.id, ym: month }))) throw validationError({ month: `Nobody has a salary for ${monthName(month)} yet. Set salaries first.` });
    await log(t, ctx, 'payroll_started', null, { month: monthName(month) });
    return { id: made.id };
  });
}

export async function runDetail(ctx, id) {
  needPayroll(ctx);
  const { clinic, user } = ctx;
  const r = await loadRun({ query }, clinic, id);
  const { rows } = await query(`SELECT p.*, coalesce(u.display_name, u.name) AS name, u.role FROM hr_payslips p JOIN clinic_users u ON u.id = p.clinic_user_id WHERE p.run_id = $1 ORDER BY lower(coalesce(u.display_name, u.name))`, [r.id]);
  const total = (k) => r2(rows.reduce((n, p) => n + Number(p[k]), 0));
  // Who can't be paid by bank yet: asked for before the money goes out.
  const banks = r.status === 'paid' ? new Map() : new Map((await employees(clinic, { left: true })).map((p) => [p.id, !!bankOf(p).accountNo]));
  const ownerOr = user.role === 'owner' || r.prepared_by !== user.id;
  return {
    id: r.id, month: r.ym, name: monthName(r.ym), status: r.status, statusLabel: RUN[r.status], preparedBy: r.preparer, approvedBy: r.approver, approvedAt: r.approved_at, paidOn: r.paid, note: r.note, expense: r.expense,
    over: lastDayOf(r.ym) < clinicToday(clinic), today: clinicToday(clinic), attendance: attendanceOn(clinic), expenses: moduleOn(clinic, 'expenses'),
    slips: rows.map((p) => ({ ...slipJson(p), name: p.name, canEdit: r.status === 'draft' && mayPay(user, { id: p.clinic_user_id, role: p.role }) })),
    totals: { gross: total('gross'), deductions: total('deductions'), net: total('net') }, noBank: rows.filter((p) => banks.get(p.clinic_user_id) === false).map((p) => ({ id: p.clinic_user_id, name: p.name })),
    without: r.status === 'draft' ? (await workOut(clinic, r.ym, new Map(), { query })).without : [],
    can: { change: r.status === 'draft', submit: r.status === 'draft' && user.role !== 'owner', approve: (r.status === 'submitted' && ownerOr) || (r.status === 'draft' && user.role === 'owner'), sendBack: r.status === 'submitted', pay: r.status === 'approved', bankList: ['approved', 'paid'].includes(r.status) },
  };
}
const slipJson = (p) => ({ id: p.id, personId: p.clinic_user_id, ...p.figures, extras: p.extras, overtimeSet: p.overtime_set, gross: Number(p.gross), less: Number(p.deductions), net: Number(p.net) });

/** The list to pay from: each person's bank account and net pay, once the month is approved. Taking it is in the audit log. */
export async function bankList(ctx, id) {
  needPayroll(ctx);
  const { clinic } = ctx;
  const r = await loadRun({ query }, clinic, id);
  if (!['approved', 'paid'].includes(r.status)) throw wrong('Approve the payroll first.');
  const people = new Map((await employees(clinic, { left: true })).map((p) => [p.id, p]));
  const { rows } = await query('SELECT clinic_user_id AS id, net FROM hr_payslips WHERE run_id = $1', [r.id]);
  await log({ query }, ctx, 'bank_list', null, { month: monthName(r.ym) });
  return {
    month: r.ym,
    rows: rows.map((x) => { const p = people.get(x.id); const b = bankOf(p); return { name: p.name, employeeNo: p.employee_no, bank: b.bankName ?? '', account: b.accountNo ?? '', accountName: b.accountName || p.name, code: b.bankCode ?? '', net: Number(x.net) }; }).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Works the draft out again: someone's salary, leave or attendance changed since. */
export async function refreshRun(ctx, id) {
  needPayroll(ctx);
  if (attendanceOn(ctx.clinic)) await closeDays(ctx.clinic);
  await employees(ctx.clinic);
  await tx(async (t) => {
    const r = await loadRun(t, ctx.clinic, id, true);
    if (r.status !== 'draft') throw wrong('Only a draft can be worked out again.');
    await fill(t, ctx.clinic, r);
  });
  return runDetail(ctx, id);
}

/** One-off lines and overtime set by hand on a draft's payslip. */
export async function saveSlip(ctx, id, body) {
  needPayroll(ctx);
  const { clinic, user } = ctx;
  const e = {};
  const extras = (Array.isArray(body?.extras) ? body.extras : []).slice(0, 10).map((x, i) => ({ name: textOf(x?.name, 60, `extras.${i}`, e, 'Say what it is for'), amount: numberOf(x?.amount, `extras.${i}`, e, { min: -10_000_000, msg: 'Enter an amount', empty: undefined }) }));
  const set = body?.overtimeMinutes === '' || body?.overtimeMinutes == null ? null : Number(body.overtimeMinutes);
  if (set != null && (!Number.isInteger(set) || set < 0 || set > 24_000)) e.overtimeMinutes = 'Enter 0 to 400 hours';
  throwIf(e);
  return tx(async (t) => {
    const p = isUuid(id) ? (await t.query('SELECT p.*, u.role, coalesce(u.display_name, u.name) AS name FROM hr_payslips p JOIN clinic_users u ON u.id = p.clinic_user_id WHERE p.id = $1 AND p.clinic_id = $2', [id, clinic.id])).rows[0] : null;
    if (!p) throw missing('payslip');
    const r = await loadRun(t, clinic, p.run_id, true);
    if (r.status !== 'draft') throw wrong('This payroll was already submitted.');
    if (!mayPay(user, { id: p.clinic_user_id, role: p.role })) throw deny('changing your own payslip');
    await t.query('UPDATE hr_payslips SET extras = $2, overtime_set = $3 WHERE id = $1', [p.id, JSON.stringify(extras), set]);
    await fill(t, clinic, r);
    await log(t, ctx, 'payslip_changed', { id: p.clinic_user_id, name: p.name }, { month: monthName(r.ym) });
    return { ok: true };
  });
}

async function refuseNegative(t, run) {
  const { rows } = await t.query('SELECT coalesce(u.display_name, u.name) AS name FROM hr_payslips p JOIN clinic_users u ON u.id = p.clinic_user_id WHERE p.run_id = $1 AND p.net < 0', [run.id]);
  if (rows.length) throw wrong(`The deductions are more than the pay for ${rows.map((x) => x.name).join(', ')}. Change those payslips first.`);
}

export async function submitRun(ctx, id) {
  needPayroll(ctx);
  const { clinic, user } = ctx;
  return tx(async (t) => {
    const r = await loadRun(t, clinic, id, true);
    if (r.status !== 'draft') throw wrong('This payroll was already submitted.');
    await refuseNegative(t, r);
    await t.query(`UPDATE hr_pay_runs SET status = 'submitted', prepared_by = $2, note = '' WHERE id = $1`, [r.id, user.id]);
    await log(t, ctx, 'payroll_submitted', null, { month: monthName(r.ym) });
    await notify(t, clinic.id, await staffWho(clinic.id, (s) => s['hr.payroll'] === true, t), { kind: 'payroll.to_approve', title: `${monthName(r.ym)} payroll to approve`, body: `Prepared by ${user.name}`, path: `hr/payroll/${r.id}` }, user.id);
    return { ok: true };
  });
}
/** Approved, it is fixed, and everyone sees their own payslip. */
export async function approveRun(ctx, id) {
  needPayroll(ctx);
  const { clinic, user } = ctx;
  return tx(async (t) => {
    const r = await loadRun(t, clinic, id, true);
    const owner = user.role === 'owner';
    if (!(r.status === 'submitted' || (r.status === 'draft' && owner))) throw wrong(r.status === 'draft' ? 'Submit it for approval first.' : 'This payroll was already approved.');
    if (!owner && r.prepared_by === user.id) throw deny('approving payroll you prepared yourself');
    await refuseNegative(t, r);
    await t.query(`UPDATE hr_pay_runs SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [r.id, user.id]);
    await log(t, ctx, 'payroll_approved', null, { month: monthName(r.ym) });
    const ids = (await t.query('SELECT clinic_user_id FROM hr_payslips WHERE run_id = $1', [r.id])).rows.map((x) => x.clinic_user_id);
    await notify(t, clinic.id, ids, { kind: 'payslip', title: `Your payslip for ${monthName(r.ym)} is ready`, path: 'my-hr?tab=pay' }, user.id);
    return { ok: true };
  });
}
export async function sendBackRun(ctx, id, body) {
  needPayroll(ctx);
  const { clinic, user } = ctx;
  const e = {};
  const note = textOf(body?.note, 300, 'note', e, 'Say what to change');
  throwIf(e);
  return tx(async (t) => {
    const r = await loadRun(t, clinic, id, true);
    if (r.status !== 'submitted') throw wrong('Only a payroll waiting for approval can be sent back.');
    await t.query(`UPDATE hr_pay_runs SET status = 'draft', note = $2 WHERE id = $1`, [r.id, note]);
    await log(t, ctx, 'payroll_sent_back', null, { month: monthName(r.ym), note });
    await notify(t, clinic.id, [r.prepared_by], { kind: 'payroll.sent_back', title: `${monthName(r.ym)} payroll was sent back`, body: note, path: `hr/payroll/${r.id}` }, user.id);
    return { ok: true };
  });
}
/** Marks it paid and, if asked, records the total under Expenses, Salaries. */
export async function payRun(ctx, id, body) {
  needPayroll(ctx);
  const { clinic, user } = ctx;
  const on = body?.paidOn;
  if (!isDay(on) || on > clinicToday(clinic)) throw validationError({ paidOn: 'Enter the day it was paid' });
  return tx(async (t) => {
    const r = await loadRun(t, clinic, id, true);
    if (r.status !== 'approved') throw wrong(r.status === 'paid' ? 'This payroll is already marked as paid.' : 'Approve it first.');
    const net = Number((await t.query('SELECT coalesce(sum(net), 0) AS n FROM hr_payslips WHERE run_id = $1', [r.id])).rows[0].n);
    let expense = null;
    if (body?.expense === true && moduleOn(clinic, 'expenses') && net > 0) {
      expense = (await t.query(
        `INSERT INTO expenses (clinic_id, number, category, vendor, description, amount, spent_on, submitted_by, status, decided_by, decided_at) VALUES ($1, $2, 'Salaries', 'Staff', $3, $4, $5, $6, 'approved', $7, now()) RETURNING id`,
        [clinic.id, await nextNo(t, clinic, 'expense', 'EXP'), `Salaries, ${monthName(r.ym)}`, net, on, r.prepared_by ?? user.id, r.approved_by ?? user.id])).rows[0].id;
    }
    await t.query(`UPDATE hr_pay_runs SET status = 'paid', paid_on = $2, expense_id = $3 WHERE id = $1`, [r.id, on, expense]);
    await log(t, ctx, 'payroll_paid', null, { month: monthName(r.ym), day: on });
    return { ok: true };
  });
}
export async function deleteRun(ctx, id) {
  needPayroll(ctx);
  return tx(async (t) => {
    const r = await loadRun(t, ctx.clinic, id, true);
    if (r.status !== 'draft') throw wrong('Only a draft can be deleted.');
    await t.query('DELETE FROM hr_pay_runs WHERE id = $1', [r.id]);
    await log(t, ctx, 'payroll_deleted', null, { month: monthName(r.ym) });
    return { ok: true };
  });
}

// ---------------------------------------------------------------- payslips
const SLIPS = `SELECT p.*, r.status, to_char(r.month, 'YYYY-MM') AS ym, to_char(r.paid_on, 'YYYY-MM-DD') AS paid FROM hr_payslips p JOIN hr_pay_runs r ON r.id = p.run_id`;
/** The person's own, once approved; or someone else's (`id`), for payroll. */
export async function mySlips(ctx, id = ctx.user.id) {
  if (id === ctx.user.id) hrFor(ctx); else { needPayroll(ctx); await employee(ctx.clinic, id); }
  const { rows } = await query(`${SLIPS} WHERE p.clinic_user_id = $1 AND r.status IN ('approved', 'paid') ORDER BY r.month DESC LIMIT 120`, [id]);
  return { slips: rows.map((p) => ({ id: p.id, month: p.ym, name: monthName(p.ym), gross: Number(p.gross), less: Number(p.deductions), net: Number(p.net), paidOn: p.paid })) };
}
export async function openSlip(ctx, id) {
  hrFor(ctx);
  const p = isUuid(id) ? (await query(`${SLIPS} WHERE p.id = $1 AND p.clinic_id = $2`, [id, ctx.clinic.id])).rows[0] : null;
  const own = p?.clinic_user_id === ctx.user.id;
  if (!p || !(can(ctx.user, 'hr.payroll') || (own && ['approved', 'paid'].includes(p.status)))) throw missing('payslip');
  const c = ctx.clinic;
  return { ...slipJson(p), month: p.ym, monthName: monthName(p.ym), status: p.status, statusLabel: RUN[p.status], paidOn: p.paid, runId: can(ctx.user, 'hr.payroll') ? p.run_id : null, clinic: { name: c.display_name, address: [c.address_line, c.city, c.postal_code].filter(Boolean).join(', ') } };
}
/** The newest month, for the overview. */
export async function lastRun(clinic) {
  const { rows: [r] } = await query(`SELECT r.id, to_char(r.month, 'YYYY-MM') AS ym, r.status, coalesce(sum(p.net), 0) AS net FROM hr_pay_runs r LEFT JOIN hr_payslips p ON p.run_id = r.id WHERE r.clinic_id = $1 GROUP BY r.id ORDER BY r.month DESC LIMIT 1`, [clinic.id]);
  return r ? { id: r.id, name: monthName(r.ym), status: r.status, statusLabel: RUN[r.status], net: Number(r.net) } : null;
}
export const payrollWaiting = async (clinic, user) => (can(user, 'hr.payroll')
  ? (await query(`SELECT id, to_char(month, 'YYYY-MM') AS ym FROM hr_pay_runs WHERE clinic_id = $1 AND status = 'submitted' AND ($2 OR prepared_by IS DISTINCT FROM $3) ORDER BY month`, [clinic.id, user.role === 'owner', user.id])).rows.map((r) => ({ id: r.id, name: monthName(r.ym) })) : []);
