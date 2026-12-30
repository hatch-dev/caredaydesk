// Bookings a change leaves out (A02.2, A03.5a–A03.7, A03.11): new hours, leave and holidays list the upcoming bookings
// that no longer fit (nothing is cancelled); deactivating a practitioner, or a role change that stops them being
// bookable, waits until each upcoming booking is moved to someone free then or cancelled; the owner hands the clinic to
// a manager; a suspended clinic signs its staff out and its booking page says so.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, makeBookable, publish } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Affected Dental', slug: 'qa-e2e-affected', ownerEmail: 'qa-affected-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const MOBILE = { mobile: '+91 98450 33333', mobileCountry: 'IN' };
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const todayIn = (tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const keyOf = (iso) => DAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()];
let adminSecret;
let c;
let svc;

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
  await removeClinics([C.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
  await publish(c);
});
test.afterAll(() => removeClinics([C.slug]));

async function signInOwner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}
async function invite(owner, body, password) {
  const res = await owner.post(at('/staff'), { ...MOBILE, ...body });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const id = res.json.staff.id;
  const { secret } = await acceptInvite(owner.ctx, id, password);
  return { id, secret };
}

test('a room out of service or removed lists the bookings that use it, up to the day it is back', async ({ newClient }) => {
  const owner = await signInOwner(newClient);
  const patient = (await owner.post(at('/patients'), { firstName: 'Ravi', lastName: 'Kumar', dateOfBirth: '1978-08-03', gender: 'Male', mobile: '98450 31009', email: 'p9845031009@example.test' })).json.patient;
  const room = (await owner.post(at('/rooms'), { name: 'Chair 9', kind: 'dental_chair' })).json.room;
  const book = async (date, time) => {
    const r = await owner.post(at('/appointments'), { patientId: patient.id, serviceId: svc.plain.id, date, time, notify: false });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    await q('UPDATE appointments SET resource_ids = $2 WHERE id = $1', [r.json.appointments[0].id, [room.id]]);
    return r.json.appointments[0].id;
  };
  const soon = await book(addDays(todayIn(), 2), '11:00');
  const later = await book(addDays(todayIn(), 9), '11:00');
  const out = await owner.put(at(`/rooms/${room.id}`), { name: 'Chair 9', kind: 'dental_chair', isActive: false, outUntil: addDays(todayIn(), 5) });
  expect(out.status, JSON.stringify(out.json)).toBe(200);
  expect(out.json.outside.map((a) => [a.id, a.patient])).toEqual([[soon, 'Ravi Kumar']]);
  const back = await owner.put(at(`/rooms/${room.id}`), { name: 'Chair 9', kind: 'dental_chair', isActive: true });
  expect(back.json.outside).toEqual([]);
  const removed = await owner.del(at(`/rooms/${room.id}`));
  expect(removed.json.outside.map((a) => a.id)).toEqual([soon, later]);
  expect((await one('SELECT status FROM appointments WHERE id = $1', [soon])).status).toBe('confirmed');
  await q("UPDATE appointments SET status = 'cancelled' WHERE id = ANY($1)", [[soon, later]]);
});

