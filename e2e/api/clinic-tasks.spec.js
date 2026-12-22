// Teams and tasks, through the API: a practitioner gives their nurse medication doses for a patient; the nurse starts,
// completes or reports a missed dose; the lead tracks, changes and reassigns; conflicts (leave, two at once) are
// caught; departments, teams and the reporting line decide who covers whom; repeating tasks are made once each and
// can be changed, paused and ended; templates, reminders, overdue notices, the calendar, the overview and reports.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';

freshApiServerPerFile();
test.describe.configure({ mode: 'serial' });

const C = { name: 'QA Tasks Clinic', slug: 'qa-e2e-tasks', ownerEmail: 'qa-tasks-owner@example.test' };
const STAFF_PASSWORD = 'Ward-Round-2026!';
const MOBILE = { mobile: '+91 98450 12345', mobileCountry: 'IN' };
let c;
const staff = {};
let patient;
const at = (path) => `/api/clinic/${C.slug}${path}`;

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
    await q('UPDATE clinic_subscriptions SET practitioner_seats = 4, staff_logins_included = 8 WHERE clinic_id = $1', [c.clinicId]);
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
const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};
const fieldsOf = (res) => {
  expect(res.status, JSON.stringify(res.json)).toBe(422);
  return res.json.error.fields;
};
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const owner = (newClient) => newClient().then((cl) => signInAs(cl, C.ownerEmail, OWNER_PASSWORD, c.ownerId, c.secret));
const as = async (newClient, key) => signInAs(await newClient(), staff[key].email, STAFF_PASSWORD, staff[key].id, staff[key].secret);
/** The clinic's local time now plus `min` minutes, as HH:MM (and its date). */
const localIn = (tz, min) => {
  const d = new Date(Date.now() + min * 60_000);
  return {
    date: new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d),
    time: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(d),
  };
};

