// The waiting list for people without an account and for family members (PB-13), closing a patient account once every
// clinic has answered (PP-13), the full data download (PP-12), the guardian rule for minors (PP-10), the owner's own
// change of specialties (CS-34), and moving a booking of two services to a colleague (ST-09).
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, PATIENT_PASSWORD, freeTime, hold, makeBookable, publish, removePatients, signInPatient, testEmailOf } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Waiting Dental', slug: 'qa-e2e-waiting', ownerEmail: 'qa-waiting-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const MOBILES = ['+91 98450 41001', '+91 98450 41002', '+91 98450 41003'];
const GUEST = { name: 'Guest Waiting', mobile: '98450 41009' };
const self = (name) => ({ name, dateOfBirth: '1988-02-02', gender: 'Male' });
let c;
let svc;
let owner;

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
  await publish(c);
  owner = await AdminClient.create(E2E.apiUrl);
  expect((await owner.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await owner.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
});
test.afterAll(async () => {
  await owner?.dispose();
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
});

async function patient(newClient, mobile, name) {
  const client = await newClient();
  await signInPatient(client, mobile.replace('+91 ', ''));
  const r = await client.put(P('/me'), self(name));
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return client;
}
async function book(client, slot, name) {
  const h = await hold(client, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...slot });
  const r = await client.post(P(`/holds/${h.hold.id}/details`), { agree: true, details: self(name) }, { headers: h.headers });
  expect(r.json.next, JSON.stringify(r.json)).toBe('confirmed');
  return h.hold.id;
}

test('someone without an account, and a family member, can wait; a freed time reaches both', async ({ newClient }) => {
  const priya = await patient(newClient, MOBILES[0], 'Priya Sharma');
  const slot = await freeTime(priya, C.slug, svc.plain.id);
  const id = await book(priya, slot, 'Priya Sharma');

  const guest = await newClient();
  const join = (client, body = {}) => client.post(P(`/c/${C.slug}/waitlist`), { serviceId: svc.plain.id, ...body });
  const bad = await join(guest);
  expect(bad.status).toBe(422);
  expect(Object.keys(bad.error.fields).sort()).toEqual(['mobile', 'name']);
  // Asked twice: on the list once, and the answer doesn't tell whose number is already waiting.
  for (let i = 0; i < 2; i++) expect((await join(guest, GUEST)).json).toEqual({ already: false });

  const ravi = await patient(newClient, MOBILES[1], 'Ravi Kumar');
  const child = (await ravi.post(P('/me/family'), { ...self('Asha Kumar'), dateOfBirth: '2018-01-01', gender: 'Female', relation: 'child' })).json.person;
  expect((await join(ravi, { patientId: child.id })).status).toBe(201);
  expect((await join(ravi, { patientId: '00000000-0000-4000-8000-000000000000' })).status).toBe(422);

  const list = async () => (await owner.get(at('/today'))).json.waitlist.map((w) => [w.patient, w.mobile, !!w.offer]);
  // A child on their parent's account has no number of their own: the desk sees the parent's, to call.
  expect(await list()).toEqual([['Guest Waiting', '+91 98450 41009', false], ['Asha Kumar', MOBILES[1], false]]);

  expect((await priya.post(P(`/bookings/${id}/cancel`), { reason: 'Feeling better' })).status).toBe(200);
  expect((await list()).map((w) => w[2])).toEqual([true, true]);
  const sent = await one(`SELECT body FROM message_log WHERE clinic_id = $1 AND template = 'waitlist_offer' AND recipient = '+91 98450 41009'`, [c.clinicId]);
  expect(sent.body).toContain(`/book/${C.slug}/${svc.plain.id}/time?with=${c.ownerId}`);

  // The guest comes in by phone: once registered and booked, they are off the list; Asha stays on it.
  const reg = await owner.post(at('/patients'), { firstName: 'Guest', lastName: 'Waiting', dateOfBirth: '1980-01-01', gender: 'Female', mobile: GUEST.mobile, email: 'qa-guest-waiting@example.test' });
  expect(reg.status, JSON.stringify(reg.json)).toBe(201);
  const done = await owner.post(at('/appointments'), { patientId: reg.json.patient.id, serviceId: svc.plain.id, practitionerId: c.ownerId, ...slot, notify: false });
  expect(done.status, JSON.stringify(done.json)).toBe(201);
  expect((await list()).map((w) => w[0])).toEqual(['Asha Kumar']);
});

