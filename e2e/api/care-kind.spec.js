// An emergency or "Others" visit isn't in anyone's list of services: in a clinic with more than one kind of
// practitioner the kind of care is asked, and "any available" only goes to someone of that kind, in a room that suits it.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, makeBookable, publish, removePatients } from '../support/portal.js';

freshApiServerPerFile();
test.describe.configure({ timeout: 120_000 });

const C = { name: 'QA Care Kinds', slug: 'qa-e2e-care-kind', ownerEmail: 'qa-care-kind-owner@example.test', specialties: ['dental', 'physiotherapy'] };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const HOURS = JSON.stringify(Object.fromEntries(DAYS.map((d) => [d, [{ from: '09:00', to: '18:00' }]])));
const KINDS = [{ key: 'dental', label: 'Dentistry' }, { key: 'physiotherapy', label: 'Physiotherapy' }];
let c;
let physio;
const clear = async () => { await removeClinics([C.slug]); await removePatients(['+91 98450 72002']); };

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await clear();
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  await makeBookable(c);
  await publish(c);
  // First by name and with nothing booked, so without the kind of care they would be given every visit.
  physio = (await one(
    `INSERT INTO clinic_users (clinic_id, name, display_name, email, role, status, is_practitioner, show_online, practitioner_type, specialty, weekly_schedule, activated_at)
     VALUES ($1, 'Aarav Physio', 'Dr. Aarav Physio', 'qa-care-kind-physio@example.test', 'practitioner', 'active', true, true, 'Physiotherapist', 'physiotherapy', $2, now()) RETURNING id`,
    [c.clinicId, HOURS],
  )).id;
});
test.afterAll(clear);

const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};
const given = (id) => one('SELECT practitioner_id, care_specialty FROM appointments WHERE id = $1', [id]);

