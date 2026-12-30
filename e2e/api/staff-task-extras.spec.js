// Staff tasks, the extras: repeating tasks (which days, missed ones, changing, stopping, handing over), a photo or file
// as proof, and who can be given a task about a patient.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState, sha256 } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { runJob } from '../support/job.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { removePatients } from '../support/portal.js';
import { startScanner, stopScanner } from '../support/scanner.js';

freshApiServerPerFile();
test.describe.configure({ mode: 'serial' });
test.beforeAll(startScanner);
test.afterAll(stopScanner);

const C = { name: 'QA Task Extras', slug: 'qa-e2e-task-extras', ownerEmail: 'qa-extras-owner@example.test' };
const MOBILE = '+91 98450 47102';
const TWIN = '+91 98450 47103';
const ROLES = { doctor: 'practitioner', nurse: 'nurse', reception: 'reception', lab: 'lab', manager: 'manager' };
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const ids = {};
const tokens = {};
let c;
let patient;
let admin;

const day = (n = 0) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const weekday = (iso) => DAYS[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7];
const week = (...closed) => JSON.stringify(Object.fromEntries(DAYS.map((k) => [k, closed.includes(k) ? [] : [{ from: '09:00', to: '17:00' }]])));
async function call(role, method, path, body, form) {
  const res = await fetch(`${E2E.apiUrl}/api/clinic/${C.slug}${path}`, {
    method, headers: { Cookie: `cdd_clinic=${tokens[role]}`, 'X-Requested-With': 'caredaydesk', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: form ?? (body && JSON.stringify(body)),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString()); } catch { /* a file */ }
  return { status: res.status, json, buf, type: res.headers.get('content-type') };
}
const ok = (res, status) => { expect(status ? res.status === status : res.status < 300, `${res.status} ${JSON.stringify(res.json)}`).toBe(true); return res.json; };
const get = async (role, path) => ok(await call(role, 'GET', path));
const act = (role, id, action, note) => call(role, 'POST', `/tasks/${id}/act`, { action, note });
const body = (to, extra = {}) => ({ title: 'Opening checklist', assignedTo: ids[to], dueDate: day(0), ...extra });
const give = async (by, to, extra) => ok(await call(by, 'POST', '/tasks', body(to, extra)), 201).id;
const wrong = async (by, to, extra) => { const r = await call(by, 'POST', '/tasks', body(to, extra)); expect(r.status, JSON.stringify(r.json)).toBe(422); return r.json.error.fields; };
const ruleOf = async (taskId) => (await one('SELECT repeat_id FROM clinic_tasks WHERE id = $1', [taskId])).repeat_id;
/** The tasks of a rule, oldest first: "date status". */
const made = async (rule) => (await q(`SELECT to_char(due_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS d, status FROM clinic_tasks WHERE repeat_id = $1 ORDER BY due_at, created_at`, [rule])).map((t) => `${t.d} ${t.status}`);
/** n days go by for a rule and its tasks. */
async function later(rule, n = 1) {
  await q('UPDATE clinic_task_repeats SET last_made_on = last_made_on - $2::int, checked_on = checked_on - $2::int WHERE id = $1', [rule, n]);
  await q(`UPDATE clinic_tasks SET due_at = due_at - make_interval(days => $2), remind_at = remind_at - make_interval(days => $2) WHERE repeat_id = $1`, [rule, n]);
}
/** What the scheduler does every minute (off in the tests), by two servers at once. */
async function tick() {
  await q('DELETE FROM clinic_notifications WHERE clinic_id = $1', [c.clinicId]);
  await runJob(`
    const { makeRepeats } = await import('./src/services/taskRepeats.js'); const { sendTaskAlerts } = await import('./src/services/taskAlerts.js'); const { pool } = await import('./src/db.js');
    await Promise.all([makeRepeats('${c.clinicId}'), makeRepeats()]); await sendTaskAlerts('${c.clinicId}'); await pool.end();`);
}
async function told() {
  const out = {};
  for (const r of await q('SELECT user_id, title FROM clinic_notifications WHERE clinic_id = $1 ORDER BY title', [c.clinicId])) (out[Object.keys(ids).find((k) => ids[k] === r.user_id)] ??= []).push(r.title);
  return out;
}
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 7)]);
const upload = (role, id, buf = png, name = 'Tray <1>.png') => { const f = new FormData(); f.append('file', new Blob([buf]), name); return call(role, 'POST', `/tasks/${id}/files`, null, f); };

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await resetAuthState();
  await removeClinics([C.slug]);
  await removePatients([MOBILE, TWIN]);
  const { secret } = await enrollAdmin();
  admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  c = await clinicWithOwner(admin.ctx, C);
  await q(`UPDATE clinics SET status = 'active', opening_hours = $2 WHERE id = $1`, [c.clinicId, week()]);
  ids.owner = c.ownerId;
  for (const [r, role] of Object.entries(ROLES)) {
    ids[r] = (await one(
      `INSERT INTO clinic_users (clinic_id, name, email, role, status, is_practitioner, practitioner_type) VALUES ($1, $2, $3, $4, 'active', $5, CASE WHEN $5 THEN 'dental' END) RETURNING id`,
      [c.clinicId, `QA ${r}`, `qa-extras-${r}@example.test`, role, role === 'practitioner'],
    )).id;
  }
  for (const r of ['owner', ...Object.keys(ROLES)]) {
    tokens[r] = `qa-extras-${ids[r]}`;
    await q(`INSERT INTO clinic_sessions (token_hash, clinic_id, clinic_user_id, stage, expires_at) VALUES ($1, $2, $3, 'active', now() + interval '2 hours')`, [sha256(tokens[r]), c.clinicId, ids[r]]);
  }
  patient = ok(await call('reception', 'POST', '/patients', { firstName: 'Ravi', lastName: 'Menon', dateOfBirth: '1979-06-01', gender: 'Male', mobile: '98450 47102', email: 'p9845047102@example.test' }), 201).patient.id;
});
test.afterAll(async () => {
  await admin?.dispose();
  await removeClinics([C.slug]);
  await removePatients([MOBILE, TWIN]);
});

