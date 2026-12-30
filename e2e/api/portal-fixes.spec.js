// Things that used to go wrong between the portals: today's visit staying on My bookings once it has started, a
// booking moved without losing what the patient wrote, a password change signing out other devices, the sign-in email
// needing the password, a no-show undone the same day, the day opened again, and alerts from the registration link.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, PATIENT_PASSWORD, freeTime, hold, makeBookable, publish, removePatients, signInPatient } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Fixes Dental', slug: 'qa-e2e-fixes', ownerEmail: 'qa-fixes-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const MOBILE = '+91 98450 13001';
const TYPED = '98450 13001';
let c;
let svc;

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
  await publish(c);
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
});

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}
async function book(patient, extra = {}) {
  const slot = await freeTime(patient, C.slug, svc.plain.id);
  const h = await hold(patient, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...slot });
  const r = await patient.post(P(`/holds/${h.hold.id}/details`), {
    agree: true, details: { name: 'Priya Sharma', dateOfBirth: '1990-05-14', gender: 'Female', mobile: TYPED, allergies: 'Penicillin', conditions: 'Asthma' }, reason: 'Sensitivity', ...extra,
  }, { headers: h.headers });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return h.hold.id;
}

test('my bookings and rescheduling: today stays under Upcoming, and nothing the patient wrote is lost when the desk moves it', async ({ newClient }) => {
  const desk = await owner(newClient);
  const priya = await newClient();
  await signInPatient(priya, TYPED);
  const id = await book(priya);

  // The desk moves it: reason, allergies and the desk's note go along.
  await desk.put(at(`/appointments/${id}/note`), { note: 'Nervous' });
  const to = await freeTime(priya, C.slug, svc.plain.id, { n: 4 });
  const moved = await desk.post(at('/appointments'), { rescheduleOf: id, patientId: (await one('SELECT patient_id FROM appointments WHERE id = $1', [id])).patient_id, serviceId: svc.plain.id, practitionerId: c.ownerId, date: to.date, time: to.time, rescheduleReason: 'Patient asked' });
  expect(moved.status, JSON.stringify(moved.json)).toBe(201);
  const next = await one(`SELECT id, reason, intake, status FROM appointments WHERE clinic_id = $1 AND status = 'confirmed'`, [c.clinicId]);
  expect(next).toMatchObject({ reason: 'Sensitivity', intake: { allergies: 'Penicillin', conditions: 'Asthma' } });

  // Started a few minutes ago, today: still under Upcoming, no longer to cancel or move online.
  await q(`UPDATE appointments SET starts_at = now() - interval '2 minutes', ends_at = now() + interval '28 minutes', busy_until = now() + interval '28 minutes' WHERE id = $1`, [next.id]);
  const list = (await priya.get(P('/bookings'))).json;
  expect(list.upcoming.map((b) => [b.id, b.isToday, b.canCancel, b.canReschedule])).toEqual([[next.id, true, false, false]]);
  await desk.post(at(`/appointments/${next.id}/status`), { action: 'check_in' });
  expect((await priya.get(P('/bookings'))).json.upcoming).toHaveLength(1);
});

test('sign-in: changing the password signs out other devices, and a new sign-in email needs the password', async ({ newClient }) => {
  const [phone, laptop] = [await newClient(), await newClient()];
  const email = await signInPatient(phone, TYPED);
  await signInPatient(laptop, TYPED);
  expect((await phone.put(P('/me/password'), { current: PATIENT_PASSWORD, password: 'Priya#Next2026' })).status).toBe(200);
  expect((await phone.get(P('/me'))).json.signedIn).toBe(true);
  expect((await laptop.get(P('/me'))).json.signedIn).toBe(false);

  const me = { name: 'Priya Sharma', dateOfBirth: '1990-05-14', gender: 'Female' };
  expect((await phone.put(P('/me'), { ...me, email: 'priya.new@example.test' })).error.fields).toEqual({ currentPassword: 'Enter your password to change your email' });
  expect((await phone.put(P('/me'), { ...me, email: 'priya.new@example.test', currentPassword: 'wrong-one' })).error.fields).toEqual({ currentPassword: 'That isn’t your password' });
  expect((await one('SELECT email FROM patient_accounts WHERE mobile = $1', [MOBILE])).email).toBe(email);
  expect((await phone.put(P('/me'), { ...me, email: 'priya.new@example.test', currentPassword: 'Priya#Next2026' })).status).toBe(200);
  expect((await one('SELECT email FROM patient_accounts WHERE mobile = $1', [MOBILE])).email).toBe('priya.new@example.test');
  await q('UPDATE patient_accounts SET email = $2 WHERE mobile = $1', [MOBILE, email]);
});

