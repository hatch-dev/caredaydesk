// Staff attendance: every role checks in and out, what each day comes to, closing days, who sees and corrects whom,
// working hours and leave for every role, and turning it on and off.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState, sha256 } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';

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
async function call(role, method, path, body, slug = C.slug) {
  const res = await fetch(`${E2E.apiUrl}/api/clinic/${slug}${path}`, {
    method, headers: { Cookie: `cdd_clinic=${tokens[role]}`, 'X-Requested-With': 'caredaydesk', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body),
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
  // Without attendance, hours stay a practitioner's matter.
  expect((await call('owner', 'GET', `/staff/${ids.nurse}/hours`)).status).toBe(409);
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
    for (const path of ['/attendance/today', '/attendance/records', `/attendance/people/${ids.owner}`, `/attendance/people/${ids.owner}/days/${day()}`]) expect((await call(r, 'GET', path)).status, `${r} ${path}`).toBe(403);
    expect((await fix(r, r, 0, { entries: [] })).status, r).toBe(403);
    expect((await get(r, '/attendance/people/me')).person.me, r).toBe(true);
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
  expect((await call('owner', 'GET', `/attendance/people/${ids.other}`)).status).toBe(404);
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