test('every day: one a day, the next on its own day; not started is missed, started stays', async () => {
  const first = await give('owner', 'reception', { repeat: { every: 'day' }, instructions: 'Lights, till, phones', needsCheck: true, high: true });
  const rule = await ruleOf(first);
  expect(await told()).toEqual({ reception: ['New repeating task: Opening checklist'] });
  expect((await get('reception', `/tasks/${first}`)).task).toMatchObject({ repeats: 'Every day', dueDate: day(0) });
  await tick();
  expect(await made(rule), 'nothing more today').toEqual([`${day(0)} open`]);
  await later(rule);
  await tick();
  expect(await made(rule)).toEqual([`${day(-1)} missed`, `${day(0)} open`]);
  // Told once: missed, not also overdue. (The new one is told now when 08:00 has passed.)
  const t = await told();
  expect(t.owner).toEqual(['Missed: Opening checklist']);
  expect(t.reception).toContain('Missed: Opening checklist');
  expect(t.reception.some((x) => x.startsWith('Overdue'))).toBe(false);
  const now = (await get('reception', '/tasks')).tasks;
  expect(now).toHaveLength(1);
  expect(now[0]).toMatchObject({ high: true, needsCheck: true, instructions: 'Lights, till, phones', by: { id: ids.owner } });
  expect((await get('reception', '/tasks?show=closed')).tasks[0]).toMatchObject({ statusLabel: 'Missed', can: { start: false, finish: false } });
  expect((await get('owner', `/tasks/${first}`)).history.at(-1)).toMatchObject({ label: 'Missed', who: 'By itself' });
  ok(await act('reception', now[0].id, 'start'));
  await later(rule);
  await tick();
  expect(await made(rule)).toEqual([`${day(-2)} missed`, `${day(-1)} in_progress`, `${day(0)} open`]);
  // The server was off for a few days: one for today, not one for each.
  await later(rule, 4);
  await tick();
  expect((await made(rule)).slice(-2)).toEqual([`${day(-4)} missed`, `${day(0)} open`]);
  // Closed today (a holiday, or that weekday): none.
  await later(rule);
  await q(`INSERT INTO clinic_holidays (clinic_id, day, name) VALUES ($1, $2, 'Closed')`, [c.clinicId, day(0)]);
  await tick();
  expect((await made(rule)).at(-1)).toBe(`${day(-1)} open`);
  await q('DELETE FROM clinic_holidays WHERE clinic_id = $1', [c.clinicId]);
  // Suspended: nothing; active again: only today.
  await q(`UPDATE clinics SET status = 'suspended' WHERE id = $1`, [c.clinicId]);
  await later(rule);
  await tick();
  expect((await made(rule)).at(-1)).toBe(`${day(-2)} open`);
  await q(`UPDATE clinics SET status = 'active' WHERE id = $1`, [c.clinicId]);
  await tick();
  expect((await made(rule)).at(-1)).toBe(`${day(0)} open`);
  // Its last day has passed.
  await q('UPDATE clinic_task_repeats SET until = $2 WHERE id = $1', [rule, day(-1)]);
  await later(rule);
  await tick();
  expect((await made(rule)).at(-1)).toBe(`${day(-1)} open`);
  expect((await one('SELECT ended_at FROM clinic_task_repeats WHERE id = $1', [rule])).ended_at).not.toBeNull();
});

