// Leave requests, through the API: a nurse applies (their role asks the practitioner they assist, then a manager), a
// practitioner approves and a manager settles it; a practitioner's request shows who else is off and the patients
// booked with them, is turned down with a reason, then approved, after which bookings are blocked and the ones booked
// are listed to move; allowances, overlaps, cancelling, the owner's own leave and the leave settings.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn, watchOutbox } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Leave Clinic', slug: 'qa-e2e-leave', ownerEmail: 'qa-leave-owner@example.test' };
const PASSWORD = 'Leave-Desk-2026!';
const MOBILE = { mobile: '+91 98450 12345', mobileCountry: 'IN' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const todayIn = (tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
let c;
let svc;

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  // Open every day, so each day of a range is a working day.
  svc = await makeBookable(c);
  await q('UPDATE clinic_subscriptions SET practitioner_seats = 4, staff_logins_included = 5 WHERE clinic_id = $1', [c.clinicId]);
});
test.afterAll(() => removeClinics([C.slug]));

async function signInAs(client, email, password, userId, secret) {
  expect((await client.post(at('/auth/login'), { email, password })).status).toBe(200);
  const res = await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, userId) });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return client;
}
async function staffMember(owner, newClient, body) {
  const res = await owner.post(at('/staff'), { ...MOBILE, ...body });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const id = res.json.staff.id;
  const { secret } = await acceptInvite(owner.ctx, id, PASSWORD);
  return { id, email: body.email, client: await signInAs(await newClient(), body.email, PASSWORD, id, secret) };
}
const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};