test('a practitioner gives a nurse medication doses; she starts, completes or reports a missed dose; the lead tracks and changes them', async ({ newClient }) => {
  const own = await owner(newClient);
  const services = await q(`SELECT id FROM clinic_services WHERE clinic_id = $1 AND specialty = 'dental' ORDER BY created_at LIMIT 1`, [c.clinicId]);
  const add = async (key, body) => {
    const res = ok(await own.post(at('/staff'), { ...MOBILE, ...body }), 201);
    const { secret } = await acceptInvite(own.ctx, res.staff.id, STAFF_PASSWORD);
    staff[key] = { id: res.staff.id, email: body.email, secret, name: body.name };
  };
  await add('neha', {
    name: 'Neha Kulkarni', email: 'qa-tasks-neha@example.test', role: 'practitioner',
    practitioner: { displayName: 'Dr. Neha Kulkarni', specialty: 'dental', qualifications: 'BDS', registrationNo: 'KA-DEN-2020-0101', languages: ['English'], serviceIds: services.map((s) => s.id), showOnline: true, choosableByName: true },
  });
  // A nurse with nobody ticked assists every practitioner, so she is on Neha's team without being added.
  await add('kavya', { name: 'Kavya Nair', email: 'qa-tasks-kavya@example.test', role: 'nurse' });
  await add('anita', { name: 'Anita Rao', email: 'qa-tasks-anita@example.test', role: 'reception' });
  patient = ok(await own.post(at('/patients'), { firstName: 'Ravi', lastName: 'Kumar', dateOfBirth: '1978-08-03', gender: 'Male', mobile: '98450 71001' }), 201).patient;
  const neha = await as(newClient, 'neha');
  const kavya = await as(newClient, 'kavya');
  const anita = await as(newClient, 'anita');

  const opts = ok(await neha.get(at('/tasks/options')));
  expect(opts).toMatchObject({ canGive: true, canGiveMedication: true, canSeeTeam: true, canSeeAll: false, canPickPatient: true });
  expect(opts.assignees.map((a) => [a.name, a.me, a.clinical])).toEqual([['Neha Kulkarni', true, true], ['Kavya Nair', false, true]]);
  expect(opts.categories.map((x) => [x.name, x.medication])).toEqual([['Medication', true], ['Treatment', false], ['General', false], ['Administrative', false]]);
  const MED = opts.categories[0].id;
  const GENERAL = opts.categories[2].id;
  const today = opts.today;
  const tomorrow = addDays(today, 1);

  // Checks: someone not covered, a medication task without its details or patient, a past date, too many at once.
  const dose = {
    assignees: [staff.kavya.id], title: 'Give Paracetamol 500 mg', categoryId: MED, priority: 'high', patientId: patient.id,
    instructions: 'After breakfast. Monitor for side effects and note them.',
    medication: { name: 'Paracetamol', dose: '500 mg', route: 'By mouth', frequency: 'Three times a day' },
  };
  expect(fieldsOf(await neha.post(at('/tasks'), { ...dose, assignees: [staff.anita.id] })).assignees).toBe('Choose people you cover (your team or department)');
  expect(fieldsOf(await neha.post(at('/tasks'), { ...dose, medication: null, patientId: null }))).toMatchObject({ 'medication.name': 'Enter the medicine, dose and route', patientId: 'Choose the patient the medicine is for' });
  expect(fieldsOf(await neha.post(at('/tasks'), { ...dose, schedule: { type: 'once', date: addDays(today, -1), time: '10:00' } }))['schedule.date']).toBe('Choose today or a later date');
  const many = Array.from({ length: 31 }, (_, i) => ({ date: addDays(tomorrow, i), time: '09:00' }));
  expect(fieldsOf(await neha.post(at('/tasks'), { ...dose, assignees: [staff.kavya.id, staff.neha.id], schedule: { type: 'custom', slots: many } })).assignees).toBe('That makes 62 tasks; give at most 60 at once');
  // Reception may give tasks to their team but never medication.
  expect(fieldsOf(await anita.post(at('/tasks'), { ...dose, assignees: [staff.anita.id] })).categoryId).toBe('Only roles that write clinical notes give medication tasks');

  // Three doses tomorrow, with a deadline for the last one's day: three tasks, one notification for Kavya.
  const made = ok(await neha.post(at('/tasks'), {
    ...dose, schedule: { type: 'custom', slots: [{ date: tomorrow, time: '20:00' }, { date: tomorrow, time: '08:00' }, { date: tomorrow, time: '14:00' }] }, remindMin: 15,
  }), 201);
  expect(made).toMatchObject({ created: 3, to: 'Kavya Nair' });
  expect(made.tasks.map((t) => [t.dueDate, t.dueTime, t.priority, t.category.name])).toEqual([[tomorrow, '08:00', 'high', 'Medication'], [tomorrow, '14:00', 'high', 'Medication'], [tomorrow, '20:00', 'high', 'Medication']]);
  expect(made.tasks[0].medication).toEqual({ name: 'Paracetamol', dose: '500 mg', route: 'By mouth', frequency: 'Three times a day' });
  let notes = ok(await kavya.get(at('/notifications')));
  expect(notes.unread).toBe(1);
  expect(notes.items[0]).toMatchObject({ kind: 'task.assigned', title: '3 new tasks: Give Paracetamol 500 mg', path: `tasks?task=${made.tasks[0].id}` });
  expect(notes.items[0].body).toContain('Ravi Kumar · from Neha Kulkarni');

  // Kavya sees them on My tasks with the counts; she can update them but not change them.
  let mine = ok(await kavya.get(at('/tasks?tab=mine')));
  expect(mine.tasks).toHaveLength(3);
  expect(mine.stats).toMatchObject({ pending: 3, inProgress: 0, overdue: 0, completed: 0 });
  expect(mine.tasks[0].can).toMatchObject({ start: true, complete: true, notDone: true, edit: false, cancel: false });
  expect(mine.canGiveMedication).toBe(false);
  expect((await kavya.put(at(`/tasks/${mine.tasks[0].id}`), { ...dose, assignedTo: staff.kavya.id })).status).toBe(403);

  const [first, second, third] = mine.tasks;
  expect(ok(await kavya.post(at(`/tasks/${first.id}/status`), { status: 'in_progress' })).task).toMatchObject({ status: 'in_progress', statusLabel: 'In progress' });
  expect(ok(await kavya.post(at(`/tasks/${first.id}/status`), { status: 'done', note: 'Given at 08:05 after breakfast.' })).task).toMatchObject({ status: 'done', note: 'Given at 08:05 after breakfast.', doneBy: { name: 'Kavya Nair' } });
  expect((await kavya.post(at(`/tasks/${first.id}/status`), { status: 'done' })).json.error.message).toBe('This task is already done.');
  // A missed dose needs the reason; Neha is told.
  expect(fieldsOf(await kavya.post(at(`/tasks/${second.id}/status`), { status: 'not_done', note: '' })).note).toBe('Say why it couldn’t be done');
  ok(await kavya.post(at(`/tasks/${second.id}/status`), { status: 'not_done', note: 'Patient refused: nausea.' }));
  notes = ok(await neha.get(at('/notifications')));
  expect(notes.items.map((n) => n.title)).toEqual(['Couldn’t do: Give Paracetamol 500 mg', 'Done: Give Paracetamol 500 mg']);
  expect(notes.items[0].body).toBe('Kavya Nair · Ravi Kumar · Reason: Patient refused: nausea.');

  // The task's page: patient, history, what each person may do.
  const detail = ok(await neha.get(at(`/tasks/${first.id}`)));
  expect(detail.patient).toMatchObject({ name: 'Ravi Kumar', age: expect.any(Number), canOpen: true });
  expect(detail.history.map((h) => [h.what, h.by])).toEqual([['Given', 'Neha Kulkarni'], ['Started', 'Kavya Nair'], ['Completed', 'Kavya Nair']]);
  expect(detail.history[2].detail).toBe('“Given at 08:05 after breakfast.”');
  expect((await anita.get(at(`/tasks/${first.id}`))).status).toBe(404);

  // Neha's Team tasks: the one still pending; Completed lists the done and the missed dose.
  const team = ok(await neha.get(at('/tasks?tab=team')));
  expect(team.tasks.map((t) => t.id)).toEqual([third.id]);
  expect(team.stats).toMatchObject({ pending: 1, completed: 1, notDone: 1, total: 3 });
  expect(ok(await neha.get(at('/tasks?tab=completed'))).tasks.map((t) => t.statusLabel).sort()).toEqual(['Completed', 'Couldn’t do']);
  expect((await kavya.get(at('/tasks?tab=team'))).status).toBe(200); // nurses give tasks to their own team (nobody yet)

  // Two at once: another task for Kavya at 20:00 is a warning Neha confirms.
  const clash = await neha.post(at('/tasks'), { assignees: [staff.kavya.id], title: 'Check vital signs', categoryId: GENERAL, patientId: patient.id, schedule: { type: 'once', date: tomorrow, time: '20:05' } });
  expect(clash.status).toBe(409);
  expect(clash.json.error).toMatchObject({ code: 'CONFLICTS', warnings: ['Kavya Nair already has “Give Paracetamol 500 mg” at 20:00 on ' + new Date(`${tomorrow}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })] });
  const vitals = ok(await neha.post(at('/tasks'), { assignees: [staff.kavya.id], title: 'Check vital signs', instructions: 'BP, pulse, temperature', categoryId: GENERAL, patientId: patient.id, schedule: { type: 'once', date: tomorrow, time: '20:05' }, confirm: true }), 201).tasks[0];

  // Changing the time: just "Due"; moving the dose to reception is refused (medication needs a clinical role).
  const changed = ok(await neha.put(at(`/tasks/${third.id}`), { ...dose, assignedTo: staff.kavya.id, date: tomorrow, time: '21:00', remindMin: 15 }));
  expect(changed.changed).toEqual(['Due']);
  ok(await neha.post(at('/tasks/teams'), { name: 'Neha’s chairside team', members: [staff.anita.id] }), 201);
  expect(fieldsOf(await neha.put(at(`/tasks/${third.id}`), { ...dose, assignedTo: staff.anita.id, date: tomorrow, time: '21:00' })).assignedTo).toBe('Anita Rao isn’t in a clinical role, so can’t be given medication');
  // A general task moves to Anita: both are told, and the history shows it.
  ok(await neha.put(at(`/tasks/${vitals.id}`), { title: 'Check vital signs', categoryId: GENERAL, patientId: patient.id, assignedTo: staff.anita.id, date: tomorrow, time: '20:05', instructions: 'BP, pulse, temperature' }));
  expect(ok(await anita.get(at('/notifications'))).items[0].title).toBe('Task reassigned to you: Check vital signs');
  expect(ok(await kavya.get(at('/notifications'))).items[0].title).toBe('Task moved to Anita Rao: Check vital signs');
  expect(ok(await neha.get(at(`/tasks/${vitals.id}`))).history.map((h) => [h.what, h.detail])).toEqual([['Given', expect.stringContaining('to Kavya Nair')], ['Reassigned', 'from Kavya Nair to Anita Rao']]);

  // Leave stops a task on that day.
  ok(await own.post(at(`/staff/${staff.neha.id}/leave`), { startDate: addDays(today, 3), endDate: addDays(today, 3), kind: 'leave' }), 201);
  expect(fieldsOf(await own.post(at('/tasks'), { assignees: [staff.neha.id], title: 'Review X-rays', schedule: { type: 'once', date: addDays(today, 3), time: '11:00' }, confirm: true })).assignees)
    .toContain('Neha Kulkarni is on leave on');

  // Bulk: cancel what is left for Kavya; a task she can't change is skipped.
  const bulk = ok(await neha.post(at('/tasks/bulk'), { action: 'cancel', ids: [third.id, first.id] }));
  expect(bulk).toMatchObject({ changed: 1, skipped: [{ id: first.id, reason: 'You can’t cancel this one' }] });
  expect(ok(await kavya.get(at('/tasks?tab=mine'))).tasks).toEqual([]);

  // Reminders and overdue notices, on demand (the scheduler runs them every minute).
  const tz = (await one('SELECT timezone FROM clinics WHERE id = $1', [c.clinicId])).timezone;
  const soon = localIn(tz, 10);
  const past = localIn(tz, -30);
  const remind = ok(await neha.post(at('/tasks'), { assignees: [staff.kavya.id], title: 'Change wound dressing', categoryId: GENERAL, schedule: { type: 'once', date: soon.date, time: soon.time }, remindMin: 15 }), 201).tasks[0];
  // Due half an hour ago (made directly: the form only takes today or later, and today's times may have passed).
  await q(`UPDATE clinic_tasks SET due_at = now() - interval '30 minutes', overdue_notified_at = NULL WHERE id = $1`, [remind.id]);
  ok(await neha.post(at('/tasks'), { assignees: [staff.kavya.id], title: 'Physio session', schedule: { type: 'once', date: soon.date, time: soon.time }, remindMin: 15, confirm: true }), 201);
  void past;
  const run = ok(await neha.post(at('/tasks/run-due')));
  expect(run).toMatchObject({ reminders: 1, overdue: 1 });
  expect(ok(await neha.post(at('/tasks/run-due')))).toMatchObject({ reminders: 0, overdue: 0 });
  notes = ok(await kavya.get(at('/notifications')));
  expect(notes.items.map((n) => n.title)).toEqual(expect.arrayContaining([`Due at ${soon.time}: Physio session`, 'Overdue: Change wound dressing']));
  expect(ok(await neha.get(at('/notifications'))).items[0]).toMatchObject({ title: 'Overdue: Change wound dressing', body: 'Given to Kavya Nair' });
  expect(ok(await kavya.get(at('/alerts'))).alerts).toContainEqual(expect.objectContaining({ key: 'tasks:due', title: '1 overdue task' }));
  expect(ok(await kavya.post(at('/notifications/read'), { all: true })).marked).toBeGreaterThan(0);
  expect(ok(await kavya.get(at('/notifications'))).unread).toBe(0);

  // A role without "Give and track tasks" still sees and updates its own tasks, but gives none.
  ok(await own.put(at('/staff/roles/reception'), { settings: { 'tasks.assign': 'none' } }));
  expect(ok(await anita.get(at('/tasks/options')))).toMatchObject({ canGive: false, assignees: [] });
  expect((await anita.post(at('/tasks'), { assignees: [staff.anita.id], title: 'Restock forms' })).status).toBe(403);
  expect((await anita.get(at('/tasks?tab=team'))).status).toBe(403);
  ok(await anita.post(at(`/tasks/${vitals.id}/status`), { status: 'done', note: '' }));
  ok(await own.post(at('/staff/roles/reception/reset')));
});

test('departments, teams and the reporting line decide who covers whom', async ({ newClient }) => {
  const own = await owner(newClient);
  const add = async (key, body) => {
    const res = ok(await own.post(at('/staff'), { ...MOBILE, ...body }), 201);
    const { secret } = await acceptInvite(own.ctx, res.staff.id, STAFF_PASSWORD);
    staff[key] = { id: res.staff.id, email: body.email, secret, name: body.name };
  };
  await add('meera', { name: 'Meera Joshi', email: 'qa-tasks-meera@example.test', role: 'nurse' });
  await add('sunil', { name: 'Sunil Das', email: 'qa-tasks-sunil@example.test', role: 'reception' });

  const nursing = ok(await own.post(at('/tasks/departments'), { name: 'Nursing' }), 201).department;
  const front = ok(await own.post(at('/tasks/departments'), { name: 'Front office' }), 201).department;
  expect(fieldsOf(await own.post(at('/tasks/departments'), { name: 'nursing' })).name).toBe('There’s already a department with this name');
  ok(await own.put(at(`/tasks/people/${staff.kavya.id}`), { departmentId: nursing.id, jobTitle: 'Senior nurse' }));
  ok(await own.put(at(`/tasks/people/${staff.meera.id}`), { departmentId: nursing.id, jobTitle: 'Staff nurse' }));
  ok(await own.put(at(`/tasks/people/${staff.anita.id}`), { departmentId: front.id, jobTitle: 'Front desk lead' }));
  ok(await own.put(at(`/tasks/people/${staff.sunil.id}`), { departmentId: front.id }));

  // Kavya leads Ward A (Meera); Kavya is on Neha's clinical team; so Neha covers Meera through Kavya.
  const wardA = ok(await own.post(at('/tasks/teams'), { name: 'Ward A', departmentId: nursing.id, leadId: staff.kavya.id, members: [staff.meera.id] }), 201).team;
  const neha = await as(newClient, 'neha');
  const nehaTeam = ok(await neha.get(at('/tasks/teams'))).teams.find((t) => t.mine);
  ok(await neha.put(at(`/tasks/teams/${nehaTeam.id}`), { name: nehaTeam.name, members: [staff.anita.id, staff.kavya.id] }));
  expect(ok(await neha.get(at('/tasks/options'))).assignees.map((a) => a.name)).toEqual(['Neha Kulkarni', 'Anita Rao', 'Kavya Nair', 'Meera Joshi']);
  const kavya = await as(newClient, 'kavya');
  expect(ok(await kavya.get(at('/tasks/options'))).assignees.map((a) => a.name)).toEqual(['Kavya Nair', 'Meera Joshi']);
  // A lead changes only the people on their own team; not another lead's team, nor the lead or department.
  expect((await neha.put(at(`/tasks/teams/${wardA.id}`), { name: 'Ward A', members: [] })).status).toBe(403);
  expect((await kavya.post(at('/tasks/departments'), { name: 'Physio' })).status).toBe(403);
  expect((await kavya.put(at(`/tasks/people/${staff.meera.id}`), { jobTitle: 'Boss' })).status).toBe(403);

  // A department-wide role: reception set to "To their department" covers Sunil (same department), not Kavya.
  ok(await own.put(at('/staff/roles/reception'), { settings: { 'tasks.assign': 'department' } }));
  const anita = await as(newClient, 'anita');
  expect(ok(await anita.get(at('/tasks/options'))).assignees.map((a) => a.name)).toEqual(['Anita Rao', 'Sunil Das']);
  ok(await anita.post(at('/tasks'), { assignees: [staff.sunil.id], title: 'Restock registration forms', priority: 'low' }), 201);
  expect(fieldsOf(await anita.post(at('/tasks'), { assignees: [staff.kavya.id], title: 'Restock gloves' })).assignees).toBe('Choose people you cover (your team or department)');
  ok(await own.post(at('/staff/roles/reception/reset')));

  // The Teams page: setup roles see every team, department and person; a lead only their own teams.
  const page = ok(await own.get(at('/tasks/teams')));
  expect(page.canManage).toBe(true);
  expect(page.teams.map((t) => [t.name, t.department, t.lead.name, t.members.map((m) => m.name)])).toEqual([
    ['Ward A', 'Nursing', 'Kavya Nair', ['Meera Joshi']],
    ['Neha’s chairside team', null, 'Neha Kulkarni', ['Anita Rao', 'Kavya Nair']],
  ]);
  expect(page.departments).toEqual([{ id: front.id, name: 'Front office', people: 2 }, { id: nursing.id, name: 'Nursing', people: 2 }]);
  expect(page.people.find((p) => p.id === staff.kavya.id)).toMatchObject({ jobTitle: 'Senior nurse', departmentId: nursing.id });
  expect(ok(await kavya.get(at('/tasks/teams'))).teams.map((t) => t.name)).toEqual(['Ward A']);

  // Categories: a department's own one; archived ones can't be chosen.
  const physio = ok(await own.post(at('/tasks/categories'), { name: 'Physio exercises', departmentId: nursing.id }), 201).category;
  ok(await own.put(at(`/tasks/categories/${physio.id}`), { name: 'Physio exercises', departmentId: nursing.id, archived: true }));
  expect(fieldsOf(await kavya.post(at('/tasks'), { assignees: [staff.meera.id], title: 'Help with exercises', categoryId: physio.id })).categoryId).toBe('Choose one of the clinic’s categories');

  // Filters: by department and team.
  ok(await kavya.post(at('/tasks'), { assignees: [staff.meera.id], title: 'Restock dressing trolley' }), 201);
  expect(ok(await own.get(at(`/tasks?tab=team&department=${nursing.id}`))).tasks.map((t) => t.title)).toContain('Restock dressing trolley');
  expect(ok(await own.get(at(`/tasks?tab=team&team=${wardA.id}`))).tasks.every((t) => [staff.kavya.id, staff.meera.id].includes(t.assignedTo.id))).toBe(true);
  expect(ok(await own.get(at(`/tasks?tab=team&department=${front.id}&priority=low`))).tasks.map((t) => t.title)).toEqual(['Restock registration forms']);
  expect(await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'team.created' AND target_id = $2`, [c.clinicId, wardA.id])).toMatchObject({ meta: { name: 'Ward A', lead: 'Kavya Nair', changed: ['Added Meera Joshi'] } });
});

test('repeating tasks are made once each, and can be changed, paused, resumed and ended; templates', async ({ newClient }) => {
  const neha = await as(newClient, 'neha');
  const kavya = await as(newClient, 'kavya');
  const opts = ok(await neha.get(at('/tasks/options')));
  const MED = opts.categories.find((x) => x.medication).id;
  const tomorrow = addDays(opts.today, 1);
  const base = {
    assignees: [staff.kavya.id], title: 'Give Amoxicillin 250 mg', categoryId: MED, patientId: patient.id,
    medication: { name: 'Amoxicillin', dose: '250 mg', route: 'By mouth', frequency: 'Twice a day' },
  };
  expect(fieldsOf(await neha.post(at('/tasks'), { ...base, schedule: { type: 'recurring', freq: 'weekly', weekdays: [], times: ['08:00'], startsOn: tomorrow } }))['schedule.weekdays']).toBe('Choose the days of the week');
  expect(fieldsOf(await neha.post(at('/tasks'), { ...base, schedule: { type: 'recurring', freq: 'daily', times: ['08:00'], startsOn: tomorrow, endsOn: opts.today } }))['schedule.endsOn']).toBe('The end date is before the start');

  const rule = { type: 'recurring', freq: 'daily', times: ['20:00', '08:00'], startsOn: tomorrow, endsOn: addDays(tomorrow, 2) };
  const made = ok(await neha.post(at('/tasks'), { ...base, schedule: rule, confirm: true }), 201);
  expect(made).toMatchObject({ created: 6, recurring: true, to: 'Kavya Nair' });
  const [sid] = made.schedules;
  let list = ok(await neha.get(at('/tasks/schedules')));
  const s = list.schedules.find((x) => x.id === sid);
  expect(s).toMatchObject({ status: 'active', can: { edit: true, pause: true, end: true }, assignedTo: { name: 'Kavya Nair' } });
  expect(s.rule).toMatch(/^Every day at 08:00 and 20:00 · from \d+ \w+ \d{4} to \d+ \w+ \d{4}$/);
  // Running the scheduler again makes nothing new.
  ok(await neha.post(at('/tasks/run-due')));
  ok(await neha.post(at('/tasks/run-due')));
  const count = async (status = `'open', 'in_progress'`) => (await one(`SELECT count(*)::int AS n FROM clinic_tasks WHERE schedule_id = $1 AND status IN (${status})`, [sid])).n;
  expect(await count()).toBe(6);
  const occurrence = ok(await kavya.get(at('/tasks?tab=mine'))).tasks.find((t) => t.schedule?.id === sid);
  expect(ok(await kavya.get(at(`/tasks/${occurrence.id}`))).schedule.rule).toBe(s.rule);
  // Kavya may see the schedule but not change it.
  expect(ok(await kavya.get(at('/tasks/schedules'))).schedules.find((x) => x.id === sid).can.edit).toBe(false);
  expect((await kavya.post(at(`/tasks/schedules/${sid}/status`), { status: 'paused' })).status).toBe(403);

  // Pause: future pending ones are cancelled; resume makes them again (once).
  expect(ok(await neha.post(at(`/tasks/schedules/${sid}/status`), { status: 'paused' }))).toMatchObject({ cancelled: 6 });
  expect(await count()).toBe(0);
  expect(ok(await neha.post(at(`/tasks/schedules/${sid}/status`), { status: 'active' }))).toMatchObject({ made: 6 });
  expect(await count()).toBe(6);
  expect(ok(await kavya.get(at('/notifications'))).items[0].title).toBe('Repeating task resumed: Give Amoxicillin 250 mg');

  // Change it to once a day at 09:00: the six become three.
  const upd = ok(await neha.put(at(`/tasks/schedules/${sid}`), { ...base, assignedTo: staff.kavya.id, schedule: { ...rule, times: ['09:00'] }, confirm: true }));
  expect(upd).toMatchObject({ made: 3, schedule: { times: ['09:00'] } });
  expect(await count()).toBe(3);
  expect(ok(await neha.post(at(`/tasks/schedules/${sid}/status`), { status: 'ended' }))).toMatchObject({ cancelled: 3 });
  expect((await neha.post(at(`/tasks/schedules/${sid}/status`), { status: 'active' })).status).toBe(409);
  list = ok(await neha.get(at('/tasks/schedules')));
  expect(list.schedules.find((x) => x.id === sid)).toMatchObject({ status: 'ended', can: { edit: false } });

  // Weekly and monthly rules.
  const weekly = ok(await neha.post(at('/tasks'), { assignees: [staff.kavya.id], title: 'Sterilise instruments', schedule: { type: 'recurring', freq: 'weekly', weekdays: [1, 4], times: [], startsOn: tomorrow }, confirm: true }), 201);
  expect(weekly.created).toBeGreaterThanOrEqual(4);
  expect(ok(await neha.get(at('/tasks/schedules'))).schedules.find((x) => x.id === weekly.schedules[0]).rule).toMatch(/^Every Mon, Thu \(by the end of the day\) · from /);

  // Templates: reusable, a medication one only from clinical roles.
  const tpl = ok(await neha.post(at('/tasks/templates'), { name: 'Paracetamol after food', title: 'Give Paracetamol 500 mg', categoryId: MED, priority: 'high', medication: { name: 'Paracetamol', dose: '500 mg', route: 'By mouth', frequency: '' }, remindMin: 15 }), 201).template;
  expect(fieldsOf(await neha.post(at('/tasks/templates'), { name: 'paracetamol after food', title: 'x y' })).name).toBe('There’s already a template with this name');
  expect(ok(await neha.get(at('/tasks/options'))).templates.map((t) => t.name)).toEqual(['Paracetamol after food']);
  expect(fieldsOf(await kavya.post(at('/tasks/templates'), { name: 'Antibiotic', title: 'Give antibiotic', categoryId: MED, medication: { name: 'Amoxicillin', dose: '250 mg', route: 'By mouth' } })).categoryId).toBe('Only roles that write clinical notes make medication templates');
  expect((await kavya.put(at(`/tasks/templates/${tpl.id}`), { name: 'Mine now', title: 'Give Paracetamol' })).status).toBe(403);
  ok(await neha.put(at(`/tasks/templates/${tpl.id}`), { name: 'Paracetamol after breakfast', title: 'Give Paracetamol 500 mg', categoryId: MED, priority: 'high', medication: { name: 'Paracetamol', dose: '500 mg', route: 'By mouth' } }));
  ok(await neha.del(at(`/tasks/templates/${tpl.id}`)));
  expect(ok(await neha.get(at('/tasks/templates'))).templates).toEqual([]);
});

test('the calendar, the overview of everyone’s workload, and reports', async ({ newClient }) => {
  const own = await owner(newClient);
  const neha = await as(newClient, 'neha');
  const opts = ok(await own.get(at('/tasks/options')));
  const tomorrow = addDays(opts.today, 1);

  const cal = ok(await neha.get(at(`/tasks/calendar?from=${opts.today}&to=${addDays(opts.today, 6)}`)));
  expect(cal.from).toBe(opts.today);
  expect(cal.tasks.length).toBeGreaterThan(0);
  expect(cal.tasks.every((t) => t.status !== 'cancelled')).toBe(true);
  expect(cal.tasks.every((t) => t.dueDate >= opts.today && t.dueDate <= addDays(opts.today, 6))).toBe(true);
  const kavyaOnly = ok(await neha.get(at(`/tasks/calendar?from=${tomorrow}&to=${tomorrow}&member=${staff.kavya.id}`)));
  expect(kavyaOnly.tasks.every((t) => t.assignedTo.id === staff.kavya.id)).toBe(true);

  const overview = ok(await own.get(at('/tasks/overview')));
  const kavyaLoad = overview.workload.find((w) => w.name === 'Kavya Nair');
  expect(kavyaLoad).toMatchObject({ jobTitle: 'Senior nurse', department: 'Nursing', availability: { state: expect.any(String) } });
  expect(kavyaLoad.pending + kavyaLoad.inProgress).toBeGreaterThan(0);
  expect(overview.departments.map((d) => d.name)).toEqual(['Nursing', 'No department']);
  expect(overview.departments[0].teams[0]).toMatchObject({ name: 'Ward A', lead: 'Kavya Nair', members: 1 });
  // Neha's overview: only the people she covers.
  expect(ok(await neha.get(at('/tasks/overview'))).workload.map((w) => w.name)).toEqual(['Anita Rao', 'Kavya Nair', 'Meera Joshi', 'Neha Kulkarni']);

  const rep = ok(await own.get(at(`/tasks/reports?from=${opts.today}&to=${addDays(opts.today, 3)}`)));
  expect(rep.total.tasks).toBeGreaterThan(0);
  const kavyaRow = rep.byPerson.find((r) => r.name === 'Kavya Nair');
  expect(kavyaRow).toMatchObject({ department: 'Nursing', done: 1, notDone: 1 });
  expect(rep.byDepartment.map((d) => d.name)).toContain('Nursing');
  expect(rep.exceptions).toContainEqual(expect.objectContaining({ title: 'Give Paracetamol 500 mg', reason: 'Patient refused: nausea.', patient: 'Ravi Kumar', medication: expect.objectContaining({ name: 'Paracetamol' }) }));
  expect(rep.overdue.map((o) => o.title)).toContain('Change wound dressing');
  expect(rep.activity.map((a) => a.what)).toEqual(expect.arrayContaining(['Gave', 'Completed', 'Couldn’t do', 'Reassigned']));
  const kavya = await as(newClient, 'kavya');
  expect(ok(await kavya.get(at('/tasks/reports'))).byPerson.map((r) => r.name).sort()).toEqual(['Kavya Nair', 'Meera Joshi']);
});