test('chosen weekdays and once a month: the first one, closed days, short months', async () => {
  const [in2, in3] = [weekday(day(2)), weekday(day(3))];
  const w = await give('owner', 'nurse', { title: 'Order gloves', repeat: { every: 'week', weekdays: [in3, in2, 'nonsense'] }, dueTime: '10:00' });
  expect((await get('owner', `/tasks/${w}`)).task).toMatchObject({ dueDate: day(2), dueTime: '10:00' });
  // The clinic is closed on the first of the two days.
  await q('UPDATE clinics SET opening_hours = $2 WHERE id = $1', [c.clinicId, week(in2)]);
  expect((await get('owner', `/tasks/${await give('owner', 'nurse', { title: 'B', repeat: { every: 'week', weekdays: [in2, in3] } })}`)).task.dueDate).toBe(day(3));
  expect(await wrong('owner', 'nurse', { repeat: { every: 'week', weekdays: [in2] } })).toEqual({ weekdays: 'The clinic is closed on those days' });
  // A monthly one on a closed day comes the next day.
  const m = await give('owner', 'nurse', { title: 'C', repeat: { every: 'month', monthDay: Number(day(2).slice(8)) } });
  expect((await get('owner', `/tasks/${m}`)).task).toMatchObject({ dueDate: day(3), repeats: expect.stringMatching(/^Every month on the \d+(st|nd|rd|th)$/) });
  await q('UPDATE clinics SET opening_hours = $2 WHERE id = $1', [c.clinicId, week()]);
  // On the 31st: the last day of a shorter month; the day after it was made, not again.
  const y = await give('owner', 'nurse', { title: 'Stock count', dueDate: '2027-02-01', repeat: { every: 'month', monthDay: 31 } });
  expect((await get('owner', `/tasks/${y}`)).task.dueDate).toBe('2027-02-28');

  expect(await wrong('owner', 'nurse', { repeat: { every: 'year' } })).toEqual({ every: 'Choose how often' });
  expect(await wrong('owner', '', { title: '', repeat: { every: 'week', weekdays: [] } })).toEqual({ weekdays: 'Choose at least one day', title: 'Write what needs doing', assignedTo: 'Choose who does it' });
  expect(await wrong('owner', 'nurse', { repeat: { every: 'month', monthDay: 32 } })).toEqual({ monthDay: 'Choose a day from 1 to 31' });
  expect(await wrong('owner', 'nurse', { repeat: { every: 'day', until: day(-1) } })).toEqual({ until: 'Choose a later day' });
  expect(await wrong('owner', 'nurse', { repeat: { every: 'week', weekdays: [in3], until: day(1) } })).toEqual({ until: 'It would end before the first one' });
  // Its time today has passed: it starts tomorrow instead of being refused.
  const early = await give('owner', 'nurse', { title: 'Early', dueTime: '00:00', repeat: { every: 'day' } });
  expect((await get('owner', `/tasks/${early}`)).task.dueDate).toBe(day(1));
});