test('emergency and "Others": the kind of care decides who gets "any available"', async ({ newClient }) => {
  const desk = await newClient();
  ok(await desk.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD }));
  ok(await desk.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) }));
  ok(await desk.put(at('/special-bookings'), {
    emergency: { enabled: true, durationMin: 30, price: 800, windows: [{ days: DAYS, from: '13:00', to: '15:00' }] }, other: { enabled: true, durationMin: 20 },
  }));

  const phone = await newClient();
  const services = ok(await phone.get(P(`/c/${C.slug}/services`))).services;
  const [emergency, other] = ['emergency', 'other'].map((k) => services.find((s) => s.kind === k));
  expect(emergency.care).toEqual(KINDS);
  expect(other.care).toEqual(KINDS);
  expect(ok(await phone.get(P(`/c/${C.slug}/urgent`))).care.map((k) => k.key)).toEqual(['dental', 'physiotherapy']);

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const date = new Date(Date.parse(`${today}T00:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);
  for (const [s, time] of [[emergency, '13:00'], [other, '09:00']]) {
    const hold = (body) => phone.post(P(`/c/${C.slug}/holds`), { serviceId: s.id, practitionerId: 'any', date, time, reason: 'Swollen gum', ...body });
    expect((await hold({})).json.error.code, s.name).toBe('CARE_NEEDED');
    expect((await hold({ care: 'cardiology' })).json.error.code, s.name).toBe('CARE_NEEDED');
    const dental = ok(await hold({ care: 'dental' }), 201).hold;
    expect(await given(dental.id), s.name).toEqual({ practitioner_id: c.ownerId, care_specialty: 'dental' });
    expect(dental.care).toBe('dental');
    // The dentist is taken now: another dental visit isn't handed to the physiotherapist, who is free.
    expect((await hold({ care: 'dental' })).json.error.code, s.name).toBe('TAKEN');
    expect(ok(await phone.get(P(`/c/${C.slug}/services/${s.id}/times?practitioner=any&care=dental&date=${date}`))).times.find((t) => t.time === time).free).toBe(false);
    expect(await given(ok(await hold({ care: 'physiotherapy' }), 201).hold.id), s.name).toEqual({ practitioner_id: physio, care_specialty: 'physiotherapy' });
  }

  // The same at the desk; a practitioner chosen by name needs no kind of care.
  const deskHold = (body) => desk.post(at('/desk/hold'), { serviceId: emergency.id, practitionerId: 'any', date, time: '14:00', ...body });
  expect((await deskHold({})).json.error.code).toBe('CARE_NEEDED');
  expect(ok(await deskHold({ care: 'dental' }), 201).hold.practitionerId).toBe(c.ownerId);
  expect(ok(await deskHold({ practitionerId: physio }), 201).hold.practitionerId).toBe(physio);

  // A call back keeps it for the desk.
  const ask = { problem: 'Swelling', pain: 6, name: 'Meena Rao', mobile: '98450 72001' };
  expect((await phone.post(P(`/c/${C.slug}/urgent`), ask)).json.error.fields).toEqual({ care: 'Choose the kind of care you need' });
  ok(await phone.post(P(`/c/${C.slug}/urgent`), { ...ask, care: 'dental' }), 201);
  expect(ok(await desk.get(at('/today'))).urgent[0]).toMatchObject({ care: 'dental', careLabel: 'Dentistry' });

  // One kind of practitioner: nothing to ask, and nothing needed.
  await q(`UPDATE clinic_users SET specialty = 'dental', specialties = '{dental}' WHERE id = $1`, [physio]);
  expect(ok(await phone.get(P(`/c/${C.slug}/services`))).services.find((s) => s.kind === 'other').care).toEqual([]);
  ok(await phone.post(P(`/c/${C.slug}/holds`), { serviceId: other.id, practitionerId: 'any', date, time: '10:00', reason: 'Night guard' }), 201);
});

test('the room suits the kind of care: a dental visit isn’t put in the physio gym', async ({ newClient }) => {
  await q(`UPDATE clinic_users SET specialty = 'physiotherapy', specialties = '{physiotherapy}' WHERE id = $1`, [physio]);
  await q('DELETE FROM appointments WHERE clinic_id = $1', [c.clinicId]);
  const desk = await newClient();
  ok(await desk.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD }));
  ok(await desk.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) }));
  // The gym comes first by name, as "Any free room" would take it.
  const gym = ok(await desk.post(at('/rooms'), { name: 'A physio gym', category: 'room', capacity: 1 }), 201).room.id;
  const chair = ok(await desk.post(at('/rooms'), { name: 'Dental chair 1', category: 'room', capacity: 1 }), 201).room.id;
  const service = (specialty) => one('SELECT id, name FROM clinic_services WHERE clinic_id = $1 AND specialty = $2 AND is_active ORDER BY deposit NULLS FIRST, duration_min LIMIT 1', [c.clinicId, specialty]);
  const session = await service('physiotherapy');
  const checkup = await service('dental');
  await q('UPDATE clinic_services SET resource_ids = $2 WHERE id = $1', [session.id, [gym]]);

  const phone = await newClient();
  const [emergency, other] = ['emergency', 'other'].map(async (k) => (await one('SELECT id FROM clinic_services WHERE clinic_id = $1 AND kind = $2', [c.clinicId, k])).id);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const date = new Date(Date.parse(`${today}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
  const rooms = async (id) => (await one('SELECT resource_ids FROM appointments WHERE id = $1', [id])).resource_ids;
  const hold = (body) => phone.post(P(`/c/${C.slug}/holds`), { practitionerId: 'any', date, reason: 'Swollen gum', ...body });
  const dental = ok(await hold({ serviceId: await emergency, care: 'dental', time: '13:00' }), 201).hold.id;
  expect(await rooms(dental)).toEqual([chair]);
  expect(await rooms(ok(await hold({ serviceId: await other, care: 'physiotherapy', time: '09:00' }), 201).hold.id)).toEqual([gym]);
  expect(await rooms(ok(await hold({ serviceId: checkup.id, time: '11:00' }), 201).hold.id), 'a planned visit too').toEqual([chair]);

  // The chair is taken by someone else: an emergency isn't offered in the gym; a planned visit still finds a room.
  const taken = async (time) => {
    const id = ok(await hold({ serviceId: await other, care: 'physiotherapy', time }), 201).hold.id;
    await q('UPDATE appointments SET resource_ids = $2 WHERE id = $1', [id, [chair]]);
  };
  await q('DELETE FROM appointments WHERE id = $1', [dental]);
  await q('UPDATE appointments SET starts_at = starts_at + interval \'4 hours\', ends_at = ends_at + interval \'4 hours\', busy_until = busy_until + interval \'4 hours\', resource_ids = $2 WHERE clinic_id = $1 AND practitioner_id = $3', [c.clinicId, [chair], physio]);
  expect((await hold({ serviceId: await emergency, care: 'dental', time: '13:00' })).json.error.code).toBe('TAKEN');
  await taken('15:00');
  expect(await rooms(ok(await hold({ serviceId: checkup.id, time: '15:00' }), 201).hold.id)).toEqual([gym]);

  // At the desk: squeezed in on top of the dentist's own visit, both are in the chair. A service keeps its own room.
  const patient = ok(await desk.post(at('/patients'), { name: 'Meena Rao', dateOfBirth: '1988-02-11', gender: 'Female', mobile: '98450 72002', email: 'qa-care-kind-meena@example.test', prefs: { whatsapp: false, sms: false, email: false } }), 201).patient;
  const squeeze = async (body) => rooms(ok(await desk.post(at('/urgent/book'), { patientId: patient.id, mode: 'squeeze', here: true, note: 'Swollen gum', ...body }), 201).appointment.id);
  expect(await squeeze({ practitionerId: c.ownerId, serviceId: await emergency })).toEqual([chair]);
  expect(await squeeze({ practitionerId: c.ownerId, serviceId: await emergency })).toEqual([chair]);
  expect(await squeeze({ practitionerId: physio, serviceId: session.id })).toEqual([gym]);
  // A walk-in follows the same rule.
  const walkIn = ok(await desk.post(at('/appointments'), { patientId: patient.id, serviceId: await emergency, practitionerId: c.ownerId, mode: 'walk_in', reason: 'Broken tooth', notify: false }), 201).appointments[0];
  expect(await rooms(walkIn.id)).toEqual([chair]);
});
