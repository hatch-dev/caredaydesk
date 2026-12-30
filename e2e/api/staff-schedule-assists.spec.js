// Staff & roles gaps the other files don't reach: a practitioner keeps their own hours and leave without Staff & roles
// access (and nobody else's), and who a nurse assists decides whose patients and appointments they see. No one
// ticked means they assist every practitioner, as the invite screen says.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';

freshApiServerPerFile();

// Free plan: 2 practitioner seats (the owner and Neha) and 1 staff login (the nurse).
const C = { name: 'QA Staff Scope', slug: 'qa-e2e-staff-scope', ownerEmail: 'qa-scope-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const PASSWORD = 'Scope-Desk-2026!';
const MOBILE = { mobile: '+91 98450 12345', mobileCountry: 'IN' };
const HOURS = { mon: [{ from: '09:00', to: '13:00' }], tue: [{ from: '09:00', to: '13:00' }], wed: [{ from: '09:00', to: '13:00' }], thu: [{ from: '09:00', to: '13:00' }], fri: [{ from: '09:00', to: '13:00' }], sat: [], sun: [] };
let adminSecret;
let c;

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await removeClinics([C.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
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
const signInOwner = (client) => signInAs(client, C.ownerEmail, OWNER_PASSWORD, c.ownerId, c.secret);

/** Invites someone, accepts the invite as them and returns their id and a signed-in client. */
async function join(owner, newClient, body) {
  const res = await owner.post(at('/staff'), { ...MOBILE, ...body });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const id = res.json.staff.id;
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, id, PASSWORD);
  await signInAs(client, body.email, PASSWORD, id, secret);
  return { id, client };
}

async function addNeha(owner, newClient) {
  const services = await q(`SELECT id FROM clinic_services WHERE clinic_id = $1 AND specialty = 'dental' ORDER BY created_at, name`, [c.clinicId]);
  return join(owner, newClient, {
    name: 'Neha Kulkarni', email: 'qa-scope-neha@example.test', role: 'practitioner',
    practitioner: { displayName: 'Dr. Neha Kulkarni', specialty: 'dental', qualifications: 'BDS', registrationNo: 'KA-1', languages: ['English'], serviceIds: services.slice(0, 2).map((s) => s.id), showOnline: true, choosableByName: true },
  });
}

/** A Monday at least two weeks ahead, in the clinic's calendar. */
async function mondayAhead(owner, id) {
  const { today } = (await owner.get(at(`/staff/${id}/hours`))).json;
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 14 + ((8 - d.getUTCDay()) % 7));
  return d.toISOString().slice(0, 10);
}

test('a practitioner keeps their own hours and leave; Staff & roles and other people stay closed', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  expect((await owner.req('PUT', at('/hours'), { body: { hours: HOURS } })).status).toBe(200);
  const { id: nehaId, client: neha } = await addNeha(owner, newClient);

  // Staff & roles itself, their own staff page, and anyone else's schedule: refused.
  expect((await neha.get(at('/staff'))).status).toBe(403);
  expect((await neha.get(at('/staff/roles'))).status).toBe(403);
  expect((await neha.get(at(`/staff/${nehaId}`))).status).toBe(403);
  expect((await neha.put(at(`/staff/${nehaId}/profile`), { displayName: 'Dr. N' })).status).toBe(403);
  expect((await neha.get(at(`/staff/${c.ownerId}/hours`))).status).toBe(403);
  expect((await neha.put(at(`/staff/${c.ownerId}/hours`), { schedule: HOURS })).status).toBe(403);
  const monday = await mondayAhead(owner, nehaId);
  expect((await neha.post(at(`/staff/${c.ownerId}/leave`), { kind: 'leave', startDate: monday, endDate: monday })).status).toBe(403);

  // Their own hours: read, checked against the clinic's hours, saved.
  const page = await neha.get(at(`/staff/${nehaId}/hours`));
  expect(page.status).toBe(200);
  expect(page.json.practitioner).toMatchObject({ displayName: 'Dr. Neha Kulkarni', schedule: null });
  const outside = await neha.put(at(`/staff/${nehaId}/hours`), { schedule: { ...HOURS, mon: [{ from: '14:00', to: '16:00' }] } });
  expect(outside.error.fields.mon).toBe('Monday: 14:00–16:00 is outside clinic hours (09:00–13:00)');
  const saved = await neha.put(at(`/staff/${nehaId}/hours`), { schedule: HOURS });
  expect(saved.status, JSON.stringify(saved.json)).toBe(200);
  expect(saved.json.changed).toHaveLength(7);
  expect((await owner.get(at(`/staff/${nehaId}`))).json.staff.practitioner).toMatchObject({ hoursSet: true, workDays: 'Mon–Fri' });

  // Their own changed hours: they add, change and remove them. Their leave is a request in HR (hr-time.spec.js); where the
  // clinic has the HR portal off they add it here, and a request never decided neither shows nor stands in the way.
  expect((await neha.post(at(`/staff/${nehaId}/leave`), { kind: 'leave', startDate: monday, endDate: monday })).json.error.code).toBe('APPLY_FOR_LEAVE');
  expect((await owner.put(at('/modules'), { hr: false })).status).toBe(200);
  await q(`INSERT INTO clinic_staff_leave (clinic_id, clinic_user_id, start_date, end_date, kind, status, levels) VALUES ($1, $2, $3, $3, 'leave', 'pending', 1)`, [c.clinicId, nehaId, monday]);
  const off = await neha.post(at(`/staff/${nehaId}/leave`), { kind: 'leave', startDate: monday, endDate: monday });
  expect(off.status, JSON.stringify(off.json)).toBe(201);
  expect(off.json.leave).toEqual([{ id: off.json.id, startDate: monday, endDate: monday, kind: 'leave', sessions: [], note: '' }]);
  expect((await neha.req('DELETE', at(`/staff/${nehaId}/leave/${off.json.id}`))).json.leave).toEqual([]);
  expect((await owner.put(at('/modules'), { hr: true })).status).toBe(200);
  const short = [{ from: '09:00', to: '11:00' }];
  const added = await neha.post(at(`/staff/${nehaId}/leave`), { kind: 'hours', startDate: monday, endDate: monday, sessions: short, note: 'Conference' });
  expect(added.status, JSON.stringify(added.json)).toBe(201);
  expect(added.json.leave).toEqual([{ id: added.json.id, startDate: monday, endDate: monday, kind: 'hours', sessions: short, note: 'Conference' }]);
  const tuesday = new Date(Date.parse(`${monday}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const moved = await neha.put(at(`/staff/${nehaId}/leave/${added.json.id}`), { kind: 'hours', startDate: monday, endDate: tuesday, sessions: short });
  expect(moved.json.leave[0]).toMatchObject({ startDate: monday, endDate: tuesday });
  expect((await owner.get(at(`/staff/${nehaId}`))).json.staff.practitioner.leave, 'the owner sees what they added').toHaveLength(1);
  expect((await neha.req('DELETE', at(`/staff/${nehaId}/leave/${added.json.id}`))).json.leave).toEqual([]);

  // The booking preview for their own times works too.
  const [svc] = (await neha.get(at(`/staff/${nehaId}/hours`))).json.services;
  const slots = await neha.get(at(`/staff/${nehaId}/slots?serviceId=${svc.id}&date=${monday}`));
  expect(slots.status, JSON.stringify(slots.json)).toBe(200);
  expect(slots.json.times.length).toBeGreaterThan(0);

  // Someone who isn't a practitioner has no hours of their own to keep.
  const { id: nurseId, client: nurse } = await join(owner, newClient, { name: 'QA Nurse', email: 'qa-scope-nurse@example.test', role: 'nurse' });
  expect((await nurse.get(at(`/staff/${nurseId}/hours`))).status).toBe(403);

  // The changes are in the audit trail under Neha's name.
  const audit = await q(`SELECT action FROM audit_log WHERE clinic_id = $1 AND actor_id = $2 ORDER BY created_at`, [c.clinicId, nehaId]);
  expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['staff.leave_added']));
});

test('who a nurse assists: no one ticked means every practitioner; ticked ones limit what they see', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  await makeBookable(c);
  const { id: nehaId } = await addNeha(owner, newClient);
  const { id: nurseId, client: nurse } = await join(owner, newClient, { name: 'QA Nurse', email: 'qa-scope-nurse@example.test', role: 'nurse', assists: [] });

  // One patient booked with the owner, one with Neha.
  const [svc] = await q(`SELECT id FROM clinic_services WHERE clinic_id = $1 AND specialty = 'dental' AND is_active ORDER BY created_at LIMIT 1`, [c.clinicId]);
  const book = async (firstName, mobile, practitionerId) => {
    const p = await owner.post(at('/patients'), { firstName, lastName: 'Rao', dateOfBirth: '1990-04-12', gender: 'Female', mobile, email: `p${mobile.replace(/\D/g, '')}@example.test` });
    expect(p.status, JSON.stringify(p.json)).toBe(201);
    const a = await owner.post(at('/appointments'), { patientId: p.json.patient.id, serviceId: svc.id, mode: 'walk_in' });
    expect(a.status, JSON.stringify(a.json)).toBe(201);
    await q('UPDATE appointments SET practitioner_id = $2 WHERE id = $1', [a.json.appointments[0].id, practitionerId]);
    return p.json.patient.id;
  };
  const ownerPatient = await book('Asha', '98450 41001', c.ownerId);
  const nehaPatient = await book('Bina', '98450 41002', nehaId);
  const seen = async () => (await nurse.get(at('/patients'))).json.patients.map((p) => p.name).sort();

  // Nobody ticked: both patients, and both records open.
  expect((await owner.get(at(`/staff/${nurseId}`))).json.staff.assists).toEqual([]);
  expect(await seen()).toEqual(['Asha Rao', 'Bina Rao']);
  expect((await nurse.get(at(`/patients/${ownerPatient}`))).status).toBe(200);
  expect((await nurse.get(at(`/patients/${nehaPatient}`))).status).toBe(200);

  // Only Neha ticked: Neha's patient only.
  const save = (body) => owner.put(at(`/staff/${nurseId}/assists`), body);
  expect((await save({ assists: [nehaId] })).json).toEqual({ changed: ['Practitioners they assist'] });
  expect((await save({ assists: [nehaId] })).json, 'the same list again changes nothing').toEqual({ changed: [] });
  expect((await owner.get(at(`/staff/${nurseId}`))).json.staff.assists).toEqual([{ id: nehaId, name: 'Neha Kulkarni', status: 'active' }]);
  expect(await seen()).toEqual(['Bina Rao']);
  expect((await nurse.get(at(`/patients/${ownerPatient}`))).status).toBe(404);

  // Only the owner ticked: the other way round.
  await save({ assists: [c.ownerId] });
  expect(await seen()).toEqual(['Asha Rao']);

  // Back to nobody: everyone again.
  expect((await save({ assists: [] })).json.changed).toEqual(['Practitioners they assist']);
  expect(await seen()).toEqual(['Asha Rao', 'Bina Rao']);

  // Checks: only this clinic's practitioners, only for nurses, only by someone with Staff & roles.
  expect((await save({ assists: [nurseId] })).error.fields.assists).toBe('Choose practitioners of this clinic. Reload the page if the list changed.');
  expect((await save({ assists: ['00000000-0000-4000-8000-000000000000'] })).error.fields.assists).toMatch(/^Choose practitioners of this clinic/);
  const notNurse = await owner.put(at(`/staff/${nehaId}/assists`), { assists: [] });
  expect(notNurse.status).toBe(409);
  expect(notNurse.error.code).toBe('NOT_NURSE');
  expect((await nurse.put(at(`/staff/${nurseId}/assists`), { assists: [nehaId] })).status).toBe(403);
});