test('changing a repeating task counts from the next one; stopping; who may', async () => {
  const first = await give('doctor', 'nurse', { title: 'Autoclave test', repeat: { every: 'day' } });
  const rule = await ruleOf(first);
  const list = async (role, tab) => (await get(role, `/tasks?tab=${tab}&show=repeats`)).repeats?.map((r) => r.title);
  expect(await list('doctor', 'given')).toEqual(['Autoclave test']);
  expect(await list('manager', 'all')).toContain('Autoclave test');
  expect(await list('nurse', 'all'), 'not for those who only do tasks').toBeUndefined();
  const change = { title: 'Autoclave test and log', assignedTo: ids.nurse, dueTime: '09:30', needsFile: true, repeat: { every: 'day', until: null } };
  for (const r of ['nurse', 'reception']) expect((await call(r, 'PUT', `/tasks/repeats/${rule}`, change)).status, r).toBe(404);
  expect((await call('doctor', 'PUT', `/tasks/repeats/${rule}`, { ...change, assignedTo: ids.reception })).json.error.fields).toEqual({ assignedTo: 'Choose someone from the list' });
  ok(await call('doctor', 'PUT', `/tasks/repeats/${rule}`, change));
  expect((await get('nurse', `/tasks/${first}`)).task).toMatchObject({ title: 'Autoclave test', dueTime: null, needsFile: false });
  await later(rule);
  await tick();
  const next = (await get('nurse', '/tasks')).tasks.find((t) => t.title === 'Autoclave test and log');
  expect(next).toMatchObject({ dueDate: day(0), dueTime: '09:30', needsFile: true });
  // The manager gives it to reception from the next one on; the nurse hears it.
  await q('DELETE FROM clinic_notifications WHERE clinic_id = $1', [c.clinicId]);
  ok(await call('manager', 'PUT', `/tasks/repeats/${rule}`, { ...change, assignedTo: ids.reception }));
  expect(await told()).toEqual({ reception: ['New repeating task: Autoclave test and log'], nurse: ['No longer yours: Autoclave test'].map(() => 'No longer yours: Autoclave test and log') });
  ok(await call('doctor', 'POST', `/tasks/repeats/${rule}/stop`));
  expect((await call('doctor', 'POST', `/tasks/repeats/${rule}/stop`)).status).toBe(404);
  await later(rule);
  await tick();
  expect((await made(rule)).at(-1), 'no new one; the last one stays').toBe(`${day(-1)} open`);
  expect(await list('doctor', 'given')).toEqual([]);
  const { rows } = await get('owner', '/audit?period=today&area=tasks');
  expect(rows.map((r) => r.label)).toEqual(expect.arrayContaining(['Repeating task changed', 'Repeating task stopped', 'Repeating task missed']));
});

test('someone who leaves hands over their repeating tasks too', async () => {
  await q(`UPDATE clinic_tasks SET status = 'cancelled' WHERE clinic_id = $1`, [c.clinicId]);
  await q('UPDATE clinic_task_repeats SET ended_at = now() WHERE clinic_id = $1 AND ended_at IS NULL', [c.clinicId]);
  const a = await give('owner', 'nurse', { title: 'Fridge log', repeat: { every: 'day' } });
  const b = await give('owner', 'nurse', { title: 'Weekly call', repeat: { every: 'day' } });
  const [ra, rb] = [await ruleOf(a), await ruleOf(b)];
  await q(`UPDATE clinic_tasks SET status = 'done' WHERE id = ANY($1)`, [[a, b]]);
  const path = `/staff/${ids.nurse}/tasks`;
  expect((await get('manager', path)).tasks.map((t) => [t.title, t.repeats])).toEqual([['Fridge log', 'Every day'], ['Weekly call', 'Every day']]);
  expect((await call('manager', 'POST', `/staff/${ids.nurse}/deactivate`, { reason: 'left' })).json.error.code).toBe('HAS_TASKS');
  expect(ok(await call('manager', 'POST', `${path}/${ra}`, { action: 'give', to: ids.lab })).done).toBe('Gave “Fridge log” to QA lab.');
  expect(ok(await call('manager', 'POST', `${path}/${rb}`, { action: 'cancel' })).tasks).toEqual([]);
  ok(await call('manager', 'POST', `/staff/${ids.nurse}/deactivate`, { reason: 'left' }));
  await later(ra);
  await tick();
  expect((await get('lab', '/tasks')).tasks.map((t) => t.title)).toEqual(['Fridge log']);
  await q(`UPDATE clinic_users SET status = 'active' WHERE id = $1`, [ids.nurse]);
});

