// Staff tasks: who may give them to whom, who sees them, each step and who may take it, the check, patients on a task,
// the history, the notifications, and the permission on the role editor. Then: reminders and overdue alerts (each sent
// once), days off, and handing over the tasks of someone who is deactivated.
import { execFileSync } from 'node:child_process';
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState, sha256 } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E, SERVER_DIR, SERVER_ENV } from '../support/env.js';
import { removePatients } from '../support/portal.js';

freshApiServerPerFile();
test.describe.configure({ mode: 'serial' });

const C = { name: 'QA Tasks Clinic', slug: 'qa-e2e-tasks', ownerEmail: 'qa-tasks-owner@example.test' };
const OTHER = { name: 'QA Tasks Other', slug: 'qa-e2e-tasks-b', ownerEmail: 'qa-tasks-other@example.test' };
const MOBILE = '+91 98450 47101';
const ROLES = { doctor: 'practitioner', doctor2: 'practitioner', nurse: 'nurse', othernurse: 'nurse', reception: 'reception', lab: 'lab', manager: 'manager' };
const ids = {};
const tokens = {};
let c;
let patient;
let admin;

const day = (n = 0) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
async function call(role, method, path, body, slug = C.slug) {
  const res = await fetch(`${E2E.apiUrl}/api/clinic/${slug}${path}`, {
    method, headers: { Cookie: `cdd_clinic=${tokens[role]}`, 'X-Requested-With': 'caredaydesk', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const ok = (res, status) => { expect(status ? res.status === status : res.status < 300, `${res.status} ${JSON.stringify(res.json)}`).toBe(true); return res.json; };
const get = async (role, path) => ok(await call(role, 'GET', path));
const act = (role, id, action, note) => call(role, 'POST', `/tasks/${id}/act`, { action, note });
const give = async (by, to, extra = {}) => ok(await call(by, 'POST', '/tasks', { title: 'Prepare room 2', assignedTo: ids[to], dueDate: day(1), ...extra }), 201).id;
const task = async (role, id) => (await get(role, `/tasks/${id}`)).task;
const titles = async (role, query = '') => (await get(role, `/tasks${query}`)).tasks.map((t) => t.title);
/** The newest notification of a person: "title | priority". */
const last = async (role) => { const n = (await get(role, '/notifications')).items[0]; return n && `${n.title} | ${n.priority}`; };

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await resetAuthState();
  await removeClinics([C.slug, OTHER.slug]);
  await removePatients([MOBILE]);
  const { secret } = await enrollAdmin();
  admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  c = await clinicWithOwner(admin.ctx, C);
  const b = await clinicWithOwner(admin.ctx, OTHER);
  ids.owner = c.ownerId;
  for (const [r, role] of Object.entries(ROLES)) {
    ids[r] = (await one(
      `INSERT INTO clinic_users (clinic_id, name, email, role, status, is_practitioner, practitioner_type) VALUES ($1, $2, $3, $4, 'active', $5, CASE WHEN $5 THEN 'dental' END) RETURNING id`,
      [c.clinicId, `QA ${r}`, `qa-tasks-${r}@example.test`, role, role === 'practitioner'],
    )).id;
  }
  await q('UPDATE clinic_users SET assists = $2 WHERE id = $1', [ids.nurse, [ids.doctor]]);
  await q('UPDATE clinic_users SET assists = $2 WHERE id = $1', [ids.othernurse, [ids.doctor2]]);
  const session = async (clinicId, userId) => {
    const token = `qa-tasks-${userId}`;
    await q(`INSERT INTO clinic_sessions (token_hash, clinic_id, clinic_user_id, stage, expires_at) VALUES ($1, $2, $3, 'active', now() + interval '2 hours')`, [sha256(token), clinicId, userId]);
    return token;
  };
  for (const r of ['owner', ...Object.keys(ROLES)]) tokens[r] = await session(c.clinicId, ids[r]);
  tokens.other = await session(b.clinicId, b.ownerId);
  patient = ok(await call('reception', 'POST', '/patients', { firstName: 'Ravi', lastName: 'Menon', dateOfBirth: '1979-06-01', gender: 'Male', mobile: '98450 47101' }), 201).patient.id;
});
test.afterAll(async () => {
  await admin?.dispose();
  await removeClinics([C.slug, OTHER.slug]);
  await removePatients([MOBILE]);
});

test('who may give tasks, and to whom', async () => {
  const names = async (role) => (await get(role, '/tasks/form')).people.map((p) => p.name);
  // The owner: everyone else. A practitioner: the nurse who assists them.
  expect(await names('owner')).toEqual(Object.keys(ROLES).map((r) => `QA ${r}`).sort());
  expect(await names('doctor')).toEqual(['QA nurse']);
  // A nurse with no one ticked assists every practitioner.
  await q(`UPDATE clinic_users SET assists = '{}' WHERE id = $1`, [ids.othernurse]);
  expect(await names('doctor')).toEqual(['QA nurse', 'QA othernurse']);
  await q('UPDATE clinic_users SET assists = $2 WHERE id = $1', [ids.othernurse, [ids.doctor2]]);
  for (const r of ['nurse', 'reception', 'lab']) {
    expect((await call(r, 'GET', '/tasks/form')).status, r).toBe(403);
    expect((await call(r, 'POST', '/tasks', { title: 'x', assignedTo: ids.nurse, dueDate: day(1) })).status, r).toBe(403);
    expect((await get(r, '/tasks')).tabs.map((t) => t.key), r).toEqual(['mine']);
  }
  const wrong = async (by, body) => { const r = await call(by, 'POST', '/tasks', { title: 'x', assignedTo: ids.nurse, dueDate: day(1), ...body }); expect(r.status).toBe(422); return r.json.error.fields; };
  expect(await wrong('doctor', { assignedTo: ids.reception })).toEqual({ assignedTo: 'Choose someone from the list' });
  expect(await wrong('owner', { assignedTo: ids.owner })).toEqual({ assignedTo: 'Choose someone from the list' });
  expect(await wrong('owner', { title: ' ', assignedTo: '', dueDate: '' })).toEqual({ title: 'Write what needs doing', assignedTo: 'Choose who does it', dueDate: 'Choose the day it is due' });
  expect(await wrong('owner', { dueDate: day(-1) })).toEqual({ dueDate: 'Choose today or a later day' });
  expect(await wrong('owner', { dueTime: '25:00' })).toEqual({ dueTime: 'Enter a time like 14:30' });
});

test('given, seen, started, done and accepted; only the right person takes each step', async () => {
  const id = await give('doctor', 'nurse', { instructions: 'Clean instruments first', dueTime: '14:30', high: true, needsCheck: true });
  expect(await last('nurse')).toBe('New task: Prepare room 2 | high');
  expect(await task('doctor', id)).toMatchObject({ status: 'open', seenAt: null, dueDate: day(1), dueTime: '14:30', high: true, to: { name: 'QA nurse', me: false }, can: { start: false, finish: false, edit: true, cancel: true, check: false } });
  // Opening it counts as seen, once.
  const mine = await task('nurse', id);
  expect(mine).toMatchObject({ instructions: 'Clean instruments first', seenAt: expect.any(String), can: { start: true, finish: true, cant: true, edit: false, cancel: false, check: false } });
  expect((await task('nurse', id)).seenAt).toBe(mine.seenAt);
  // Not theirs to see: another practitioner and nurse, reception, another clinic. The manager may, but doesn't do it.
  for (const r of ['doctor2', 'othernurse', 'reception']) expect((await call(r, 'GET', `/tasks/${id}`)).status, r).toBe(404);
  expect((await call('other', 'GET', `/tasks/${id}`, undefined, OTHER.slug)).status).toBe(404);
  expect((await call('othernurse', 'PUT', `/tasks/${id}`, { title: 'y' })).status).toBe(404);
  expect((await act('manager', id, 'start')).status).toBe(403);
  expect((await act('doctor', id, 'done')).status).toBe(403);
  expect((await act('nurse', id, 'cancel')).status).toBe(403);
  expect((await act('nurse', id, 'accept')).status).toBe(403);
  expect((await act('nurse', id, 'explode')).status).toBe(422);

  expect(ok(await act('nurse', id, 'start')).task.status).toBe('in_progress');
  expect((await act('nurse', id, 'start')).json.error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('Started') });
  expect(ok(await act('nurse', id, 'done', 'All ready')).task).toMatchObject({ status: 'to_check', can: { check: false, finish: false } });
  expect(await last('doctor')).toBe('To check: Prepare room 2 | high');
  expect((await get('doctor', '/tasks/counts')).needMe).toBe(1);
  // Nobody checks their own work.
  expect((await act('nurse', id, 'accept')).status).toBe(403);
  expect((await act('doctor', id, 'send-back', '')).json.error.fields).toEqual({ note: 'Say what still needs doing' });
  expect(ok(await act('doctor', id, 'send-back', 'The tray is missing')).task).toMatchObject({ status: 'in_progress', sentBack: 'The tray is missing', doneAt: null });
  expect(await last('nurse')).toBe('Sent back: Prepare room 2 | high');
  ok(await act('nurse', id, 'done'));
  expect(ok(await act('doctor', id, 'accept')).task).toMatchObject({ status: 'done', checkedBy: 'QA doctor', sentBack: '' });
  expect(await last('nurse')).toBe('Accepted: Prepare room 2 | normal');
  for (const a of ['cancel', 'accept']) expect((await act('doctor', id, a)).status, a).toBe(409);
  const { history } = await get('nurse', `/tasks/${id}`);
  expect(history.map((h) => [h.label, h.text, h.who])).toEqual([
    ['Given', 'to QA nurse', 'QA doctor'], ['Seen', '', 'QA nurse'], ['Started', '', 'QA nurse'], ['Done, to be checked', 'All ready', 'QA nurse'],
    ['Sent back', 'The tray is missing', 'QA doctor'], ['Done, to be checked', '', 'QA nurse'], ['Checked and accepted', '', 'QA doctor'],
  ]);
});

test('without a check it closes at once; two people at the same moment: one step counts', async () => {
  const id = await give('owner', 'lab', { title: 'Order reagents' });
  expect(ok(await act('lab', id, 'done')).task).toMatchObject({ status: 'done', startedAt: expect.any(String) });
  expect(await last('owner')).toBe('Done: Order reagents | normal');
  const race = await give('owner', 'lab', { title: 'Race' });
  const both = await Promise.all([act('lab', race, 'done'), act('owner', race, 'cancel')]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
});

test('can’t do it: back to who gave it, who gives it to someone else; changing and cancelling', async () => {
  const id = await give('owner', 'nurse', { title: 'Call the supplier' });
  expect((await act('nurse', id, 'cant', '')).json.error.fields).toEqual({ note: 'Say why it can’t be done' });
  expect(ok(await act('nurse', id, 'cant', 'No phone here')).task.status).toBe('not_done');
  expect(await last('owner')).toBe('Couldn’t do: Call the supplier | high');
  expect(await titles('nurse')).not.toContain('Call the supplier');
  expect(await titles('owner', '?tab=given')).toContain('Call the supplier');
  const body = { title: 'Call the supplier', assignedTo: ids.reception, dueDate: day(1) };
  expect(ok(await call('owner', 'PUT', `/tasks/${id}`, body))).toMatchObject({ to: 'QA reception', again: true });
  expect(await last('reception')).toBe('New task: Call the supplier | normal');
  expect(await task('owner', id)).toMatchObject({ status: 'open', seenAt: null, note: '', to: { name: 'QA reception' } });
  expect((await call('nurse', 'GET', `/tasks/${id}`)).status, 'no longer theirs').toBe(404);
  // Changed: the person hears what; nothing changed: silence. Handed over while open: the first person hears it too.
  ok(await call('owner', 'PUT', `/tasks/${id}`, { ...body, dueTime: '10:00' }));
  expect(await last('reception')).toBe('Task changed: Call the supplier | normal');
  expect(ok(await call('owner', 'PUT', `/tasks/${id}`, { ...body, dueTime: '10:00' })).changed).toBe(false);
  // The manager covers for the owner; the person it is for can't change it.
  expect((await call('reception', 'PUT', `/tasks/${id}`, body)).status).toBe(403);
  ok(await call('manager', 'PUT', `/tasks/${id}`, { ...body, assignedTo: ids.lab }));
  expect(await last('reception')).toBe('No longer yours: Call the supplier | normal');
  ok(await act('manager', id, 'cancel', 'Already done'));
  expect(await last('lab')).toBe('Cancelled: Call the supplier | normal');
  expect((await call('owner', 'PUT', `/tasks/${id}`, body)).status).toBe(409);
});

test('a patient on a task only when the person may open the record; a task given to a manager isn’t theirs to check', async () => {
  const bad = await call('owner', 'POST', '/tasks', { title: 'Call Ravi', assignedTo: ids.lab, dueDate: day(1), patientId: patient });
  expect(bad.json.error.fields.patientId).toContain('QA lab can’t open this patient’s record');
  // A nurse sees only the patients of those they assist: Ravi has no visit with them.
  expect((await call('owner', 'POST', '/tasks', { title: 'Call Ravi', assignedTo: ids.nurse, dueDate: day(1), patientId: patient })).status).toBe(422);
  const id = await give('owner', 'reception', { title: 'Call Ravi', patientId: patient });
  expect((await task('reception', id)).patient).toMatchObject({ id: patient, name: 'Ravi Menon' });
  // Their role loses patients: the name goes from the task. The owner changing the time leaves the patient on it.
  await q(`UPDATE clinic_roles SET settings = coalesce(settings, '{}') || '{"patients.view": "none"}' WHERE clinic_id = $1 AND key = 'reception'`, [c.clinicId]);
  expect((await task('reception', id)).patient).toBeNull();
  await q(`UPDATE clinic_roles SET settings = settings - 'patients.view' WHERE clinic_id = $1 AND key = 'reception'`, [c.clinicId]);
  ok(await call('owner', 'PUT', `/tasks/${id}`, { title: 'Call Ravi', assignedTo: ids.reception, dueDate: day(2) }));
  expect((await task('owner', id)).patient).toMatchObject({ id: patient });

  const own = await give('owner', 'manager', { title: 'Close the books', needsCheck: true });
  ok(await act('manager', own, 'done'));
  expect(await task('manager', own)).toMatchObject({ status: 'to_check', can: { check: false, edit: false, cancel: false } });
  expect((await act('manager', own, 'accept')).status).toBe(403);
  ok(await act('owner', own, 'accept'));
});

test('lists and counts: overdue, closed, by person, all tasks; earlier tasks stay out of sight', async () => {
  const late = await give('owner', 'othernurse', { title: 'Late one' });
  await give('owner', 'othernurse', { title: 'Today one', dueDate: day(0) });
  await q(`UPDATE clinic_tasks SET due_at = now() - interval '1 hour' WHERE id = $1`, [late]);
  await q(`INSERT INTO clinic_tasks (clinic_id, title, assigned_to, created_by, due_at, archived) VALUES ($1, 'From before', $2, $3, now(), true)`, [c.clinicId, ids.othernurse, ids.owner]);
  expect(await titles('othernurse')).toEqual(['Late one', 'Today one']);
  expect(await titles('othernurse', '?show=overdue')).toEqual(['Late one']);
  expect(await get('othernurse', '/tasks/counts')).toEqual({ open: 2, overdue: 1, today: 1, needMe: 0 });
  // An overdue task can still be changed without moving its time.
  ok(await call('owner', 'PUT', `/tasks/${late}`, { title: 'Late one!', assignedTo: ids.othernurse, ...(({ dueDate, dueTime }) => ({ dueDate, dueTime }))(await task('owner', late)) }), 200);
  expect(await titles('manager', `?tab=all&person=${ids.othernurse}`)).toEqual(['Late one!', 'Today one']);
  expect(await titles('manager', '?tab=all&show=closed&q=books')).toEqual(['Close the books']);
  // A practitioner has no "all": asking for it gives their own.
  expect((await get('doctor2', '/tasks?tab=all')).tab).toBe('mine');
  expect(await titles('doctor', '?tab=given&show=closed')).toEqual(['Prepare room 2']);
});

test('the permission can be changed per role; the audit log has the tasks', async () => {
  const role = await get('owner', '/staff/roles/reception');
  expect(JSON.stringify(role)).toContain('Give tasks to staff');
  await q(`UPDATE clinic_roles SET settings = coalesce(settings, '{}') || '{"tasks.give": "all"}' WHERE clinic_id = $1 AND key = 'reception'`, [c.clinicId]);
  const id = await give('reception', 'lab', { title: 'From the desk' });
  expect((await get('reception', '/tasks')).tabs.map((t) => t.key)).toEqual(['mine', 'given', 'all']);
  // Taken away again: what they gave can still be checked and cancelled by them, but nothing new.
  await q(`UPDATE clinic_roles SET settings = settings - 'tasks.give' WHERE clinic_id = $1 AND key = 'reception'`, [c.clinicId]);
  expect((await call('reception', 'POST', '/tasks', { title: 'x', assignedTo: ids.lab, dueDate: day(1) })).status).toBe(403);
  ok(await act('reception', id, 'cancel'));
  const { rows } = await get('owner', '/audit?period=today&area=tasks');
  expect(rows.map((r) => r.label)).toEqual(expect.arrayContaining(['Task given', 'Task sent back', 'Task checked and accepted', 'Task cancelled']));
  expect(rows[0].areaLabel).toBe('Staff tasks');
  // A suspended clinic can look, not change.
  await q(`UPDATE clinics SET status_before_suspension = status, status = 'suspended' WHERE id = $1`, [c.clinicId]);
  expect((await call('owner', 'POST', '/tasks', { title: 'x', assignedTo: ids.lab, dueDate: day(1) })).json.error.code).toBe('SUSPENDED');
  await q(`UPDATE clinics SET status = status_before_suspension, status_before_suspension = NULL WHERE id = $1`, [c.clinicId]);
});

// ---------------------------------------------------------------- reminders, overdue, days off, leaving
/** What the scheduler does every minute (it is off in the tests), then who was told what: { role: ['title | path'] }. */
async function alerts() {
  await q('DELETE FROM clinic_notifications WHERE clinic_id = $1', [c.clinicId]);
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    const { sendTaskAlerts, startTaskAlerts } = await import('./src/services/taskAlerts.js'); const { pool } = await import('./src/db.js');
    const { setInterval } = globalThis; let tick;
    globalThis.setInterval = (fn) => { tick = fn; return { unref() {} }; };
    startTaskAlerts(); globalThis.setInterval = setInterval;
    await Promise.all([tick(), sendTaskAlerts('${c.clinicId}')]); await pool.end();`], { cwd: SERVER_DIR, env: { ...SERVER_ENV, MESSAGE_SCHEDULER: 'on' } });
  return told();
}
async function told() {
  const rows = await q('SELECT user_id, title, path FROM clinic_notifications WHERE clinic_id = $1 ORDER BY title', [c.clinicId]);
  const out = {};
  for (const r of rows) (out[Object.keys(ids).find((k) => ids[k] === r.user_id)] ??= []).push(`${r.title} | ${r.path?.replace(/task=.*/, 'task') ?? ''}`);
  return out;
}
const col = async (id, name) => (await one(`SELECT ${name} AS v FROM clinic_tasks WHERE id = $1`, [id])).v;
const local = (at) => new Date(at).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 16);

test('a reminder an hour before, or at 08:00 on the day; not when it was given later than that; once', async () => {
  await q(`UPDATE clinics SET status = 'active' WHERE id = $1`, [c.clinicId]);
  await q(`UPDATE clinic_tasks SET status = 'cancelled' WHERE clinic_id = $1`, [c.clinicId]);
  const timed = await give('doctor', 'nurse', { title: 'Timed', dueTime: '14:30' });
  expect(local(await col(timed, 'remind_at'))).toBe(`${day(1)} 13:30`);
  const allDay = await give('doctor', 'nurse', { title: 'All day' });
  expect(local(await col(allDay, 'remind_at'))).toBe(`${day(1)} 08:00`);
  expect(await alerts()).toEqual({});
  // Moved to another time: the reminder moves too. Another change leaves it.
  const same = { title: 'Timed', assignedTo: ids.nurse, dueDate: day(1) };
  ok(await call('doctor', 'PUT', `/tasks/${timed}`, { ...same, dueTime: '16:00' }));
  ok(await call('doctor', 'PUT', `/tasks/${timed}`, { ...same, dueTime: '16:00', high: true }));
  expect(local(await col(timed, 'remind_at'))).toBe(`${day(1)} 15:00`);
  // Its moment has come (two servers looking at the same time: still one).
  await q(`UPDATE clinic_tasks SET remind_at = now() - interval '1 minute' WHERE id = $1`, [timed]);
  expect(await alerts()).toEqual({ nurse: ['Reminder: Timed | tasks?task'] });
  expect(await alerts()).toEqual({});
  // Due within the hour when given: no reminder on top of "new task".
  const [date, dueTime] = local(Date.now() + 30 * 60_000).split(' ');
  expect(await col(await give('doctor', 'nurse', { title: 'Soon', dueDate: date, dueTime }), 'remind_at')).toBeNull();
  ok(await act('nurse', allDay, 'done'));
  await q(`UPDATE clinic_tasks SET remind_at = now() - interval '1 minute' WHERE id = $1`, [allDay]);
  expect(await alerts(), 'done: no reminder').toEqual({});
});

test('overdue: the person and who gave it, once; a day later the owner and managers', async () => {
  await q(`UPDATE clinic_tasks SET status = 'cancelled' WHERE clinic_id = $1`, [c.clinicId]);
  const id = await give('doctor', 'nurse', { title: 'Sterilise' });
  await q(`UPDATE clinic_tasks SET due_at = now() - interval '5 minutes' WHERE id = $1`, [id]);
  expect(await alerts()).toEqual({ nurse: ['Overdue: Sterilise | tasks?task'], doctor: ['Overdue: Sterilise | tasks?tab=given&task'] });
  expect((await get('doctor', '/notifications')).items[0]).toMatchObject({ priority: 'high', body: expect.stringContaining('QA nurse hasn’t finished it. It was due today') });
  expect(await alerts()).toEqual({});
  const dayLater = () => q(`UPDATE clinic_tasks SET late_told_at = now() - interval '25 hours' WHERE id = $1`, [id]);
  await dayLater();
  expect(await alerts()).toEqual({ owner: ['Still not done: Sterilise | tasks?tab=all&task'], manager: ['Still not done: Sterilise | tasks?tab=all&task'] });
  await dayLater();
  expect(await alerts()).toEqual({});
  // A new due time: all of it starts again.
  ok(await call('doctor', 'PUT', `/tasks/${id}`, { title: 'Sterilise', assignedTo: ids.nurse, dueDate: day(1), needsCheck: true }));
  expect(await one('SELECT late_told_at, escalated_at FROM clinic_tasks WHERE id = $1', [id])).toEqual({ late_told_at: null, escalated_at: null });
  // Finished, waiting for the check: nobody is chased. Sent back after its time: they hear that, not "overdue" as well.
  ok(await act('nurse', id, 'done'));
  await q(`UPDATE clinic_tasks SET due_at = now() - interval '5 minutes' WHERE id = $1`, [id]);
  expect(await alerts()).toEqual({});
  ok(await act('doctor', id, 'send-back', 'Again please'));
  expect(await alerts()).toEqual({});
  // A suspended clinic is left alone.
  await dayLater();
  await q(`UPDATE clinics SET status = 'suspended' WHERE id = $1`, [c.clinicId]);
  expect(await alerts()).toEqual({});
  await q(`UPDATE clinics SET status = 'active' WHERE id = $1`, [c.clinicId]);
});

test('a practitioner who is off that day: leave, a closed clinic, not a working day', async () => {
  const off = async (person, date, by = 'owner') => (await get(by, `/tasks/off?person=${ids[person]}&date=${date}`)).off;
  const all = [{ from: '09:00', to: '17:00' }];
  const week = (skip) => JSON.stringify(Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((k) => [k, k === skip ? [] : all])));
  await q('UPDATE clinics SET opening_hours = $2 WHERE id = $1', [c.clinicId, week()]);
  const names = { mon: 'Mondays', tue: 'Tuesdays', wed: 'Wednesdays', thu: 'Thursdays', fri: 'Fridays', sat: 'Saturdays', sun: 'Sundays' };
  const key = Object.keys(names)[(new Date(`${day(3)}T00:00:00Z`).getUTCDay() + 6) % 7];
  await q('UPDATE clinic_users SET weekly_schedule = $2 WHERE id = $1', [ids.doctor, week(key)]);
  await q(`INSERT INTO clinic_staff_leave (clinic_id, clinic_user_id, start_date, end_date, kind, status) VALUES ($1, $2, $3, $3, 'leave', 'approved')`, [c.clinicId, ids.doctor, day(1)]);
  await q(`INSERT INTO clinic_holidays (clinic_id, day, name) VALUES ($1, $2, 'Founders’ Day')`, [c.clinicId, day(2)]);
  expect(await off('doctor', day(1))).toBe('QA doctor is on leave that day.');
  expect(await off('doctor', day(2))).toBe('The clinic is closed that day (Founders’ Day).');
  expect(await off('doctor', day(3))).toBe(`QA doctor doesn’t work on ${names[key]}.`);
  expect(await off('doctor', day(4))).toBeNull();
  // Not known for other staff, and nothing for those who can't give them tasks.
  expect(await off('reception', day(2))).toBeNull();
  expect(await off('doctor', day(1), 'doctor2')).toBeNull();
  expect((await call('reception', 'GET', `/tasks/off?person=${ids.doctor}&date=${day(1)}`)).status).toBe(403);
  // A warning only.
  await give('owner', 'doctor', { title: 'On a day off', dueDate: day(1) });
});

test('deactivating someone: their open tasks first go to someone else or are cancelled', async () => {
  await q(`UPDATE clinic_tasks SET status = 'cancelled' WHERE clinic_id = $1`, [c.clinicId]);
  const a = await give('doctor', 'nurse', { title: 'A: instruments', dueTime: '14:30' });
  const b = await give('owner', 'nurse', { title: 'B: old one' });
  const d = await give('owner', 'nurse', { title: 'C: with a patient' });
  const checked = await give('doctor', 'nurse', { title: 'D: to check', needsCheck: true });
  ok(await act('nurse', checked, 'done'));
  await q(`UPDATE clinic_tasks SET due_at = now() - interval '2 hours' WHERE id = $1`, [b]);
  await q('UPDATE clinic_tasks SET patient_id = $2 WHERE id = $1', [d, patient]);
  const path = `/staff/${ids.nurse}/tasks`;
  for (const r of ['nurse', 'doctor', 'reception']) expect((await call(r, 'GET', path)).status, r).toBe(403);
  expect((await call('manager', 'GET', `/staff/${ids.owner}/tasks`)).status).toBe(409);
  const list = await get('manager', path);
  expect(list.tasks.map((t) => [t.title, t.overdue, t.by.name])).toEqual([['B: old one', true, expect.any(String)], ['A: instruments', false, 'QA doctor'], ['C: with a patient', false, expect.any(String)]]);
  expect(list.people.map((p) => p.name)).not.toEqual(expect.arrayContaining(['QA nurse']));
  expect(list.people.map((p) => p.name)).not.toEqual(expect.arrayContaining(['QA manager']));

  const leave = () => call('manager', 'POST', `/staff/${ids.nurse}/deactivate`, { reason: 'left' });
  const blocked = await leave();
  expect(blocked.status).toBe(409);
  expect(blocked.json.error).toMatchObject({ code: 'HAS_TASKS', message: expect.stringContaining('3 open tasks') });
  expect((await one('SELECT status FROM clinic_users WHERE id = $1', [ids.nurse])).status, 'nothing was changed').toBe('active');

  const hand = (id, body) => call('manager', 'POST', `${path}/${id}`, body);
  expect((await hand(a, { action: 'give' })).json.error.fields).toEqual({ to: 'Choose who does it now' });
  expect((await hand(a, { action: 'give', to: ids.doctor })).status, 'not to who gave it').toBe(422);
  expect((await hand(a, { action: 'give', to: ids.nurse })).status).toBe(422);
  expect((await hand(d, { action: 'give', to: ids.lab })).json.error.fields.to).toContain('can’t open the record');
  expect((await hand(checked, { action: 'cancel' })).status, 'done already').toBe(404);
  await q('DELETE FROM clinic_notifications WHERE clinic_id = $1', [c.clinicId]);
  const given = ok(await hand(a, { action: 'give', to: ids.othernurse }));
  expect(given.done).toBe('Gave “A: instruments” to QA othernurse.');
  expect(given.tasks.map((t) => t.title)).toEqual(['B: old one', 'C: with a patient']);
  ok(await hand(b, { action: 'give', to: ids.lab }));
  ok(await hand(d, { action: 'cancel' }));
  expect((await hand(a, { action: 'cancel' })).status, 'handed over already').toBe(404);
  expect(await told()).toEqual({
    othernurse: ['New task: A: instruments | tasks?task'], doctor: ['Now with QA othernurse: A: instruments | tasks?tab=given&task'], lab: ['New task: B: old one | tasks?task'],
    owner: ['Cancelled: C: with a patient | tasks?tab=given&task', 'Now with QA lab: B: old one | tasks?tab=given&task'],
  });
  expect(local(await col(a, 'remind_at')), 'the reminder is still to come').toBe(`${day(1)} 13:30`);
  expect(await alerts(), 'handed over late: not also "overdue"').toEqual({});
  expect(await task('doctor', a)).toMatchObject({ status: 'open', seenAt: null, to: { name: 'QA othernurse' } });
  expect((await get('doctor', `/tasks/${a}`)).history.map((h) => h.text)).toEqual(['to QA nurse', 'to QA othernurse instead of QA nurse']);
  ok(await leave());

  // The work that waited for a check: accepted, or given to someone else; it can't go back to them.
  expect(await task('doctor', checked)).toMatchObject({ status: 'to_check', to: { left: true }, can: { check: true, sendBack: false, edit: true } });
  expect((await act('doctor', checked, 'send-back', 'More')).status).toBe(409);
  const body = { title: 'D: to check', dueDate: day(1), needsCheck: true };
  expect((await call('doctor', 'PUT', `/tasks/${checked}`, { ...body, assignedTo: ids.nurse })).status).toBe(422);
  await q('UPDATE clinic_users SET assists = $2 WHERE id = $1', [ids.othernurse, [ids.doctor]]);
  expect(ok(await call('doctor', 'PUT', `/tasks/${checked}`, { ...body, assignedTo: ids.othernurse }))).toMatchObject({ again: true, to: 'QA othernurse' });
});

test('who gave it has left: the owner and managers decide instead', async () => {
  await q(`UPDATE clinic_users SET status = 'disabled' WHERE id = $1`, [ids.doctor]);
  await q('DELETE FROM clinic_notifications WHERE clinic_id = $1', [c.clinicId]);
  const { id } = await one(`SELECT id FROM clinic_tasks WHERE clinic_id = $1 AND title = 'D: to check'`, [c.clinicId]);
  ok(await act('othernurse', id, 'done'));
  expect(await told()).toEqual({ owner: ['To check: D: to check | tasks?tab=all&task'], manager: ['To check: D: to check | tasks?tab=all&task'] });
  ok(await act('manager', id, 'accept'));
  const late = await one(`SELECT id FROM clinic_tasks WHERE clinic_id = $1 AND title = 'A: instruments'`, [c.clinicId]);
  await q(`UPDATE clinic_tasks SET due_at = now() - interval '1 minute' WHERE id = $1`, [late.id]);
  const all = 'Overdue: A: instruments | tasks?tab=all&task';
  expect(await alerts()).toEqual({ othernurse: ['Overdue: A: instruments | tasks?task'], owner: [all], manager: [all] });
});
