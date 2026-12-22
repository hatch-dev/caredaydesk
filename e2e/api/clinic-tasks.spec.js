// Teams and tasks, through the API: a practitioner gives their nurse a course of medication tasks for a patient, the
// nurse marks them done with a note, the practitioner sees what is done, cancels the rest of the course, and keeps a
// team; who may give tasks to whom follows the role's "Give tasks" permission.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';

freshApiServerPerFile();

const C = { name: 'QA Tasks Clinic', slug: 'qa-e2e-tasks', ownerEmail: 'qa-tasks-owner@example.test' };
const STAFF_PASSWORD = 'Ward-Round-2026!';
const MOBILE = { mobile: '+91 98450 12345', mobileCountry: 'IN' };
let c;
const at = (path) => `/api/clinic/${C.slug}${path}`;

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
    await q('UPDATE clinic_subscriptions SET practitioner_seats = 4, staff_logins_included = 4 WHERE clinic_id = $1', [c.clinicId]);
  } finally {
    await admin.dispose();
  }
});
test.afterAll(() => removeClinics([C.slug]));

async function signInAs(client, email, password, userId, secret) {
  expect((await client.post(at('/auth/login'), { email, password })).status).toBe(200);
  const res = await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, userId) });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return client;
}

/** Invites someone as the owner, accepts the invite as them and returns them signed in. */
async function staffMember(owner, newClient, body) {
  const res = await owner.post(at('/staff'), { ...MOBILE, ...body });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const id = res.json.staff.id;
  const { secret } = await acceptInvite(owner.ctx, id, STAFF_PASSWORD);
  return { id, client: await signInAs(await newClient(), body.email, STAFF_PASSWORD, id, secret) };
}

