// HR portal, pay: salaries, a month worked out to the cent, approval by another person, payslips, the expense and reports.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q } from '../support/db.js';
import { day, hrClinic } from '../support/hr.js';

freshApiServerPerFile();
test.describe.configure({ mode: 'serial' });
let c;
test.beforeAll(async () => { test.setTimeout(180_000); c = await hrClinic('pay'); });
test.afterAll(() => c?.done());

// Last month: over, and every day a working day (the clinic opens all week).
const now = day();
const month = new Date(Date.UTC(Number(now.slice(0, 4)), Number(now.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
const thisMonth = now.slice(0, 7);
const length = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const salary = (over = {}) => ({ month, basic: 31000, overtimeTimes: 1.5, parts: [{ name: 'Housing', kind: 'allowance', unit: 'percent', value: 20 }, { name: 'Travel', kind: 'allowance', unit: 'amount', value: 1000 }, { name: 'Provident fund', kind: 'deduction', unit: 'percent', value: 10 }], ...over });
let run;

test('salaries: set by payroll, not their own nor the owner’s; amounts stay out of the audit log', async () => {
  expect((await c.call('hr', 'PUT', `/hr/people/${c.ids.nurse}`, {})).status).toBe(422);
  expect(await c.status('manager', 'POST', `/hr/salaries/${c.ids.nurse}`, salary())).toBe(403);
  expect(await c.status('hr', 'POST', `/hr/salaries/${c.ids.hr}`, salary())).toBe(403);
  expect(await c.status('hr', 'POST', `/hr/salaries/${c.ids.owner}`, salary())).toBe(403);
  expect((await c.call('hr', 'POST', `/hr/salaries/${c.ids.nurse}`, salary({ basic: '', month: 'x', parts: [{ name: '', unit: 'percent', value: 120 }] }))).fields).toMatchObject({ basic: 'Enter the monthly basic pay', month: 'Choose a month', 'parts.0': expect.any(String) });
  await c.ok('hr', 'POST', `/hr/salaries/${c.ids.nurse}`, salary());
  await c.ok('hr', 'POST', `/hr/salaries/${c.ids.lab}`, salary({ parts: [] }));
  expect((await c.get('hr', '/hr/payroll')).people.find((p) => p.id === c.ids.nurse).salary).toMatchObject({ basic: 31000, gross: 38200, deductions: 3100, net: 35100 });
  expect((await c.get('nurse', `/hr/salaries/${c.ids.nurse}`)).canEdit).toBe(false);
  expect(await c.status('lab', 'GET', `/hr/salaries/${c.ids.nurse}`)).toBe(403);
  expect(JSON.stringify(await q(`SELECT meta FROM audit_log WHERE action = 'hr.salary_set' AND clinic_id = $1`, [c.clinicId]))).not.toContain('31000');
});

test('a month: unpaid leave comes off, overtime is added, one-off lines count', async () => {
  // Two days of unpaid leave, one of paid.
  await q(`INSERT INTO clinic_staff_leave (clinic_id, clinic_user_id, start_date, end_date, kind, status, leave_type, days) VALUES ($1, $2, $3, $4, 'leave', 'approved', 'unpaid', 2), ($1, $2, $5, $5, 'leave', 'approved', 'annual', 1)`, [c.clinicId, c.ids.nurse, `${month}-10`, `${month}-11`, `${month}-15`]);
  expect((await c.call('hr', 'POST', '/hr/payroll', { month: '2999-01' })).fields).toEqual({ month: 'That month hasn’t started yet' });
  run = (await c.ok('hr', 'POST', '/hr/payroll', { month })).id;
  expect((await c.call('hr', 'POST', '/hr/payroll', { month })).fields.month).toMatch(/already there$/);
  const slip = async () => (await c.get('hr', `/hr/payroll/${run}`)).slips.find((s) => s.personId === c.ids.nurse);
  let s = await slip();
  expect(s.days).toEqual({ planned: length, worked: length - 3, paidLeave: 1, unpaidLeave: 2, absent: 0, notHere: 0 });
  const off = 2 / length;
  const less = r2(r2(38200 * off) + r2(3100 * (1 - off)));
  expect([s.gross, s.less, s.net]).toEqual([38200, less, r2(38200 - less)]);
  // 9 hours a day: ten hours of overtime at one and a half times.
  await c.ok('hr', 'PUT', `/hr/payslips/${s.id}`, { overtimeMinutes: 600, extras: [{ name: 'Festival bonus', amount: 2000 }, { name: 'Advance', amount: -500 }] });
  s = await slip();
  const overtime = r2((31000 / (length * 9)) * 10 * 1.5);
  expect(s.gross).toBe(r2(38200 + overtime + 2000));
  expect(s.less).toBe(r2(less + 500));
  expect(s.net).toBe(r2(s.gross - s.less));
  // Worked out again, what was set by hand stays.
  await c.ok('hr', 'POST', `/hr/payroll/${run}/refresh`);
  expect(await slip()).toMatchObject({ net: s.net, overtimeSet: 600 });
  expect((await c.get('hr', `/hr/payroll/${run}`)).without.map((p) => p.name)).toContain('QA reception');
});

test('approved by someone else, then fixed; each person opens only their own payslip', async () => {
  expect((await c.get('nurse', '/my-hr/payslips')).slips).toEqual([]);
  expect(await c.status('hr', 'POST', `/hr/payroll/${run}/approve`)).toBe(409);
  await c.ok('hr', 'POST', `/hr/payroll/${run}/submit`);
  expect(await c.status('hr', 'POST', `/hr/payroll/${run}/approve`)).toBe(403);
  expect(await c.told('owner')).toContainEqual(expect.stringMatching(/payroll to approve$/));
  await c.ok('owner', 'POST', `/hr/payroll/${run}/send-back`, { note: 'Check the bonus' });
  expect((await c.get('hr', `/hr/payroll/${run}`))).toMatchObject({ status: 'draft', note: 'Check the bonus' });
  await c.ok('hr', 'POST', `/hr/payroll/${run}/submit`);
  // The list to pay from comes after approval, for payroll only, and is in the audit log.
  await c.ok('hr', 'PUT', `/hr/people/${c.ids.nurse}/bank`, { bankName: 'City Bank', accountNo: '000123456789', bankCode: 'CITY01' });
  expect(await c.status('hr', 'POST', `/hr/payroll/${run}/bank-list`)).toBe(409);
  expect((await c.get('hr', `/hr/payroll/${run}`)).noBank.map((p) => p.id)).not.toContain(c.ids.nurse);
  await c.ok('owner', 'POST', `/hr/payroll/${run}/approve`);
  expect(await c.status('manager', 'POST', `/hr/payroll/${run}/bank-list`)).toBe(403);
  const pay = await c.ok('hr', 'POST', `/hr/payroll/${run}/bank-list`);
  expect(pay.rows.find((r) => r.name === 'QA nurse')).toMatchObject({ bank: 'City Bank', account: '000123456789', code: 'CITY01', net: expect.any(Number) });
  const [entry] = await q(`SELECT meta::text AS meta FROM audit_log WHERE action = 'hr.bank_list' AND clinic_id = $1`, [c.clinicId]);
  expect(entry.meta).not.toContain('000123456789');
  expect((await c.get('hr', `/hr/people/${c.ids.nurse}/payslips`)).slips).toHaveLength(1);
  for (const who of ['manager', 'lab']) expect(await c.status(who, 'GET', `/hr/people/${c.ids.nurse}/payslips`)).toBe(403);
  expect((await c.get('nurse', '/my-hr/home')).slip).toMatchObject({ net: expect.any(Number), paidOn: null });
  expect((await c.get('hr', '/hr')).payroll).toMatchObject({ status: 'approved' });
  expect((await c.get('manager', '/hr')).payroll).toBeNull();
  const [mine] = (await c.get('nurse', '/my-hr/payslips')).slips;
  expect(await c.told('nurse')).toContainEqual(expect.stringMatching(/^Your payslip for .* is ready$/));
  expect(await c.get('nurse', `/hr/payslips/${mine.id}`)).toMatchObject({ net: mine.net, runId: null, clinic: { name: expect.any(String) } });
  expect(await c.status('lab', 'GET', `/hr/payslips/${mine.id}`)).toBe(404);
  expect(await c.status('hr', 'PUT', `/hr/payslips/${mine.id}`, { extras: [] })).toBe(409);
  expect((await c.call('hr', 'POST', `/hr/salaries/${c.ids.nurse}`, salary({ basic: 1 }))).fields.month).toMatch(/already submitted or paid/);
  await c.ok('hr', 'POST', `/hr/salaries/${c.ids.nurse}`, salary({ month: thisMonth, basic: 35000 }));
  expect((await c.get('nurse', `/hr/salaries/${c.ids.nurse}`)).salaries.map((s) => s.basic)).toEqual([35000, 31000]);
});

test('paid: marked with the day, and kept as an expense', async () => {
  await c.ok('hr', 'POST', `/hr/payroll/${run}/paid`, { paidOn: now, expense: true });
  const r = await c.get('hr', `/hr/payroll/${run}`);
  expect(r).toMatchObject({ status: 'paid', paidOn: now, expense: expect.any(String) });
  expect(await one('SELECT category, amount::float AS amount, status FROM expenses WHERE clinic_id = $1', [c.clinicId])).toEqual({ category: 'Salaries', amount: r.totals.net, status: 'approved' });
  expect(await c.status('hr', 'DELETE', `/hr/payroll/${run}`)).toBe(409);
  const p = await c.get('hr', `/hr/reports?kind=payroll&from=${month}-01&to=${now}`);
  expect(p.totals).toMatchObject({ people: 2, net: r.totals.net });
});

test('reports: each needs its permission; department rows add up; exports are in the audit log', async () => {
  expect((await c.get('manager', '/hr/reports')).kinds.map((k) => k.key)).toEqual(['employees', 'leave']);
  expect(await c.status('nurse', 'GET', '/hr/reports')).toBe(403);
  const { id: dept } = await c.ok('hr', 'POST', '/hr/departments', { name: 'Clinical' });
  await q('UPDATE clinic_users SET department_id = $2 WHERE id = ANY($1)', [[c.ids.nurse, c.ids.lab], dept]);
  const all = await c.get('hr', '/hr/reports?kind=employees');
  expect(all.groups.map((g) => [g.name, g.people])).toEqual([['Clinical', 2], ['No department', 8]]);
  const leave = await c.get('hr', `/hr/reports?kind=leave&from=${month}-01&to=${month}-${length}&department=${dept}`);
  expect(leave.rows.find((r) => r.id === c.ids.nurse)).toMatchObject({ t_unpaid: 2, t_annual: 1, days: 3 });
  for (const as of ['csv', 'pdf']) await c.ok('hr', 'GET', `/hr/reports/export?as=${as}&kind=leave`);
  expect((await q(`SELECT 1 FROM audit_log WHERE action = 'hr.exported' AND clinic_id = $1`, [c.clinicId])).length).toBe(2);
});