test('a photo or file as proof: asked for, added by who does it, seen by who may see the task', async () => {
  const id = await give('owner', 'lab', { title: 'Clean the bench', needsFile: true, needsCheck: true });
  expect((await act('lab', id, 'done')).json.error.message).toContain('Add a photo or file first');
  expect((await upload('lab', id, Buffer.from('<script>alert(1)</script> not a picture'), 'x.png')).json.error.fields).toEqual({ file: 'Upload a PDF, JPG, PNG or WebP file' });
  expect((await upload('owner', id)).status, 'only who does it').toBe(403);
  expect((await upload('reception', id)).status).toBe(404);
  const f = ok(await upload('lab', id), 201);
  expect(f.name).toBe('Tray 1.png');
  const seen = await call('owner', 'GET', `/tasks/${id}/files/${f.id}`);
  expect([seen.status, seen.type, seen.buf.equals(png)]).toEqual([200, 'image/png', true]);
  expect((await call('reception', 'GET', `/tasks/${id}/files/${f.id}`)).status).toBe(404);
  // Kept encrypted: the picture itself isn't in the database row, and another task's address doesn't open it.
  const other = await give('owner', 'lab', { title: 'Other' });
  expect((await call('lab', 'GET', `/tasks/${other}/files/${f.id}`)).status).toBe(404);
  // Removed: it waits for one again. At most five.
  ok(await call('lab', 'DELETE', `/tasks/${id}/files/${f.id}`));
  expect((await act('lab', id, 'done')).status).toBe(409);
  expect((await call('owner', 'GET', `/tasks/${id}/files/${f.id}`)).status).toBe(404);
  for (let i = 0; i < 5; i++) ok(await upload('lab', id), 201);
  expect((await upload('lab', id)).json.error.fields.file).toContain('At most 5');
  ok(await act('lab', id, 'done'));
  const { files, history } = await get('owner', `/tasks/${id}`);
  expect(files).toHaveLength(5);
  expect(files[0]).toMatchObject({ by: 'QA lab', image: true, mine: false, canRemove: false });
  expect(history.map((h) => h.label)).toEqual(expect.arrayContaining(['File added', 'File removed']));
  expect(history.map((h) => h.label).join()).not.toContain('opened');
  expect((await upload('lab', id)).status, 'done: closed').toBe(409);
  expect((await call('lab', 'DELETE', `/tasks/${id}/files/${files[0].id}`)).status).toBe(409);
  // Sent back: more can be added. Given to someone else: they add their own.
  ok(await act('owner', id, 'send-back', 'Too dark'));
  ok(await call('owner', 'PUT', `/tasks/${id}`, { title: 'Clean the bench', assignedTo: ids.reception, dueDate: day(0), needsFile: true }));
  expect((await act('reception', id, 'done')).status).toBe(409);
});

test('a task about a patient: only those who may open the record are listed; merging takes the rule along', async () => {
  const names = async (role, path) => (await get(role, path)).people.map((p) => p.name);
  expect(await names('owner', '/tasks/form')).toEqual(expect.arrayContaining(['QA lab', 'QA reception']));
  const may = await names('owner', `/tasks/form?patient=${patient}`);
  expect(may).toEqual(expect.arrayContaining(['QA manager', 'QA reception']));
  expect(may).not.toContain('QA lab');
  expect(may, 'a nurse opens only those they assist with').not.toContain('QA nurse');
  expect((await call('owner', 'GET', `/tasks/form?patient=${ids.owner}`)).status, 'not a patient').toBe(404);
  expect((await call('reception', 'GET', `/tasks/form?patient=${patient}`)).status).toBe(403);
  const id = await give('owner', 'reception', { title: 'Call Ravi', patientId: patient, repeat: { every: 'day' } });
  expect((await get('reception', `/tasks/${id}`)).task.patient).toMatchObject({ name: 'Ravi Menon' });
  expect((await get('owner', '/tasks?tab=given&show=repeats')).repeats.find((r) => r.title === 'Call Ravi').patient).toMatchObject({ id: patient });
  // Registered twice: the task and its rule move to the record that is kept.
  const twin = ok(await call('reception', 'POST', '/patients', { firstName: 'Ravi', lastName: 'Menon', dateOfBirth: '1979-06-01', gender: 'Male', mobile: '98450 47103', email: 'p9845047103@example.test', notDuplicate: true }), 201).patient.id;
  ok(await call('owner', 'POST', `/patients/${patient}/merge`, { otherId: twin, keepId: twin }));
  expect((await get('owner', `/tasks/${id}`)).task.patient).toMatchObject({ id: twin });
  expect((await get('owner', '/tasks?tab=given&show=repeats')).repeats.find((r) => r.title === 'Call Ravi').patient).toMatchObject({ id: twin });
});