test('leave requests: practitioner then manager, checks before deciding, turned down, approved, blocked, cancelled', async ({ newClient }) => {
  const owner = await signInAs(await newClient(), C.ownerEmail, OWNER_PASSWORD, c.ownerId, c.secret);
  const neha = await staffMember(owner, newClient, {
    name: 'Neha Kulkarni', email: 'qa-leave-neha@example.test', role: 'practitioner',
    practitioner: { displayName: 'Dr. Neha Kulkarni', specialty: 'dental', qualifications: 'BDS', registrationNo: 'KA-DEN-2020-0202', languages: ['English'], serviceIds: [svc.plain.id], showOnline: true, choosableByName: true },
  });
  await q(`UPDATE clinic_users SET weekly_schedule = (SELECT opening_hours FROM clinics WHERE id = $2) WHERE id = $1`, [neha.id, c.clinicId]);
  const kavya = await staffMember(owner, newClient, { name: 'Kavya Nair', email: 'qa-leave-kavya@example.test', role: 'nurse' });
  const vikram = await staffMember(owner, newClient, { name: 'Vikram Shah', email: 'qa-leave-vikram@example.test', role: 'manager' });
  const anita = await staffMember(owner, newClient, { name: 'Anita Rao', email: 'qa-leave-anita@example.test', role: 'reception' });

  // Settings: three starter types; every role approved by a manager. The owner makes nurses ask the practitioner they assist first
  // and gives 3 days of annual leave.
  const first = ok(await owner.get(at('/leave')));
  expect(first.settings.types).toEqual([{ key: 'annual', name: 'Annual leave', days: 12, paid: true }, { key: 'sick', name: 'Sick leave', days: 6, paid: true }, { key: 'unpaid', name: 'Unpaid leave', days: null, paid: false }]);
  expect(first.settings.roles.map((r) => [r.key, r.levels])).toEqual([['manager', 1], ['practitioner', 1], ['reception', 1], ['nurse', 1], ['lab', 1], ['pharmacy', 1], ['finance', 1], ['hr', 1], ['staff', 1]]);
  expect((await vikram.client.put(at('/leave/settings'), { types: [{ name: '' , days: 1 }] })).json.error.fields['types.0.name']).toBe('Enter a name');
  const saved = ok(await owner.put(at('/leave/settings'), {
    types: [{ key: 'annual', name: 'Annual leave', days: 3 }, { key: 'sick', name: 'Sick leave', days: 6 }, { key: 'unpaid', name: 'Unpaid leave', days: null, paid: false }], levels: { nurse: 2 },
  }));
  expect(saved.changed).toEqual(['Annual leave: 3 days, paid', 'Nurse / assistant: the practitioner they assist, then whoever approves leave']);
  expect(ok(await anita.client.get(at('/leave'))).settings).toBeNull();

  const d1 = addDays(todayIn(), 10);
  const d3 = addDays(d1, 2);

  // Kavya (nurse) applies: it goes to the practitioners they assist (all of them; nobody ticked).
  const mail = watchOutbox();
  const applied = ok(await kavya.client.post(at('/leave'), { type: 'annual', startDate: d1, endDate: d3, note: 'Family wedding' }), 201);
  expect(applied.message).toBe('Leave requested. It’s waiting for the practitioner you assist.');
  expect(applied.request).toMatchObject({ status: 'pending', days: 3, levels: 2, type: { key: 'annual', name: 'Annual leave' }, can: { decide: false, cancel: true } });
  expect(applied.request.waitingFor).toMatch(/^Practitioner: /);
  expect(applied.request.waitingFor).toContain('Neha Kulkarni');
  expect(mail.to(neha.email).join('\n')).toContain('Leave request from Kavya Nair');
  // Checks on applying: overlap, allowance, the past, a type.
  expect((await kavya.client.post(at('/leave'), { type: 'sick', startDate: d3, endDate: d3 })).json.error.fields.startDate).toMatch(/^Overlaps .* \(leave waiting for approval\)$/);
  expect((await kavya.client.post(at('/leave'), { type: 'annual', startDate: addDays(d3, 5), endDate: addDays(d3, 5) })).json.error.fields.endDate)
    .toBe(`That’s 1 working day; 0 days of annual leave left ${addDays(d3, 5).slice(0, 4) === todayIn().slice(0, 4) ? 'this year' : `in ${addDays(d3, 5).slice(0, 4)}`} (3 waiting for approval)`);
  expect((await kavya.client.post(at('/leave'), { type: 'sick', startDate: addDays(todayIn(), -1), endDate: todayIn() })).json.error.fields.startDate).toBe('Start today or later');
  expect((await kavya.client.post(at('/leave'), { type: 'holiday', startDate: d1, endDate: d1 })).json.error.fields.type).toBe('Choose the type of leave');

  // Reception is neither.
  expect((await anita.client.post(at(`/leave/${applied.request.id}/approve`), {})).json.error.message).toBe('Waiting for the practitioner they assist, or someone who approves leave.');
  // Neha approves: it moves on to a manager.
  const forNeha = ok(await neha.client.get(at('/leave')));
  expect(forNeha.toApprove).toHaveLength(1);
  expect(forNeha.toApprove[0].checks).toMatchObject({ alsoOff: [], booked: { count: 0 }, balance: { key: 'annual', allowance: 3, taken: 0, waiting: 3, left: 0 } });
  expect(forNeha.offSoon.map((o) => [o.name, o.status])).toEqual([['Kavya Nair', 'pending']]);
  const byLead = ok(await neha.client.post(at(`/leave/${applied.request.id}/approve`), { note: 'Fine by me' }));
  expect(byLead).toMatchObject({ message: 'Approved. It now goes to whoever approves leave.', request: { status: 'pending', waitingFor: expect.stringContaining('Vikram Shah') }, outside: [] });
  expect(ok(await neha.client.get(at('/leave'))).toApprove).toEqual([]);
  // Vikram (manager) sees it in his alerts and settles it.
  expect(ok(await vikram.client.get(at('/notifications/all'))).items[0]).toMatchObject({ title: 'Kavya Nair asked for leave', path: 'hr/leave' });
  const mail2 = watchOutbox();
  const approved = ok(await vikram.client.post(at(`/leave/${applied.request.id}/approve`), {}));
  expect(approved).toMatchObject({ message: 'Approved Kavya Nair’s leave.'.replace('’', "'"), request: { status: 'approved' } });
  expect(mail2.to(kavya.email).join('\n')).toContain('Your leave is approved');
  const kavyaMine = ok(await kavya.client.get(at('/leave')));
  expect(kavyaMine.mine[0]).toMatchObject({ status: 'approved', approvals: [{ name: 'Neha Kulkarni', decision: 'approved', note: 'Fine by me' }, { name: 'Vikram Shah', decision: 'approved' }] });
  // It counts against the allowance of the year it falls in (the approver saw that balance above).
  expect(await one('SELECT status, days, leave_type FROM clinic_staff_leave WHERE id = $1', [applied.request.id])).toEqual({ status: 'approved', days: 3, leave_type: 'annual' });

  // Neha (practitioner, a manager approves) has a patient booked on d1.
  const patient = ok(await owner.post(at('/patients'), { firstName: 'Ravi', lastName: 'Kumar', dateOfBirth: '1978-08-03', gender: 'Male', mobile: '98450 81001', email: 'p9845081001@example.test' }), 201).patient;
  const booked = ok(await owner.post(at('/appointments'), { patientId: patient.id, serviceId: svc.plain.id, practitionerId: neha.id, date: d1, time: '11:00', notify: false }), 201).appointments[0];
  // Their own hours page doesn't add leave for themselves: they apply.
  expect((await neha.client.post(at(`/staff/${neha.id}/leave`), { kind: 'leave', startDate: d1, endDate: d1 })).json.error.message).toBe('Ask for leave in HR: it goes to whoever approves it.');
  const sick = ok(await neha.client.post(at('/leave'), { type: 'sick', startDate: d1, endDate: d1 }), 201);
  expect(sick).toMatchObject({ message: 'Leave requested. It’s waiting for approval.', request: { levels: 1, waitingFor: expect.stringContaining('Vikram Shah') } });
  // Pending leave doesn't block bookings, and isn't on their hours page yet.
  expect(ok(await neha.client.get(at(`/staff/${neha.id}/hours`))).leave).toEqual([]);
  const check = ok(await vikram.client.get(at('/leave'))).toApprove.find((r) => r.id === sick.request.id);
  expect(check.checks.alsoOff).toEqual([{ name: 'Kavya Nair', startDate: d1, endDate: d3, status: 'approved' }]);
  expect(check.checks.booked).toMatchObject({ count: 1, first: [{ patient: 'Ravi Kumar' }] });
  expect(check.checks.booked.first[0].when).toMatch(/11:00$/);

  // Turned down: a reason is needed.
  expect((await vikram.client.post(at(`/leave/${sick.request.id}/reject`), {})).json.error.fields.note).toBe('Say why, so they can plan around it');
  ok(await vikram.client.post(at(`/leave/${sick.request.id}/reject`), { note: 'Kavya is off that week' }));
  expect(ok(await neha.client.get(at('/leave'))).mine[0]).toMatchObject({ status: 'rejected', approvals: [{ name: 'Vikram Shah', decision: 'rejected', note: 'Kavya is off that week' }] });
  expect(ok(await neha.client.get(at(`/staff/${neha.id}/hours`))).leave).toEqual([]);

  // Asked again and approved by the owner: the booking on d1 is listed to move.
  const again = ok(await neha.client.post(at('/leave'), { type: 'annual', startDate: d1, endDate: d1 }), 201);
  const done = ok(await owner.post(at(`/leave/${again.request.id}/approve`), {}));
  expect(done.request.status).toBe('approved');
  expect(done.outside.map((a) => [a.id, a.patient])).toEqual([[booked.id, 'Ravi Kumar']]);
  expect((await owner.post(at('/appointments'), { patientId: patient.id, serviceId: svc.plain.id, practitionerId: neha.id, date: d1, time: '15:00', notify: false })).status).not.toBe(201);
  // Decided requests can't be decided again; Neha can't decide their own.
  expect((await owner.post(at(`/leave/${again.request.id}/approve`), {})).json.error.message).toBe('This request was already decided.');

  // Neha cancels it: d1 is bookable again.
  expect(ok(await neha.client.post(at(`/leave/${again.request.id}/cancel`)))).toEqual({ message: 'Leave cancelled. Those days are bookable again.' });
  ok(await owner.post(at('/appointments'), { patientId: patient.id, serviceId: svc.plain.id, practitionerId: neha.id, date: d1, time: '15:00', notify: false }), 201);
  // Someone else can't cancel Kavya's leave; a manager can.
  expect((await anita.client.post(at(`/leave/${applied.request.id}/cancel`))).status).toBe(403);

  // The owner's own leave is added at once.
  expect(ok(await owner.post(at('/leave'), { type: 'unpaid', startDate: addDays(d3, 5), endDate: addDays(d3, 6) }), 201)).toMatchObject({ message: 'Leave added.', request: { status: 'approved', days: 2 } });
  // Vikram sees who is off in the next 30 days.
  expect(ok(await vikram.client.get(at('/leave'))).offSoon.map((o) => o.name)).toEqual(['Kavya Nair', 'Dr QA Owner']);

  const actions = (await q(`SELECT action FROM audit_log WHERE clinic_id = $1 AND action LIKE 'leave.%' ORDER BY id`, [c.clinicId])).map((r) => r.action);
  expect(actions).toEqual(['leave.requested', 'leave.approved_by_lead', 'leave.approved', 'leave.requested', 'leave.rejected', 'leave.requested', 'leave.approved', 'leave.cancelled', 'leave.requested']);
  expect(await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'leave.rejected'`, [c.clinicId])).toMatchObject({ meta: { person: 'Neha Kulkarni', note: 'Kavya is off that week' } });
});