test('the download has everything; a closed account can’t sign in, and the clinic keeps the patient', async ({ newClient }) => {
  const sita = await patient(newClient, MOBILES[2], 'Sita Rao');
  await book(sita, await freeTime(sita, C.slug, svc.plain.id, { n: 3 }), 'Sita Rao');
  const data = (await sita.get(P('/me/export'))).json;
  expect(Object.keys(data)).toEqual(expect.arrayContaining(['people', 'bookings', 'payments', 'consents', 'forms', 'invoices', 'treatmentPlans', 'documents', 'visits']));
  expect(data.bookings).toHaveLength(1);

  expect((await sita.post(P('/me/close'))).json).toEqual({ ok: true, closed: false });
  const account = await one('SELECT id FROM patient_accounts WHERE mobile = $1', [MOBILES[2]]);
  const r = await owner.post(at(`/audit/requests/${account.id}/handle`), { note: 'Portal closed; records kept for the retention period' });
  expect(r.json, JSON.stringify(r.json)).toEqual({ ok: true, closed: true });

  expect((await sita.get(P('/bookings'))).status).toBe(401);
  const email = testEmailOf(MOBILES[2]);
  expect((await sita.post(P('/auth/login'), { email, password: PATIENT_PASSWORD })).status).toBe(401);
  const row = await one('SELECT p.name, p.mobile, p.email, a.email AS login, a.closed_at FROM patients p JOIN patient_accounts a ON a.id = p.account_id WHERE a.id = $1', [account.id]);
  expect(row).toEqual(expect.objectContaining({ name: 'Sita Rao', mobile: MOBILES[2], email, login: null }));
  expect(row.closed_at).not.toBeNull();
  const request = (await owner.get(at("/audit/data"))).status;
  expect(request).toBe(200);
  await q('DELETE FROM patient_accounts WHERE id = $1', [account.id]);
});

test('a minor can’t hold an account; an account no clinic knows closes at once', async ({ newClient }) => {
  const client = await newClient();
  await signInPatient(client, MOBILES[2].replace('+91 ', ''));
  const r = await client.put(P('/me'), { ...self('Young Person'), dateOfBirth: `${new Date().getFullYear() - 12}-01-01` });
  expect(r.status).toBe(422);
  expect(r.error.fields.dateOfBirth).toContain('parent or guardian');
  expect((await client.post(P('/me/close'))).json).toEqual({ ok: true, closed: true });
  expect((await client.get(P('/bookings'))).status).toBe(401);
});

test('the owner adds a specialty and gets its starter services; a two-service booking moves to a colleague', async () => {
  const before = (await owner.get(at('/profile/specialties'))).json;
  expect(before).toEqual(expect.objectContaining({ specialties: ['dental'], canChange: true }));
  const next = before.options.find((o) => o.value !== 'dental').value;
  const count = async () => (await one('SELECT count(*)::int AS n FROM clinic_services WHERE clinic_id = $1', [c.clinicId])).n;
  const n = await count();
  expect((await owner.put(at('/profile/specialties'), { specialties: [], primarySpecialty: '' })).status).toBe(422);
  const r = await owner.put(at('/profile/specialties'), { specialties: ['dental', next], primarySpecialty: 'dental' });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  expect(await count()).toBeGreaterThan(n);

  const [a, b] = svc.services;
  const colleague = await one(
    `INSERT INTO clinic_users (clinic_id, name, display_name, email, role, status, is_practitioner, show_online, weekly_schedule, service_ids)
     SELECT clinic_id, 'Dr Colleague', 'Dr. Colleague', 'qa-colleague@example.test', 'practitioner', 'active', true, true, weekly_schedule, service_ids FROM clinic_users WHERE id = $1 RETURNING id`,
    [c.ownerId],
  );
  const patientId = (await owner.post(at('/patients'), { firstName: 'Two', lastName: 'Services', dateOfBirth: '1978-08-03', gender: 'Male', mobile: '98450 41010', email: 'p9845041010@example.test' })).json.patient.id;
  const day = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
  const { times } = (await owner.get(at(`/desk/times?serviceId=${a.id},${b.id}&practitionerId=${c.ownerId}&date=${day}`))).json;
  const made = await owner.post(at('/appointments'), { patientId, serviceId: `${a.id},${b.id}`, practitionerId: c.ownerId, date: day, time: times.find((t) => t.free).time, notify: false });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const upcoming = (await owner.get(at(`/staff/${c.ownerId}/upcoming`))).json;
  const mine = JSON.stringify(upcoming);
  expect(mine).toContain('Dr. Colleague');
  const appt = await one(`SELECT id FROM appointments WHERE patient_id = $1`, [patientId]);
  const moved = await owner.post(at(`/staff/${c.ownerId}/upcoming/${appt.id}`), { action: 'move', to: colleague.id });
  expect(moved.status, JSON.stringify(moved.json)).toBe(200);
  expect((await one('SELECT practitioner_id FROM appointments WHERE id = $1', [appt.id])).practitioner_id).toBe(colleague.id);
});
