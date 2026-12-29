// Staff attendance: every role checks in and out, what each day comes to, closing days, who sees and corrects whom,
// working hours and leave for every role, turning it on and off, correction requests, the morning's alerts, the report, and
// check-ins from another connection than the clinic's.
import { execFileSync } from 'node:child_process';
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState, sha256 } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E, SERVER_DIR, SERVER_ENV } from '../support/env.js';

freshApiServerPerFile();
test.describe.configure({ mode: 'serial' });

const C = { name: 'QA Attendance Clinic', slug: 'qa-e2e-attendance', ownerEmail: 'qa-att-owner@example.test' };
const OTHER = { name: 'QA Attendance Other', slug: 'qa-e2e-attendance-b', ownerEmail: 'qa-att-other@example.test' };
const CUSTOM = 'c_0123456789';
const ROLES = { manager: 'manager', doctor: 'practitioner', reception: 'reception', nurse: 'nurse', lab: 'lab', pharmacy: 'pharmacy', finance: 'finance', custom: CUSTOM };
const EVERYONE = ['owner', ...Object.keys(ROLES)];
const ids = {};
const tokens = {};
let admin;
let c;

const TZ = 'Asia/Kolkata';
const day = (n = 0) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: TZ });
const at = (n, time) => new Date(`${day(n)}T${time}:30+05:30`);
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ from: '09:00', to: '18:00' }]]));
async function call(role, method, path, body, slug = C.slug, from = null) {
  const res = await fetch(`${E2E.apiUrl}/api/clinic/${slug}${path}`, {
    method, headers: { Cookie: `cdd_clinic=${tokens[role]}`, 'X-Requested-With': 'caredaydesk', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0', ...(from ? { 'X-Forwarded-For': from } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const ok = (r) => { expect(r.status, JSON.stringify(r.json)).toBeLessThan(300); return r.json; };
const get = async (role, path) => ok(await call(role, 'GET', path));
const press = async (role, way) => ok(await call(role, 'POST', `/attendance/check-${way}`));
const fix = (role, who, n, body) => call(role, 'PUT', `/attendance/people/${ids[who]}/days/${day(n)}`, { reason: 'Forgot to press it', ...body });
const dayOf = (role, who, n) => get(role, `/attendance/people/${ids[who]}/days/${day(n)}`);
/** Starts attendance `n` days ago with nothing closed or recorded since. */
const startedAgo = async (n) => {
  await q('DELETE FROM attendance_days WHERE clinic_id = $1', [c.clinicId]);
  await q(`UPDATE clinics SET settings = jsonb_set(settings, '{attendance}', $2::jsonb), attendance_closed_to = NULL WHERE id = $1`, [c.clinicId, JSON.stringify({ on: true, graceMinutes: 10, since: day(-n) })]);
};
/** What someone pressed on a past day. */
async function came(who, n, pairs, { missed = false } = {}) {
  const d = await one(`INSERT INTO attendance_days (clinic_id, clinic_user_id, day, kind) VALUES ($1, $2, $3, 'work') ON CONFLICT (clinic_user_id, day) DO UPDATE SET kind = 'work' RETURNING id`, [c.clinicId, ids[who], day(n)]);
  for (const [i, o] of pairs) await q('INSERT INTO attendance_entries (day_id, clinic_user_id, in_at, out_at, missed_out) VALUES ($1, $2, $3, $4, $5)', [d.id, ids[who], i, o, missed]);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await resetAuthState();
  await removeClinics([C.slug, OTHER.slug]);
  const { secret } = await enrollAdmin();
  admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  c = await clinicWithOwner(admin.ctx, C);
  const b = await clinicWithOwner(admin.ctx, OTHER);
  ids.owner = c.ownerId;
  await q('UPDATE clinics SET opening_hours = $2 WHERE id = $1', [c.clinicId, WEEK]);
  await q(`INSERT INTO clinic_roles (clinic_id, key, name, description, settings, is_system) VALUES ($1, $2, 'Billing desk', '', '{}', false)`, [c.clinicId, CUSTOM]);
  for (const [r, role] of Object.entries(ROLES)) {
    ids[r] = (await one(
      `INSERT INTO clinic_users (clinic_id, name, email, role, status, is_practitioner, practitioner_type, activated_at) VALUES ($1, $2, $3, $4, 'active', $5, CASE WHEN $5 THEN 'dental' END, now() - interval '90 days') RETURNING id`,
      [c.clinicId, `QA ${r}`, `qa-att-${r}@example.test`, role, role === 'practitioner'],
    )).id;
  }
  const session = async (clinicId, userId) => {
    const token = `qa-att-${userId}`;
    await q(`INSERT INTO clinic_sessions (token_hash, clinic_id, clinic_user_id, stage, expires_at) VALUES ($1, $2, $3, 'active', now() + interval '2 hours')`, [sha256(token), clinicId, userId]);
    return token;
  };
  for (const r of EVERYONE) tokens[r] = await session(c.clinicId, ids[r]);
  tokens.other = await session(b.clinicId, b.ownerId);
  ids.other = b.ownerId;
});
test.afterAll(async () => {
  await admin?.dispose();
  await removeClinics([C.slug, OTHER.slug]);
});

test('off until the clinic turns it on, which only those who manage the setup may do', async () => {
  expect(await get('nurse', '/attendance/me')).toEqual({ on: false });
  expect((await get('nurse', '/meta')).modules.attendance).toBe(false);
  expect((await call('nurse', 'POST', '/attendance/check-in')).status).toBe(404);
  expect((await call('owner', 'GET', '/attendance/today')).status).toBe(404);
  // Without attendance and the HR portal, hours stay a practitioner's matter; either one gives everybody theirs.
  expect((await call('owner', 'GET', `/staff/${ids.nurse}/hours`)).status).toBe(200);
  ok(await call('owner', 'PUT', '/modules', { hr: false }));
  expect((await call('owner', 'GET', `/staff/${ids.nurse}/hours`)).status).toBe(409);
  ok(await call('owner', 'PUT', '/modules', { hr: true }));
  expect((await call('reception', 'PUT', '/attendance/settings', { on: true })).status).toBe(403);
  expect((await call('manager', 'PUT', '/attendance/settings', { graceMinutes: 500 })).json.error.fields).toEqual({ graceMinutes: 'Use 0 to 120 minutes' });
  expect(ok(await call('manager', 'PUT', '/attendance/settings', { on: true }))).toMatchObject({ on: true, graceMinutes: 10, since: day() });
  expect((await get('nurse', '/meta')).modules.attendance).toBe(true);
});

test('every role, a custom one too, checks in and out; pressing twice records it once', async () => {
  for (const r of EVERYONE) {
    expect((await get(r, '/attendance/me')).openSince, r).toBeNull();
    const [a, b] = await Promise.all([press(r, 'in'), press(r, 'in')]);
    expect(a.openSince, r).toBe(b.openSince);
    expect(a.today.status, r).toBe('working');
  }
  expect((await one('SELECT count(*)::int AS n FROM attendance_entries e JOIN attendance_days d ON d.id = e.day_id WHERE d.clinic_id = $1', [c.clinicId])).n).toBe(EVERYONE.length);
  // Signing out isn't checking out, and a break is a check-out with a new check-in.
  await press('nurse', 'out');
  await press('nurse', 'out');
  expect((await get('nurse', '/attendance/me')).openSince).toBeNull();
  await press('nurse', 'in');
  expect((await dayOf('nurse', 'nurse', 0)).entries).toHaveLength(2);
  const list = await get('owner', '/attendance/today');
  expect(list.counts).toMatchObject({ working: EVERYONE.length, notIn: 0 });
  // The day it is turned on nobody is late.
  expect(list.rows.every((x) => x.late === 0)).toBe(true);
  for (const r of EVERYONE) await press(r, 'out');
});

test('who sees and corrects everyone', async () => {
  for (const r of ['doctor', 'reception', 'nurse', 'lab', 'pharmacy', 'finance', 'custom']) {
    for (const path of ['/attendance/today', '/attendance/records', '/attendance/calendar', '/attendance/calendar/export', `/attendance/people/${ids.owner}/days/${day()}`]) expect((await call(r, 'GET', path)).status, `${r} ${path}`).toBe(403);
    expect((await fix(r, r, 0, { entries: [] })).status, r).toBe(403);
    // Their own calendar, whoever they ask for.
    expect((await get(r, `/attendance/calendar?mine=1&person=${ids.owner}`)).people.map((p) => p.person.id), r).toEqual([ids[r]]);
    // Their own day, without the address and device.
    expect((await dayOf(r, r, 0)).entries[0], r).not.toHaveProperty('from');
  }
  expect((await dayOf('owner', 'nurse', 0)).entries[0].from).toContain('Chrome on Windows');
  // "See everyone" sees and doesn't correct.
  await q(`UPDATE clinic_roles SET settings = '{"attendance.staff":"view"}' WHERE clinic_id = $1 AND key = $2`, [c.clinicId, CUSTOM]);
  expect((await get('custom', '/attendance/today')).rows).toHaveLength(EVERYONE.length);
  expect((await dayOf('custom', 'nurse', 0)).canCorrect).toBe(false);
  expect((await fix('custom', 'nurse', 0, { entries: [] })).status).toBe(403);
  // A manager: not themself, not the owner; the owner: anyone.
  expect((await fix('manager', 'manager', 0, { entries: [] })).json.error.message).toBe('You can’t correct your own attendance. Ask the owner.');
  expect((await fix('manager', 'owner', 0, { entries: [] })).status).toBe(403);
  expect((await dayOf('manager', 'nurse', 0)).canCorrect).toBe(true);
  expect((await dayOf('owner', 'owner', 0)).canCorrect).toBe(true);
  // Another clinic's people don't exist here.
  expect((await call('owner', 'GET', `/attendance/people/${ids.other}/days/${day()}`)).status).toBe(404);
  expect((await get('owner', `/attendance/calendar?person=${ids.other}`)).people).toEqual([]);
  expect((await call('other', 'GET', '/attendance/today')).status).toBe(401);
});

test('what a finished day comes to, and who was absent', async () => {
  await startedAgo(3);
  await came('reception', -1, [[at(-1, '09:10'), at(-1, '18:00')]]);
  await came('nurse', -1, [[at(-1, '09:11'), at(-1, '13:00')], [at(-1, '14:00'), at(-1, '17:49')]]);
  await came('lab', -1, [[at(-1, '06:00'), null]]);
  // A night shift counts on the day it began.
  await came('pharmacy', -2, [[at(-2, '08:55'), at(-1, '00:20')]]);
  await q(`INSERT INTO clinic_staff_leave (clinic_id, clinic_user_id, start_date, end_date, kind, sessions) VALUES ($1, $2, $3, $3, 'leave', '[]')`, [c.clinicId, ids.finance, day(-1)]);
  const r = await get('owner', `/attendance/records?from=${day(-1)}&to=${day(-1)}`);
  const by = Object.fromEntries(r.rows.map((x) => [x.person.id, x]));
  expect(by[ids.reception]).toMatchObject({ status: 'present', late: 0, early: 0, workedMinutes: 530, expectedMinutes: 540 });
  expect(by[ids.nurse]).toMatchObject({ status: 'present', late: 11, early: 11, breaks: 1 });
  expect(by[ids.finance].status).toBe('leave');
  expect(by[ids.doctor].status).toBe('absent');
  expect(by[ids.custom].status).toBe('absent');
  // The owner isn't counted: no row, never absent.
  expect(by[ids.owner]).toBeUndefined();
  expect((await dayOf('owner', 'pharmacy', -2))).toMatchObject({ status: 'present', workedMinutes: 925, entries: [{ in: '08:55', out: '00:20', nextDay: true }] });
  const statuses = async (s) => (await get('owner', `/attendance/records?from=${day(-1)}&to=${day(-1)}&status=${s}`)).rows.map((x) => x.person.id);
  expect(await statuses('late')).toEqual([ids.nurse]);
  expect(await statuses('leave')).toEqual([ids.finance]);
  // Forgotten since six yesterday morning: marked, no time made up, and they can check in again.
  expect((await one('SELECT missed_out, out_at FROM attendance_entries WHERE clinic_user_id = $1', [ids.lab]))).toEqual({ missed_out: true, out_at: null });
  expect((await press('lab', 'in')).openSince).not.toBeNull();
  await press('lab', 'out');
});

test('closing keeps the past as it was, and runs once', async () => {
  const n = async () => (await one('SELECT count(*)::int AS n FROM attendance_days WHERE clinic_id = $1 AND closed_at IS NOT NULL', [c.clinicId])).n;
  const before = await n();
  await Promise.all([get('owner', '/attendance/today'), get('manager', '/attendance/today')]);
  expect(await n()).toBe(before);
  const late = Object.fromEntries(Object.keys(WEEK).map((d) => [d, [{ from: '07:00', to: '22:00' }]]));
  // Staff who aren't practitioners may start before the clinic opens.
  ok(await call('owner', 'PUT', `/staff/${ids.reception}/hours`, { schedule: late }));
  expect((await get('owner', `/staff/${ids.reception}/hours`)).practitioner).toMatchObject({ bookable: false, schedule: late });
  expect((await dayOf('owner', 'reception', -1))).toMatchObject({ late: 0, expected: [{ from: '09:00', to: '18:00' }] });
  expect((await get('reception', '/attendance/me')).today.expected).toEqual([{ from: '07:00', to: '22:00' }]);
  // It never reaches online booking's hours.
  expect((await one('SELECT weekly_schedule FROM clinic_users WHERE id = $1', [ids.reception])).weekly_schedule).toBeNull();
  await q('UPDATE clinic_users SET work_hours = NULL WHERE id = $1', [ids.reception]);
});

test('leave entered for anyone, by a manager only', async () => {
  const leave = { startDate: day(), endDate: day(), kind: 'leave', sessions: [] };
  expect((await call('nurse', 'POST', `/staff/${ids.nurse}/leave`, leave)).status).toBe(403);
  const { id } = ok(await call('manager', 'POST', `/staff/${ids.nurse}/leave`, leave));
  expect((await get('nurse', '/attendance/me')).today).toMatchObject({ kind: 'leave', status: 'leave' });
  ok(await call('manager', 'DELETE', `/staff/${ids.nurse}/leave/${id}`));
  expect((await get('nurse', '/attendance/me')).today.kind).toBe('work');
  // The clinic's holiday.
  await q(`INSERT INTO clinic_holidays (clinic_id, day, name) VALUES ($1, $2, 'QA holiday')`, [c.clinicId, day()]);
  expect((await get('nurse', '/attendance/me')).today.status).toBe('holiday');
  await q('DELETE FROM clinic_holidays WHERE clinic_id = $1', [c.clinicId]);
});

test('corrections: checked, with a reason, and the times before are kept', async () => {
  const errors = async (body, n = -1) => (await fix('owner', 'lab', n, body)).json.error.fields;
  expect(await errors({ entries: [{ in: '09:00', out: '18:00' }], reason: '' })).toEqual({ reason: 'Say why it is corrected' });
  expect(await errors({ entries: [{ in: '09:00', out: '' }] }, -2)).toEqual({ 'entries.0': 'Enter the check-out time' });
  expect(await errors({ entries: [{ in: '', out: '18:00' }] })).toEqual({ 'entries.0': 'Enter the check-in time' });
  expect(await errors({ entries: [{ in: '09:00', out: '08:00' }] })).toEqual({ 'entries.0': 'The check-out is before the check-in' });
  expect(await errors({ entries: [{ in: '09:00', out: '13:00' }, { in: '12:00', out: '18:00' }] })).toEqual({ 'entries.1': 'It overlaps the check-in before it' });
  expect((await fix('owner', 'lab', 1, { entries: [] })).status).toBe(404);
  const r = ok(await fix('owner', 'doctor', -1, { entries: [{ in: '09:00', out: '18:00' }] }));
  expect(r).toMatchObject({ status: 'present', workedMinutes: 540, history: [{ from: 'No check-in', to: '09:00–18:00', reason: 'Forgot to press it' }] });
  // The person sees it too.
  expect((await dayOf('doctor', 'doctor', -1)).history[0].reason).toBe('Forgot to press it');
  expect((await fix('owner', 'doctor', -1, { entries: [{ in: '09:00', out: '18:00' }] })).status).toBe(422);
  // Only the changed time moves: the other keeps its exact moment.
  const { in_at: exact } = await one('SELECT in_at FROM attendance_entries WHERE clinic_user_id = $1', [ids.reception]);
  ok(await fix('manager', 'reception', -1, { entries: [{ in: '09:10', out: '18:30' }] }));
  expect((await one('SELECT in_at FROM attendance_entries WHERE clinic_user_id = $1', [ids.reception])).in_at).toEqual(exact);
  // A missed day that was leave, and back again.
  expect(ok(await fix('owner', 'custom', -1, { leave: true })).status).toBe('leave');
  expect(ok(await fix('owner', 'custom', -1, { leave: false })).status).toBe('absent');
  const log = (await get('owner', '/audit?period=7d&area=attendance')).rows;
  expect(log.map((x) => x.label)).toEqual(Array(4).fill('Attendance corrected'));
  expect(log.at(-1).change).toContain('No check-in → 09:00–18:00 · reason: Forgot to press it');
});

test('who can be late or absent', async () => {
  const set = (by, who, counted) => call(by, 'PUT', `/staff/${ids[who]}/attendance`, { counted });
  expect((await set('manager', 'manager', false)).status).toBe(409);
  expect((await set('manager', 'owner', true)).status).toBe(409);
  ok(await set('manager', 'nurse', false));
  expect((await get('owner', `/staff/${ids.nurse}`)).staff.attendance.counted).toBe(false);
  ok(await set('manager', 'nurse', true));
  ok(await set('owner', 'owner', true));
  await startedAgo(2);
  expect((await get('owner', `/attendance/records?from=${day(-1)}&to=${day(-1)}&person=${ids.owner}`)).rows[0]).toBeUndefined(); // joined today
  await q(`UPDATE clinic_users SET activated_at = now() - interval '9 days' WHERE id = $1`, [ids.owner]);
  await startedAgo(2);
  const mine = (await get('owner', `/attendance/records?from=${day(-2)}&to=${day(-1)}&person=${ids.owner}`)).rows;
  expect(mine.map((x) => [x.date, x.status])).toEqual([[day(-1), 'absent']]);
  await set('owner', 'owner', false);
});

test('deactivated while working: checked out, and never absent afterwards', async () => {
  await press('pharmacy', 'in');
  ok(await call('owner', 'POST', `/staff/${ids.pharmacy}/deactivate`, { reason: 'left' }));
  expect((await one('SELECT count(*)::int AS n FROM attendance_entries WHERE clinic_user_id = $1 AND out_at IS NULL', [ids.pharmacy])).n).toBe(0);
  await q(`UPDATE clinic_users SET deactivated_at = now() - interval '5 days' WHERE id = $1`, [ids.pharmacy]);
  await startedAgo(3);
  const { rows } = await get('owner', `/attendance/records?from=${day(-3)}&to=${day()}`);
  expect(rows.some((r) => r.person.id === ids.pharmacy)).toBe(false);
  expect(rows.some((r) => r.person.id === ids.lab && r.status === 'absent')).toBe(true);
});

test('suspended: nobody can check in and nobody is absent; off and on again: no absences for the gap', async () => {
  await startedAgo(3);
  await q(`UPDATE clinics SET status = 'suspended' WHERE id = $1`, [c.clinicId]);
  expect((await call('nurse', 'POST', '/attendance/check-in')).status).toBe(403);
  expect((await get('owner', `/attendance/records?from=${day(-3)}`)).rows).toEqual([]);
  await q(`UPDATE clinics SET status = 'active' WHERE id = $1`, [c.clinicId]);
  ok(await call('owner', 'PUT', '/attendance/settings', { on: false }));
  await q('UPDATE clinics SET attendance_closed_to = $2 WHERE id = $1', [c.clinicId, day(-3)]);
  ok(await call('owner', 'PUT', '/attendance/settings', { on: true }));
  expect((await get('owner', `/attendance/records?from=${day(-3)}`)).rows).toEqual([]);
});

// ---------------------------------------------------------------- stage 2: requests, alerts, the report
const ask = (role, n, entries, reason = 'Forgot to press it') => call(role, 'POST', '/attendance/requests', { day: day(n), entries, reason });
const decide = (role, id, body) => call(role, 'POST', `/attendance/requests/${id}/decide`, body);
const waiting = async (role) => (await get(role, '/attendance/requests')).rows;
const told = (who, kind) => q('SELECT title, body, path FROM clinic_notifications WHERE user_id = $1 AND kind = $2 ORDER BY created_at DESC, id', [ids[who], kind]).then((r) => r.rows ?? r);
const quiet = () => q(`DELETE FROM clinic_notifications WHERE clinic_id = $1 AND kind LIKE 'attendance.%'`, [c.clinicId]);

test('asking for a correction: checked, accepted or declined by whoever may correct, and told', async () => {
  await startedAgo(6);
  await quiet();
  await came('nurse', -2, [[at(-2, '09:30'), null]], { missed: true });
  await came('manager', -2, [[at(-2, '09:00'), at(-2, '17:00')]]);
  // Checked as a correction is.
  expect((await ask('nurse', -2, [])).status).toBe(422);
  expect((await ask('nurse', -2, [{ in: '09:00', out: '' }])).json.error.fields).toEqual({ 'entries.0': 'Enter the check-out time' });
  expect((await ask('nurse', -2, [{ in: '09:00', out: '18:00' }], '')).json.error.fields.reason).toBeTruthy();
  expect((await ask('nurse', -20, [{ in: '09:00', out: '18:00' }])).status).toBe(409);
  expect((await ask('nurse', 1, [{ in: '09:00', out: '18:00' }])).status).toBe(404);
  expect((await ask('owner', -2, [{ in: '09:00', out: '18:00' }])).status).toBe(409);
  const mine = ok(await ask('nurse', -2, [{ in: '09:30', out: '18:05' }]));
  expect(mine).toMatchObject({ canAsk: false, status: 'no_check_out', request: { status: 'waiting', times: '09:30–18:05', reason: 'Forgot to press it' } });
  expect((await ask('nurse', -2, [{ in: '09:30', out: '18:10' }])).status).toBe(409);
  expect((await get('nurse', `/attendance/calendar?mine=1&view=day&date=${day(-2)}`)).people[0].days.find((d) => d.date === day(-2)).asked).toBe(true);
  // Who hears of it and may decide.
  expect(await told('owner', 'attendance.request')).toHaveLength(1);
  expect(await told('manager', 'attendance.request')).toHaveLength(1);
  expect(await told('reception', 'attendance.request')).toHaveLength(0);
  expect((await call('reception', 'GET', '/attendance/requests')).status).toBe(403);
  const [r] = await waiting('manager');
  expect(r).toMatchObject({ recorded: '09:30–no check-out', asked: '09:30–18:05', person: { name: 'QA nurse' } });
  for (const role of ['nurse', 'reception']) expect((await decide(role, r.id, { accept: true })).status).toBe(403);
  expect((await decide('other', r.id, { accept: true })).status).toBeGreaterThanOrEqual(400);
  // Two at once: one of them decides it.
  const both = await Promise.all([decide('manager', r.id, { accept: true }), decide('owner', r.id, { accept: true })]);
  expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
  expect(await dayOf('nurse', 'nurse', -2)).toMatchObject({ status: 'present', request: null, history: [{ from: '09:30–no check-out', to: '09:30–18:05', reason: 'Forgot to press it' }] });
  expect((await told('nurse', 'attendance.corrected'))[0]).toMatchObject({ body: 'Now 09:30–18:05', path: `attendance?day=${day(-2)}` });
  // A manager's own goes to the owner only, who declines it with a reason.
  await quiet();
  ok(await ask('manager', -2, [{ in: '08:00', out: '17:00' }]));
  expect(await told('manager', 'attendance.request')).toHaveLength(0);
  expect(await waiting('manager')).toHaveLength(0);
  const [m] = await waiting('owner');
  expect((await decide('manager', m.id, { accept: true })).status).toBe(403);
  expect((await decide('owner', m.id, { accept: false })).json.error.fields.answer).toBeTruthy();
  ok(await decide('owner', m.id, { accept: false, answer: 'You came at nine' }));
  expect(await dayOf('manager', 'manager', -2)).toMatchObject({ workedMinutes: 480, canAsk: true, request: { status: 'declined', answer: 'You came at nine' } });
  expect((await told('manager', 'attendance.declined'))[0].body).toBe('You came at nine');
  // Taken back, by whoever asked only.
  const again = ok(await ask('manager', -2, [{ in: '08:30', out: '17:00' }]));
  expect((await call('nurse', 'POST', `/attendance/requests/${again.request.id}/withdraw`)).status).toBe(409);
  ok(await call('manager', 'POST', `/attendance/requests/${again.request.id}/withdraw`));
  expect((await decide('owner', again.request.id, { accept: true })).status).toBe(409);
  // Corrected directly: the request is settled with it.
  ok(await ask('lab', -2, [{ in: '09:00', out: '18:00' }]));
  ok(await fix('owner', 'lab', -2, { entries: [{ in: '09:10', out: '18:00' }] }));
  expect(await waiting('owner')).toHaveLength(0);
});

test('asked while still working: what happened since is kept', async () => {
  await startedAgo(6);
  // The day the request is about is over by the time it is accepted.
  await came('nurse', -1, [[at(-1, '09:40'), at(-1, '13:00')], [at(-1, '14:00'), at(-1, '18:20')]]);
  const put = async (who, entries, askedAt) => (await one(
    `INSERT INTO attendance_requests (clinic_id, clinic_user_id, day, entries, reason, created_at) VALUES ($1, $2, $3, $4, 'Forgot to check in', $5) RETURNING id`, [c.clinicId, ids[who], day(-1), JSON.stringify(entries), askedAt])).id;
  ok(await decide('owner', await put('nurse', [{ in: '09:00', out: '' }], at(-1, '10:00')), { accept: true }));
  expect((await dayOf('owner', 'nurse', -1)).entries.map((e) => [e.in, e.out])).toEqual([['09:00', '13:00'], ['14:00', '18:20']]);
  // Never checked out afterwards: the check-in is corrected, the check-out stays missing.
  await came('lab', -1, [[at(-1, '09:40'), null]], { missed: true });
  ok(await decide('owner', await put('lab', [{ in: '09:00', out: '' }], at(-1, '10:00')), { accept: true }));
  expect(await dayOf('owner', 'lab', -1)).toMatchObject({ status: 'no_check_out', entries: [{ in: '09:00', missed: true }] });
  // The day no longer fits: nothing is changed, and the request still waits.
  await came('pharmacy', -1, [[at(-1, '08:00'), at(-1, '12:00')], [at(-1, '13:00'), at(-1, '17:00')]]);
  const id = await put('pharmacy', [{ in: '08:00', out: '14:00' }], at(-1, '12:30'));
  expect((await decide('owner', id, { accept: true })).status).toBe(409);
  expect((await dayOf('owner', 'pharmacy', -1)).entries).toHaveLength(2);
  expect(await waiting('owner')).toHaveLength(1);
  // While checked in today, no check-out is needed.
  await press('finance', 'in');
  const now = new Date().toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  if (now > '00:10') expect((await ask('finance', 0, [{ in: '00:01', out: '' }])).json.request).toMatchObject({ times: '00:01–still working' });
});

test('the morning after: reminders and one message for those who correct, each sent once', async () => {
  await startedAgo(3);
  await quiet();
  await came('nurse', -1, [[at(-1, '05:00'), null]], { missed: true });
  await came('lab', -1, [[at(-1, '09:00'), at(-1, '18:00')]]);
  await get('owner', '/attendance/today'); // closes yesterday
  // Added after that: late in the day the night shift would already count as forgotten.
  await came('reception', -1, [[at(-1, '22:00'), null]]);
  const run = (time) => execFileSync(process.execPath, ['--input-type=module', '-e', `
    const { sendAttendanceAlerts } = await import('./src/services/attendanceAlerts.js'); const { pool, query } = await import('./src/db.js');
    const c = (await query("SELECT * FROM clinics WHERE id = '${c.clinicId}'")).rows[0];
    await sendAttendanceAlerts(c, new Date('${day(0)}T${time}:00+05:30')); await pool.end();`], { cwd: SERVER_DIR, env: SERVER_ENV });
  run('07:59');
  expect(await told('nurse', 'attendance.no_check_out')).toHaveLength(0);
  run('08:00');
  expect((await told('nurse', 'attendance.no_check_out'))[0].path).toBe(`attendance?day=${day(-1)}`);
  // Someone is still on a night shift: the message waits for them.
  expect(await told('owner', 'attendance.yesterday')).toHaveLength(0);
  await q('UPDATE attendance_entries SET out_at = $2 WHERE clinic_user_id = $1 AND out_at IS NULL', [ids.reception, at(-1, '23:30')]);
  run('08:10');
  run('08:20');
  for (const who of ['owner', 'manager']) {
    const list = await told(who, 'attendance.yesterday');
    expect(list).toHaveLength(1);
    expect(list[0].body).toContain('No check-out: QA nurse');
    expect(list[0].body).toMatch(/^Absent: .*QA custom/);
    expect(list[0].body).not.toMatch(/QA lab|QA reception/);
  }
  expect(await told('nurse', 'attendance.no_check_out')).toHaveLength(1);
  expect(await told('lab', 'attendance.yesterday')).toHaveLength(0);
});

test('the report adds up to the records, needs its own permission, and is logged when it is exported', async () => {
  await startedAgo(5);
  await came('nurse', -4, [[at(-4, '09:30'), at(-4, '18:00')]]);
  await came('nurse', -3, [[at(-3, '09:00'), at(-3, '17:00')]]);
  await came('nurse', -2, [[at(-2, '09:00'), null]], { missed: true });
  const range = `from=${day(-4)}&to=${day(0)}`;
  const report = await get('owner', `/reports/sections/attendance?${range}`);
  const row = report.rows.find((r) => r.id === ids.nurse);
  expect(row).toMatchObject({ role: 'Nurse / assistant', workingDays: 4, present: 3, late: 1, left_early: 1, no_check_out: 1, absent: 1, leave: 0, workedMinutes: 510 + 480, expectedMinutes: 4 * 540 });
  expect(report.until).toBe(day(-1));
  // Each expected day is one they came or were absent on (nobody here came on a day off).
  for (const r of report.rows) expect(r.present + r.absent, r.name).toBe(r.workingDays);
  // The same as the daily records and their file.
  for (const s of ['late', 'absent', 'no_check_out', 'left_early']) expect((await get('owner', `/attendance/records?${range}&status=${s}&person=${ids.nurse}`)).total, s).toBe(row[s]);
  const file = await get('owner', `/attendance/export?${range}&what=days`);
  const days = file.rows.filter((r) => r.name === 'QA nurse');
  expect(days.map((d) => [d.date, d.times, d.status])).toEqual([
    [day(-4), '09:30–18:00', 'present'], [day(-3), '09:00–17:00', 'present'], [day(-2), '09:00–no check-out', 'no_check_out'], [day(-1), '', 'absent']]);
  expect(days.reduce((n, d) => n + d.workedMinutes, 0)).toBe(row.workedMinutes);
  expect(file.rows).toHaveLength(report.rows.reduce((n, r) => n + r.present + r.absent + r.leave, 0));
  const log = await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'attendance.exported' ORDER BY id DESC LIMIT 1`, [c.clinicId]);
  expect(log.meta).toMatchObject({ what: 'Day by day', from: day(-4), to: day(-1) });
  // Finance sees every report but this one; so does nobody without the permission.
  expect((await call('finance', 'GET', `/reports/sections/tax?${range}`)).status).toBe(200);
  for (const role of ['finance', 'reception', 'doctor']) {
    expect((await call(role, 'GET', `/reports/sections/attendance?${range}`)).status, role).toBe(403);
    expect((await call(role, 'GET', `/attendance/export?${range}&what=days`)).status, role).toBe(403);
  }
  // Only today: nothing has finished.
  expect((await get('owner', `/reports/sections/attendance?from=${day(0)}&to=${day(0)}`)).rows).toEqual([]);
  // The category appears where attendance is kept, and not elsewhere.
  expect((await get('nurse', '/notifications/settings')).categories.map((x) => x.key)).toContain('attendance');
  expect(ok(await call('other', 'GET', '/notifications/settings', null, OTHER.slug)).categories.map((x) => x.key)).not.toContain('attendance');
});

test('a check-in from another connection than the clinic’s is marked, never blocked', async () => {
  await startedAgo(1);
  const CLINIC = '203.0.113.7';
  const V6 = '2001:db8:10:20:aaaa::1';
  const MOBILE = '198.51.100.44';
  const inFrom = async (role, ip) => { ok(await call(role, 'POST', '/attendance/check-in', null, C.slug, ip)); return dayOf('owner', role, 0); };
  const set = (role, body, ip) => call(role, 'PUT', '/attendance/settings', body, C.slug, ip);

  // Nothing saved yet: nothing to compare with.
  expect((await inFrom('lab', MOBILE)).away).toBe(false);
  expect((await get('owner', '/attendance/records')).statuses.map(([k]) => k)).not.toContain('away');

  expect((await set('reception', { addNetwork: true }, CLINIC)).status).toBe(403);
  expect(ok(await call('owner', 'GET', '/attendance/settings', null, C.slug, CLINIC))).toMatchObject({ networks: [], here: CLINIC });
  expect(ok(await set('owner', { addNetwork: true }, CLINIC)).networks).toEqual([CLINIC]);
  expect(ok(await set('manager', { addNetwork: true }, CLINIC)).networks).toEqual([CLINIC]);
  expect(ok(await set('manager', { addNetwork: true }, V6)).networks).toEqual([CLINIC, '2001:db8:10:20::/64']);

  expect((await inFrom('nurse', CLINIC)).away).toBe(false);
  // Another device on the same IPv6 connection.
  expect((await inFrom('finance', '2001:db8:10:20:bbbb::9')).away).toBe(false);
  const marked = await inFrom('reception', MOBILE);
  expect(marked).toMatchObject({ away: true, status: 'working', entries: [{ away: true }] });
  expect(marked.entries[0].from).toContain(MOBILE);
  // They see the mark on their own day, without the address.
  const own = await dayOf('reception', 'reception', 0);
  expect(own.away).toBe(true);
  expect(own.entries[0].from).toBeUndefined();

  const today = (await get('owner', '/attendance/today')).rows;
  expect(today.filter((r) => r.away).map((r) => r.person.id)).toEqual([ids.reception]);
  const list = await get('owner', '/attendance/records?status=away');
  expect(list.statuses.map(([k]) => k)).toContain('away');
  expect(list.rows.map((r) => r.person.id)).toEqual([ids.reception]);

  // Correcting the check-out keeps the mark; a check-in time entered by hand has none.
  await q("UPDATE attendance_entries SET in_at = in_at - interval '1 minute' WHERE clinic_user_id = $1", [ids.reception]);
  ok(await call('reception', 'POST', '/attendance/check-out'));
  const [e] = (await dayOf('owner', 'reception', 0)).entries;
  const more = await fix('owner', 'reception', 0, { entries: [{ in: e.in, out: e.in }] });
  expect(ok(more).away).toBe(true);

  // Removing a connection doesn't change what was marked, and stops the marking when none is left.
  ok(await set('owner', { removeNetwork: '2001:db8:10:20::/64' }));
  expect(ok(await set('owner', { removeNetwork: CLINIC })).networks).toEqual([]);
  expect((await dayOf('owner', 'reception', 0)).away).toBe(true);
  expect((await inFrom('custom', MOBILE)).away).toBe(false);
  // Late minutes saved on their own keep the connections, and there are at most five.
  for (let i = 1; i <= 5; i++) ok(await set('owner', { addNetwork: true }, `203.0.113.${i}`));
  expect((await set('owner', { addNetwork: true }, '203.0.113.6')).status).toBe(409);
  expect(ok(await set('owner', { graceMinutes: 12 })).networks).toHaveLength(5);
  const rows = await q(`SELECT meta->'changed'->>0 AS t FROM audit_log WHERE clinic_id = $1 AND meta->>'section' = 'Attendance'`, [c.clinicId]);
  expect(rows.map((r) => r.t)).toEqual(expect.arrayContaining([`Clinic internet ${CLINIC} added`, `Clinic internet ${CLINIC} removed`]));
});

test('the calendar: any day, week, month or year, with filters, totals and a file', async () => {
  const Y = Number(day().slice(0, 4)) - 1;
  await q('DELETE FROM attendance_days WHERE clinic_id = $1', [c.clinicId]);
  await q(`UPDATE clinics SET settings = jsonb_set(settings, '{attendance}', $2::jsonb), attendance_closed_to = $3 WHERE id = $1`, [c.clinicId, JSON.stringify({ on: true, graceMinutes: 10, since: `${Y}-01-01` }), day(-1)]);
  /** A finished day last year: "09:00-13:00", or 'absent' or 'leave'. */
  const past = async (who, date, what) => {
    const kind = what === 'leave' ? 'leave' : 'work';
    const d = await one(`INSERT INTO attendance_days (clinic_id, clinic_user_id, day, kind, expected, closed_at) VALUES ($1, $2, $3, $4, $5, now()) RETURNING id`,
      [c.clinicId, ids[who], `${Y}-${date}`, kind, JSON.stringify(kind === 'work' ? [{ from: '09:00', to: '18:00' }] : [])]);
    if (!/^\d/.test(what)) return;
    const [i, o] = what.split('-').map((t) => new Date(`${Y}-${date}T${t}:00+05:30`));
    await q('INSERT INTO attendance_entries (day_id, clinic_user_id, in_at, out_at) VALUES ($1, $2, $3, $4)', [d.id, ids[who], i, o]);
  };
  await past('nurse', '02-03', '09:00-18:00');
  await past('nurse', '03-10', '09:00-18:00');
  await past('nurse', '03-11', '09:20-18:00');
  await past('nurse', '03-12', '09:00-13:00');
  await past('nurse', '03-13', 'absent');
  await past('nurse', '03-14', 'leave');
  await past('lab', '03-11', '09:00-15:45'); // exactly three quarters: not a half day
  await q('INSERT INTO clinic_holidays (clinic_id, day, name) VALUES ($1, $2, $3)', [c.clinicId, `${Y}-03-20`, 'QA festival']);
  const cal = (query, role = 'owner') => get(role, `/attendance/calendar?${query}`);
  const NURSE = { workingDays: 4, present: 3, half_day: 1, late: 1, left_early: 1, absent: 1, leave: 1, no_check_out: 0, workedMinutes: 540 + 520 + 240, expectedMinutes: 2160 };

  // One person's month, and the same as they see it themselves.
  const month = await cal(`date=${Y}-03-11&person=${ids.nurse}`);
  expect(month).toMatchObject({ view: 'month', from: `${Y}-03-01`, to: `${Y}-03-31`, first: `${Y}-02-03`, single: true, totals: NURSE, holidays: [{ day: `${Y}-03-20`, name: 'QA festival' }] });
  expect(month.people[0].days.map((d) => [d.date.slice(5), d.status, d.half, d.late])).toEqual([['03-10', 'present', false, 0], ['03-11', 'present', false, 20], ['03-12', 'present', true, 0], ['03-13', 'absent', false, 0], ['03-14', 'leave', false, 0]]);
  const own = await cal(`mine=1&date=${Y}-03-11`, 'nurse');
  expect(own.people).toEqual(month.people);
  expect(own.options).toBeUndefined();

  // Everyone's: those who work here and those with records then, by role, by status.
  const all = await cal(`date=${Y}-03-01`);
  expect(all.totals).toMatchObject({ workingDays: 5, present: 4, half_day: 1, absent: 1, leave: 1 });
  expect(all.people.map((p) => p.person.id)).not.toContain(ids.pharmacy); // left, with nothing that month
  expect((await cal(`date=${Y}-03-01&role=lab`)).people.map((p) => p.person.id)).toEqual([ids.lab]);
  const late = await cal(`date=${Y}-03-01&status=late`);
  expect(late.people.map((p) => [p.person.id, p.days.map((d) => d.date), p.totals.present])).toEqual([[ids.nurse, [`${Y}-03-11`], 3]]);
  expect((await cal(`date=${Y}-03-01&status=half_day`)).people[0].days.map((d) => d.date)).toEqual([`${Y}-03-12`]);

  // A week starts on Monday; a day; a year in months, and one person's in days.
  const week = await cal(`view=week&date=${Y}-03-12`);
  expect(new Date(week.from).getUTCDay()).toBe(1);
  expect(week.from <= `${Y}-03-12` && week.to >= `${Y}-03-12`).toBe(true);
  expect((await cal(`view=day&date=${Y}-03-11&status=present`)).people.map((p) => p.person.id).sort()).toEqual([ids.nurse, ids.lab].sort());
  const year = await cal(`view=year&date=${Y}-07-01`);
  const months = year.people.find((p) => p.person.id === ids.nurse).months;
  expect(months).toHaveLength(12);
  expect(months.slice(0, 4).map((m) => [m.month, m.present, m.absent])).toEqual([[`${Y}-01`, 0, 0], [`${Y}-02`, 1, 0], [`${Y}-03`, 3, 1], [`${Y}-04`, 0, 0]]);
  expect((await cal(`view=year&date=${Y}-07-01&person=${ids.nurse}`)).people[0].days).toHaveLength(6);

  // Today is there as it stands, for everyone who works here, and isn't in the totals. Nothing is ahead of it.
  const now = await cal('view=day');
  expect(now.people).toHaveLength(EVERYONE.length - 1);
  expect(now.totals.workingDays).toBe(0);
  expect((await cal(`view=day&date=${day(5)}`)).date).toBe(day());

  // The file: the records shown, everyone's totals, and a line in the audit log. Your own is yours to take.
  const file = await get('owner', `/attendance/calendar/export?date=${Y}-03-01&status=late`);
  expect(file).toMatchObject({ from: `${Y}-03-01`, to: `${Y}-03-31`, rows: [{ name: 'QA nurse', times: '09:20–18:00', late: 20 }], people: [{ name: 'QA nurse', ...NURSE }], totals: NURSE });
  expect((await get('nurse', `/attendance/calendar/export?mine=1&date=${Y}-03-01`)).rows).toHaveLength(5);
  const log = await q(`SELECT meta->>'what' AS what, meta->>'from' AS "from" FROM audit_log WHERE clinic_id = $1 AND action = 'attendance.exported' ORDER BY id DESC LIMIT 2`, [c.clinicId]);
  expect(log).toEqual([{ what: 'Own calendar', from: `${Y}-03-01` }, { what: 'Calendar', from: `${Y}-03-01` }]);
});
