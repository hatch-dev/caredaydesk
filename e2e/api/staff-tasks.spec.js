// Staff tasks: who may give them to whom, who sees them, each step and who may take it, the check, patients on a task,
// the history, the notifications, and the permission on the role editor.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState, sha256 } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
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