test('the desk: a no-show undone the same day, and today opened again after closing it by mistake', async ({ newClient }) => {
  const desk = await owner(newClient);
  const p = await desk.post(at('/patients'), { name: 'Ravi Kumar', dateOfBirth: '1985-02-02', gender: 'Male', mobile: '98450 13055', email: 'p9845013055@example.test' });
  const w = await desk.post(at('/appointments'), { patientId: p.json.patient.id, serviceId: svc.plain.id, mode: 'walk_in' });
  const id = w.json.appointments[0].id;
  await q(`UPDATE appointments SET status = 'no_show', arrived_at = NULL WHERE id = $1`, [id]);
  expect((await desk.get(at('/today'))).json.queue.find((a) => a.id === id).actions).toContain('undo_no_show');
  expect((await desk.post(at(`/appointments/${id}/status`), { action: 'undo_no_show' })).json.status).toBe('confirmed');
  await q(`UPDATE appointments SET status = 'no_show', starts_at = starts_at - interval '2 days', ends_at = ends_at - interval '2 days', busy_until = busy_until - interval '2 days' WHERE id = $1`, [id]);
  expect((await desk.post(at(`/appointments/${id}/status`), { action: 'undo_no_show' })).status).toBe(409);

  const day = (await desk.get(at('/collections'))).json.date;
  expect((await desk.post(at('/collections/reopen'), { reason: 'Closed too early' })).json.error.code).toBe('NOT_CLOSED');
  expect((await desk.post(at('/collections/close'), { date: day, cashCounted: 0 })).status).toBe(200);
  expect((await desk.post(at('/collections/reopen'), {})).json.error.fields).toEqual({ reason: 'Write why the day is opened again' });
  expect((await desk.post(at('/collections/reopen'), { reason: 'Closed too early' })).status).toBe(200);
  expect((await one('SELECT count(*)::int AS n FROM clinic_day_closes WHERE clinic_id = $1', [c.clinicId])).n).toBe(0);
});

test('a mobile another patient of the clinic has can’t be booked with, nor put on a profile; nobody is named', async ({ newClient }) => {
  const desk = await owner(newClient);
  expect((await desk.post(at('/patients'), { name: 'Nisha Rao', dateOfBirth: '1991-01-01', gender: 'Female', mobile: '98450 13088', email: 'p9845013088@example.test' })).status).toBe(201);
  const priya = await newClient();
  await signInPatient(priya, TYPED);
  const details = { name: 'Priya Sharma', dateOfBirth: '1990-05-14', gender: 'Female', mobile: '+919845013088' };
  const slot = await freeTime(priya, C.slug, svc.plain.id);
  const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...slot });
  const send = (body) => priya.post(P(`/holds/${h.hold.id}/details`), { agree: true, reason: 'Check-up', ...body }, { headers: h.headers });
  const refused = await send({ details });
  expect(refused.status).toBe(422);
  expect(Object.keys(refused.json.error.fields)).toEqual(['mobile']);
  expect(refused.json.error.fields.mobile).toMatch(/^We can’t use this number\. Use another one, or call the clinic/);
  expect(JSON.stringify(refused.json)).not.toContain('Nisha');
  // Their own number is fine, also for a family member on the same account.
  expect((await send({ newMember: { ...details, name: 'Aarav Sharma', dateOfBirth: '2018-03-03', gender: 'Male', relation: 'child', mobile: TYPED } })).status).toBe(200);
  await book(priya);
  expect((await priya.put(P('/me'), details)).error.fields.mobile).toMatch(/^We can’t use this number/);
  expect((await priya.put(P('/me'), { ...details, mobile: TYPED })).status).toBe(200);
});

test('the registration link: a known patient’s new allergies reach the record, one alert each, without repeats', async ({ newClient }) => {
  const desk = await owner(newClient);
  const p = await desk.post(at('/patients'), { name: 'Meera Rao', dateOfBirth: '1988-08-08', gender: 'Female', mobile: '98450 13077', email: 'p9845013077@example.test', alerts: [{ kind: 'allergy', text: 'Penicillin' }] });
  expect(p.status, JSON.stringify(p.json)).toBe(201);
  const link = (await desk.post(at('/self-registrations'), { to: 'meera.rao@example.test' })).json.link;
  const guest = await newClient();
  const r = await guest.post(P(`/register/${link.match(/register\/([A-Za-z0-9_-]+)/)[1]}`), {
    firstName: 'Meera', lastName: 'Rao', dateOfBirth: '1988-08-08', gender: 'Female', mobile: '98450 13077', email: 'meera.rao@example.test', allergies: 'penicillin, Latex', privacyAccepted: true,
  });
  expect(r.json, JSON.stringify(r.json)).toMatchObject({ ok: true, matched: true });
  const { alerts } = await one('SELECT alerts FROM clinic_patients WHERE clinic_id = $1 AND patient_id = $2', [c.clinicId, p.json.patient.id]);
  expect(alerts.map((a) => a.text)).toEqual(['Penicillin', 'Latex']);
});