test('changes list or hold back the bookings they leave out; ownership moves to a manager; suspending signs staff out', async ({ newClient }) => {
  const owner = await signInOwner(newClient);
  const services = await q('SELECT id FROM clinic_services WHERE clinic_id = $1 AND is_active', [c.clinicId]);
  const neha = await invite(owner, {
    name: 'Neha Kulkarni', email: 'qa-affected-neha@example.test', role: 'practitioner',
    practitioner: { displayName: 'Dr. Neha Kulkarni', specialty: 'dental', qualifications: 'BDS', registrationNo: 'KA-DEN-1', languages: ['English'], serviceIds: services.map((s) => s.id), showOnline: true, choosableByName: true },
  }, 'Neha-Dental-2026');
  const patient = (await owner.post(at('/patients'), { firstName: 'Priya', lastName: 'Sharma', dateOfBirth: '1990-04-12', gender: 'Female', mobile: '98450 31001', email: 'p9845031001@example.test' })).json.patient;
  const day1 = addDays(todayIn(), 3);
  const day2 = addDays(todayIn(), 4);
  const book = async (date, time) => {
    const r = await owner.post(at('/appointments'), { patientId: patient.id, serviceId: svc.plain.id, practitionerId: neha.id, date, time });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.appointments[0].id;
  };
  const first = await book(day1, '09:00');
  const second = await book(day2, '10:00');

  await test.step('new weekly hours list the bookings outside them; nothing is cancelled', async () => {
    const week = Object.fromEntries(DAYS.map((d) => [d, d === keyOf(day1) ? [] : [{ from: '09:00', to: '18:00', roomId: null }]]));
    const saved = await owner.put(at(`/staff/${neha.id}/hours`), { schedule: week });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    expect(saved.json.outside.map((a) => [a.id, a.time, a.patient])).toEqual([[first, '09:00', 'Priya Sharma']]);
    expect((await owner.get(at(`/staff/${neha.id}/hours`))).json.outside.map((a) => a.id)).toEqual([first]);
    expect((await one('SELECT status FROM appointments WHERE id = $1', [first])).status).toBe('confirmed');
    const back = await owner.put(at(`/staff/${neha.id}/hours`), { schedule: Object.fromEntries(DAYS.map((d) => [d, [{ from: '09:00', to: '18:00', roomId: null }]])) });
    expect(back.json.outside).toEqual([]);
  });

  await test.step('a new holiday lists that day’s bookings; removing it clears the list', async () => {
    const added = await owner.post(at('/holidays'), { date: day2, name: 'Clinic event' });
    expect(added.status).toBe(201);
    expect(added.json.outside.map((a) => [a.id, a.practitioner])).toEqual([[second, 'Dr. Neha Kulkarni']]);
    const h = added.json.holidays.find((x) => x.date === day2);
    expect((await owner.req('DELETE', at(`/holidays/${h.id}`))).json.outside).toEqual([]);
  });

  await test.step('deactivating or a role change waits until each booking is moved or cancelled', async () => {
    const blocked = await owner.post(at(`/staff/${neha.id}/deactivate`), { reason: 'left' });
    expect(blocked.status).toBe(409);
    expect(blocked.error.code).toBe('HAS_APPOINTMENTS');
    const role = await owner.put(at(`/staff/${neha.id}/role`), { role: 'reception', keepProfile: false, reason: 'Moving to the desk' });
    expect(role.error.code).toBe('HAS_APPOINTMENTS');

    const list = (await owner.get(at(`/staff/${neha.id}/upcoming`))).json.appointments;
    expect(list.map((a) => [a.id, a.alternatives.map((p) => p.name)])).toEqual([[first, ['Dr. QA Owner']], [second, ['Dr. QA Owner']]]);
    const someoneElse = await owner.post(at(`/staff/${neha.id}/upcoming/${first}`), { action: 'move', to: neha.id });
    expect(someoneElse.error.fields.to).toBe('Choose a practitioner who offers this service');
    const moved = await owner.post(at(`/staff/${neha.id}/upcoming/${first}`), { action: 'move', to: c.ownerId });
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    expect(moved.json.done).toMatch(/^Moved Priya Sharma appointment on .+ to Dr\. QA Owner\.$/);
    expect(moved.json.appointments.map((a) => a.id)).toEqual([second]);
    expect((await one('SELECT practitioner_id, status FROM appointments WHERE id = $1', [first]))).toEqual({ practitioner_id: c.ownerId, status: 'confirmed' });
    const cancelled = await owner.post(at(`/staff/${neha.id}/upcoming/${second}`), { action: 'cancel' });
    expect(cancelled.json.appointments).toEqual([]);
    expect((await one('SELECT status, cancel_reason FROM appointments WHERE id = $1', [second]))).toEqual({ status: 'cancelled', cancel_reason: 'Practitioner unavailable' });
    expect((await one(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'appointment.reassigned' AND target_id = $1`, [first])).n).toBe(1);

    const done = await owner.post(at(`/staff/${neha.id}/deactivate`), { reason: 'left' });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
  });

  await test.step('the owner transfers ownership to a manager with 2-step sign-in, confirmed with their own code', async () => {
    const mgr = await invite(owner, { name: 'Ravi Menon', email: 'qa-affected-ravi@example.test', role: 'manager' }, 'Ravi-Manager-2026');
    const list = (await owner.get(at('/staff/transfer-ownership'))).json.managers;
    expect(list).toEqual([expect.objectContaining({ id: mgr.id, name: 'Ravi Menon', twoStep: true })]);
    expect((await owner.post(at('/staff/transfer-ownership'), { to: mgr.id, code: '000000' })).error.fields.code).toMatch(/didn't work/);
    const r = await owner.post(at('/staff/transfer-ownership'), { to: mgr.id, code: await freshClinicCode(c.secret, c.ownerId) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(await q('SELECT id, role FROM clinic_users WHERE id = ANY($1) ORDER BY role', [[mgr.id, c.ownerId]])).toEqual([
      { id: c.ownerId, role: 'manager' }, { id: mgr.id, role: 'owner' },
    ]);
    // Only the owner may: the old owner no longer is.
    expect((await owner.get(at('/staff/transfer-ownership'))).status).toBe(403);
  });

  await test.step('suspending the clinic signs its staff out; the booking page says online booking is paused', async () => {
    expect((await owner.get(at('/staff'))).status).toBe(200);
    const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
    try {
      expect((await admin.post(`/api/clinics/${c.clinicId}/suspend`, { reason: 'QA suspension test' })).status).toBe(200);
    } finally {
      await admin.dispose();
    }
    expect((await owner.get(at('/staff'))).status).toBe(401);
    const page = await (await newClient()).get(P(`/c/${C.slug}/services`));
    expect(page.error.message).toBe('QA Affected Dental has paused online booking. Call +91 80 4123 4510 to book or change an appointment.');
  });
});