const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test('a practitioner gives their nurse a medication course; the nurse marks it done; the lead tracks and cancels the rest', async ({ newClient }) => {
  const owner = await signInAs(await newClient(), C.ownerEmail, OWNER_PASSWORD, c.ownerId, c.secret);
  const services = await q(`SELECT id FROM clinic_services WHERE clinic_id = $1 AND specialty = 'dental' ORDER BY created_at LIMIT 1`, [c.clinicId]);
  const neha = await staffMember(owner, newClient, {
    name: 'Neha Kulkarni', email: 'qa-tasks-neha@example.test', role: 'practitioner',
    practitioner: { displayName: 'Dr. Neha Kulkarni', specialty: 'dental', qualifications: 'BDS', registrationNo: 'KA-DEN-2020-0101', languages: ['English'], serviceIds: services.map((s) => s.id), showOnline: true, choosableByName: true },
  });
  // A nurse with nobody ticked assists every practitioner, so she is on Neha's team without being added.
  const kavya = await staffMember(owner, newClient, { name: 'Kavya Nair', email: 'qa-tasks-kavya@example.test', role: 'nurse' });
  const anita = await staffMember(owner, newClient, { name: 'Anita Rao', email: 'qa-tasks-anita@example.test', role: 'reception' });
  const patient = ok(await owner.post(at('/patients'), { firstName: 'Ravi', lastName: 'Kumar', dateOfBirth: '1978-08-03', gender: 'Male', mobile: '98450 71001' }), 201).patient;

  // Neha's team: Kavya through "assists"; Anita could be added.
  let team = ok(await neha.client.get(at('/tasks/team')));
  expect(team.canEdit).toBe(true);
  expect(team.members).toEqual([expect.objectContaining({ id: kavya.id, name: 'Kavya Nair', role: 'Nurse / assistant', viaAssists: true, open: 0, overdue: 0 })]);
  expect(team.candidates.map((m) => m.name)).toEqual(['Anita Rao', 'Dr QA Owner']);

  const page = ok(await neha.client.get(at('/tasks')));
  expect(page).toMatchObject({ view: 'mine', canGive: true, canSeeAll: false, canPickPatient: true, tasks: [], counts: { mine: 0, given: 0 } });
  expect(page.assignees.map((a) => [a.name, a.me])).toEqual([['Neha Kulkarni', true], ['Kavya Nair', false]]);
  const today = page.today;
  const tomorrow = addDays(today, 1);

  // Checks: someone off the team, a past date, times without a date, too many at once.
  const course = { assignedTo: kavya.id, title: 'Give Paracetamol 500 mg by mouth', instructions: 'After food. Skip if temperature is below 37.5 °C and note it.', patientId: patient.id };
  expect((await neha.client.post(at('/tasks'), { ...course, assignedTo: anita.id })).json.error.fields.assignedTo).toBe('Choose someone on your team');
  expect((await neha.client.post(at('/tasks'), { ...course, date: addDays(today, -1) })).json.error.fields.date).toBe('Choose today or a later date');
  expect((await neha.client.post(at('/tasks'), { ...course, times: ['08:00'] })).json.error.fields.date).toBe('Enter the date it starts');
  expect((await neha.client.post(at('/tasks'), { ...course, date: tomorrow, times: ['06:00', '08:00', '10:00', '12:00', '14:00'], days: 14 })).json.error.fields.days).toBe('That makes 70 tasks; give at most 60 at once');
  expect((await neha.client.post(at('/tasks'), { ...course, title: '' })).json.error.fields.title).toBe('Say what needs doing');

  // Three times a day for two days: six tasks, one per dose.
  const made = ok(await neha.client.post(at('/tasks'), { ...course, date: tomorrow, times: ['20:00', '08:00', '14:00', '08:00'], days: 2 }), 201);
  expect(made).toMatchObject({ created: 6, to: 'Kavya Nair' });
  expect(made.tasks.map((t) => [t.dueDate, t.dueTime])).toEqual([
    [tomorrow, '08:00'], [tomorrow, '14:00'], [tomorrow, '20:00'], [addDays(tomorrow, 1), '08:00'], [addDays(tomorrow, 1), '14:00'], [addDays(tomorrow, 1), '20:00'],
  ]);
  expect(new Set(made.tasks.map((t) => t.batchId)).size).toBe(1);
  expect(await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'task.created'`, [c.clinicId])).toMatchObject({
    meta: { title: 'Give Paracetamol 500 mg by mouth', to: 'Kavya Nair', count: 6, patient: 'Ravi Kumar' },
  });

  // Kavya sees them, soonest first, with the patient and the instructions; she can mark them done but not change them.
  let mine = ok(await kavya.client.get(at('/tasks')));
  expect(mine.tasks).toHaveLength(6);
  expect(mine.tasks[0]).toMatchObject({
    title: 'Give Paracetamol 500 mg by mouth', dueDate: tomorrow, dueTime: '08:00', overdue: false, status: 'open',
    patient: { id: patient.id, name: 'Ravi Kumar' }, assignedTo: { id: kavya.id, me: true }, createdBy: { name: 'Neha Kulkarni', me: false },
    can: { complete: true, edit: false, reopen: false }, laterOpen: 5,
  });
  expect(mine.counts).toMatchObject({ mine: 6, mineOverdue: 0 });
  // A nurse's own team is just the people she adds: she can't give Neha a task.
  expect((await kavya.client.post(at('/tasks'), { assignedTo: neha.id, title: 'Sign the consent' })).json.error.fields.assignedTo).toBe('Choose someone on your team');
  expect((await kavya.client.put(at(`/tasks/${mine.tasks[0].id}`), { assignedTo: kavya.id, title: 'Changed' })).status).toBe(403);

  const first = mine.tasks[0];
  const done = ok(await kavya.client.post(at(`/tasks/${first.id}/done`), { note: 'Given at 08:05 after breakfast.' })).task;
  expect(done).toMatchObject({ status: 'done', note: 'Given at 08:05 after breakfast.', doneBy: { id: kavya.id, name: 'Kavya Nair' }, can: { complete: false, reopen: true } });
  expect((await kavya.client.post(at(`/tasks/${first.id}/done`), {})).json.error.message).toBe('This task is already done.');

  // Neha tracks them: five open, one done with Kavya's note; Kavya shows one open less on the team.
  const given = ok(await neha.client.get(at('/tasks?view=given')));
  expect(given.tasks).toHaveLength(5);
  expect(given.counts).toMatchObject({ given: 5, givenOverdue: 0 });
  const doneList = ok(await neha.client.get(at('/tasks?view=given&show=done')));
  expect(doneList.tasks.map((t) => [t.status, t.note, t.doneBy.name])).toEqual([['done', 'Given at 08:05 after breakfast.', 'Kavya Nair']]);
  team = ok(await neha.client.get(at('/tasks/team')));
  expect(team.members[0]).toMatchObject({ open: 5, overdue: 0 });
  expect(ok(await neha.client.get(at(`/tasks?view=given&member=${kavya.id}`))).tasks).toHaveLength(5);

  // Neha changes one dose's time, then stops the course from the second day: the three later doses are cancelled.
  const second = given.tasks[0];
  const changed = ok(await neha.client.put(at(`/tasks/${second.id}`), { ...course, date: tomorrow, time: '15:00' }));
  expect(changed.changed).toEqual(['Due']);
  expect(changed.task).toMatchObject({ dueDate: tomorrow, dueTime: '15:00' });
  const day2 = given.tasks.find((t) => t.dueDate === addDays(tomorrow, 1) && t.dueTime === '08:00');
  expect(ok(await neha.client.post(at(`/tasks/${day2.id}/cancel`), { later: true }))).toEqual({ cancelled: 3 });
  expect(ok(await kavya.client.get(at('/tasks'))).tasks.map((t) => t.dueTime)).toEqual(['15:00', '20:00']);

  // A task due earlier today is overdue: it shows on Kavya's alerts until it's done.
  ok(await neha.client.post(at('/tasks'), { assignedTo: kavya.id, title: 'Check Ravi’s blood pressure', patientId: patient.id, date: today, times: ['00:00'] }), 201);
  mine = ok(await kavya.client.get(at('/tasks')));
  expect(mine.tasks[0]).toMatchObject({ title: 'Check Ravi’s blood pressure', overdue: true });
  expect(ok(await kavya.client.get(at('/alerts'))).alerts).toContainEqual(expect.objectContaining({ key: 'tasks:due', title: '1 overdue task', path: 'tasks' }));
  ok(await kavya.client.post(at(`/tasks/${mine.tasks[0].id}/done`), { note: '' }));
  expect(ok(await kavya.client.get(at('/alerts'))).alerts.find((a) => a.key === 'tasks:due')).toBeUndefined();

  // Done by mistake: Kavya reopens it.
  expect(ok(await kavya.client.post(at(`/tasks/${first.id}/reopen`))).task).toMatchObject({ status: 'open', note: '', doneBy: null });

  // Ravi's record lists his tasks: all of them for clinical roles, only their own for reception.
  const onRecord = ok(await neha.client.get(at(`/tasks?patient=${patient.id}`)));
  expect(onRecord).toMatchObject({ view: 'patient', patientOpen: 3, canGive: true });
  expect(onRecord.tasks.map((t) => [t.dueDate, t.dueTime, t.assignedTo.name])).toEqual([[tomorrow, '08:00', 'Kavya Nair'], [tomorrow, '15:00', 'Kavya Nair'], [tomorrow, '20:00', 'Kavya Nair']]);
  expect(ok(await neha.client.get(at(`/tasks?patient=${patient.id}&show=done`))).tasks.map((t) => [t.title, t.status])).toEqual([
    ['Check Ravi’s blood pressure', 'done'], ['Give Paracetamol 500 mg by mouth', 'cancelled'], ['Give Paracetamol 500 mg by mouth', 'cancelled'], ['Give Paracetamol 500 mg by mouth', 'cancelled'],
  ]);
  expect(ok(await anita.client.get(at(`/tasks?patient=${patient.id}`)))).toMatchObject({ patientOpen: 0, tasks: [] });
  expect((await neha.client.get(at('/tasks?patient=00000000-0000-4000-8000-000000000000'))).status).toBe(404);

  // Neha adds Anita to her team, then can give her a task with no date.
  expect(ok(await neha.client.put(at('/tasks/team'), { members: [anita.id, neha.id] }))).toEqual({ changed: ['Added Anita Rao'] });
  team = ok(await neha.client.get(at('/tasks/team')));
  expect(team.members.map((m) => [m.name, m.viaAssists])).toEqual([['Anita Rao', false], ['Kavya Nair', true]]);
  const call = ok(await neha.client.post(at('/tasks'), { assignedTo: anita.id, title: 'Call Ravi about his X-ray report' }), 201).tasks[0];
  expect(call).toMatchObject({ dueDate: null, dueTime: null, overdue: false, patient: null });
  // Anita sees it; reception can see only what is given to or by her, not everyone's.
  expect(ok(await anita.client.get(at('/tasks'))).tasks.map((t) => t.title)).toEqual(['Call Ravi about his X-ray report']);
  expect((await anita.client.get(at('/tasks?view=all'))).status).toBe(403);
  // The owner ("To anyone") sees everyone's tasks.
  const all = ok(await owner.get(at('/tasks?view=all')));
  expect(all.canSeeAll).toBe(true);
  expect(all.tasks.length).toBe(4);
  expect(await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'team.updated'`, [c.clinicId])).toMatchObject({ meta: { changed: ['Added Anita Rao'] } });

  // A role without "Give tasks" still sees and completes its own tasks, but has no team and can't give any.
  ok(await owner.put(at('/staff/roles/reception'), { settings: { 'tasks.assign': 'none' } }));
  const anitaPage = ok(await anita.client.get(at('/tasks')));
  expect(anitaPage).toMatchObject({ canGive: false, assignees: [] });
  expect((await anita.client.post(at('/tasks'), { assignedTo: anita.id, title: 'Restock forms' })).status).toBe(403);
  expect((await anita.client.put(at('/tasks/team'), { members: [] })).status).toBe(403);
  ok(await anita.client.post(at(`/tasks/${call.id}/done`), { note: 'Called; he will come on Monday.' }));
});
