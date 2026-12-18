// The Clinical section's lists through the API: My visits (a practitioner's own patients for a day, in time order,
// with their last visit and open plan) and Treatment plans (status filters, search, progress, "own" for
// practitioners, and where Open goes). Reception has neither.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Clinical Dental', slug: 'qa-e2e-clinical', ownerEmail: 'qa-clinical-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let c;
let svc;

const todayIn = (tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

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
  svc = await makeBookable(c);
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
});

const ok = async (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};
async function owner(newClient) {
  const client = await newClient();
  await ok(await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD }));
  await ok(await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) }));
  return client;
}
async function staff(newClient, ownerClient, body) {
  const res = await ok(await ownerClient.post(at('/staff'), { mobile: `+91 98450 730${10 + body.role.length}`, mobileCountry: 'IN', ...body }), 201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.staff.id, 'Clinical-Desk-2026');
  await ok(await client.post(at('/auth/login'), { email: body.email, password: 'Clinical-Desk-2026' }));
  await ok(await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.staff.id) }));
  return { client, id: res.staff.id };
}
const patient = async (name) => {
  const p = await one(`INSERT INTO patients (clinic_id, name, date_of_birth) VALUES ($1, $2, '1990-04-12') RETURNING id`, [c.clinicId, name]);
  await q('INSERT INTO clinic_patients (clinic_id, patient_id, alerts) VALUES ($1, $2, $3)', [c.clinicId, p.id, JSON.stringify(name === 'Priya Sharma' ? [{ id: 'a1', kind: 'allergy', text: 'Penicillin' }] : [])]);
  return p.id;
};
/** An appointment on `date` at `time` (clinic time), and optionally its signed visit. */
async function appt(patientId, practitionerId, date, time, status, visit = null) {
  const a = await one(
    `INSERT INTO appointments (clinic_id, patient_id, service_id, practitioner_id, starts_at, ends_at, busy_until, status, source)
     VALUES ($1, $2, $3, $4, ($5 || ' ' || $6)::timestamp AT TIME ZONE 'Asia/Kolkata', ($5 || ' ' || $6)::timestamp AT TIME ZONE 'Asia/Kolkata' + interval '30 minutes',
             ($5 || ' ' || $6)::timestamp AT TIME ZONE 'Asia/Kolkata' + interval '30 minutes', $7, 'desk') RETURNING id`,
    [c.clinicId, patientId, svc.plain.id, practitionerId, date, time, status],
  );
  if (visit) {
    await q(`INSERT INTO visits (clinic_id, appointment_id, patient_id, diagnoses, restricted, signed_at) VALUES ($1, $2, $3, $4, $5, now())`, [
      c.clinicId, a.id, patientId, JSON.stringify(visit.diagnoses ?? []), !!visit.restricted,
    ]);
  }
  return a.id;
}
async function plan(patientId, title, status, createdBy, items) {
  const p = await one(`INSERT INTO treatment_plans (clinic_id, patient_id, title, status, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [c.clinicId, patientId, title, status, createdBy]);
  for (const [i, [name, price, st, practitionerId]] of items.entries()) {
    await q('INSERT INTO treatment_plan_items (plan_id, name, price, status, practitioner_id, sort) VALUES ($1, $2, $3, $4, $5, $6)', [p.id, name, price, st, practitionerId ?? null, i]);
  }
  return p.id;
}

test('My visits: the practitioner’s own day, in order, with the last visit and the open plan', async ({ newClient }) => {
  const doc = await owner(newClient);
  await q(`UPDATE clinics SET timezone = 'Asia/Kolkata' WHERE id = $1`, [c.clinicId]);
  const mehta = await staff(newClient, doc, {
    name: 'Dr Mehta', email: 'qa-clinical-mehta@example.test', role: 'practitioner', practitioner: { displayName: 'Dr. Rahul Mehta', specialty: 'dental', registrationNo: 'KMC-58213', showOnline: false },
  });
  const today = todayIn();
  const priya = await patient('Priya Sharma');
  const ravi = await patient('Ravi Kumar');
  const asha = await patient('Asha Iyer');
  await appt(priya, c.ownerId, addDays(today, -30), '10:00', 'completed', { diagnoses: ['Dental caries, 46'] });
  await appt(priya, c.ownerId, addDays(today, -10), '10:00', 'completed', { diagnoses: ['Pulpitis, 46'] });
  await appt(ravi, mehta.id, addDays(today, -5), '11:00', 'completed', { restricted: true });
  const late = await appt(priya, c.ownerId, today, '15:00', 'confirmed');
  const early = await appt(ravi, c.ownerId, today, '09:30', 'arrived');
  await appt(asha, c.ownerId, today, '12:00', 'completed');
  await appt(asha, c.ownerId, today, '13:00', 'cancelled');
  await appt(asha, mehta.id, today, '10:00', 'confirmed'); // someone else's
  await plan(priya, 'Lower molar care', 'accepted', c.ownerId, [['Root canal', 4500, 'done'], ['Crown', 9500, 'planned'], ['Old', 100, 'cancelled']]);

  const day = await ok(await doc.get(at('/my-visits')));
  expect(day.date).toBe(today);
  expect(day.counts).toEqual({ all: 3, waiting: 1, done: 1, toSee: 2 });
  expect(day.visits.map((v) => [v.time, v.patient.name, v.statusLabel, v.canOpen])).toEqual([
    ['09:30', 'Ravi Kumar', 'Arrived', true],
    ['12:00', 'Asha Iyer', 'Completed', true],
    ['13:00', 'Asha Iyer', 'Cancelled', false],
    ['15:00', 'Priya Sharma', 'Scheduled', false],
  ]);
  const p = day.visits.find((v) => v.id === late);
  expect(p.patient.alerts).toEqual(['Allergy: Penicillin']);
  expect(p.lastVisit).toMatchObject({ date: addDays(today, -10), diagnoses: ['Pulpitis, 46'], restricted: false });
  expect(p.plan).toEqual({ title: 'Lower molar care', statusLabel: 'Accepted', done: 1, total: 2, next: 'Crown' });
  // Another practitioner's restricted notes aren't shown.
  expect(day.visits.find((v) => v.id === early).lastVisit).toMatchObject({ restricted: true, diagnoses: [], practitioner: 'Dr. Rahul Mehta' });
  expect(day.visits.find((v) => v.patient.name === 'Asha Iyer').lastVisit).toBeNull();

  // Another day; another practitioner sees only their own.
  expect((await ok(await doc.get(at(`/my-visits?date=${addDays(today, -10)}`)))).visits.map((v) => v.patient.name)).toEqual(['Priya Sharma']);
  expect((await ok(await mehta.client.get(at('/my-visits')))).visits.map((v) => [v.time, v.patient.name])).toEqual([['10:00', 'Asha Iyer']]);

  // Not for people who don't see patients.
  const desk = await staff(newClient, doc, { name: 'Anita R', email: 'qa-clinical-desk@example.test', role: 'reception' });
  expect((await desk.client.get(at('/my-visits'))).status).toBe(403);
  expect((await desk.client.get(at('/treatment-plans'))).status).toBe(403);
});

test('Treatment plans: filters, search, progress, the practitioner’s own, and where Open goes', async ({ newClient }) => {
  const doc = await owner(newClient);
  const mehta = await staff(newClient, doc, {
    name: 'Dr Mehta', email: 'qa-clinical-mehta@example.test', role: 'practitioner', practitioner: { displayName: 'Dr. Rahul Mehta', specialty: 'dental', registrationNo: 'KMC-58213', showOnline: false },
  });
  const today = todayIn(c.timezone ?? 'Asia/Kolkata');
  const priya = await patient('Priya Sharma');
  const ravi = await patient('Ravi Kumar');
  const asha = await patient('Asha Iyer');
  const visitOwner = await appt(priya, c.ownerId, addDays(today, -3), '10:00', 'completed', {});
  const visitMehta = await appt(ravi, mehta.id, addDays(today, -2), '10:00', 'completed', {});
  await plan(priya, 'Lower molar care', 'accepted', c.ownerId, [['Root canal', 4500, 'done', c.ownerId], ['Crown', 9500, 'planned', c.ownerId]]);
  await plan(ravi, 'Braces', 'proposed', mehta.id, [['Consultation', 500, 'planned', mehta.id], ['Fitting', 30000, 'planned', mehta.id]]);
  await plan(asha, 'Whitening', 'declined', c.ownerId, [['Whitening', 8000, 'cancelled']]);
  await q(`UPDATE treatment_plans SET declined_reason = 'Too expensive' WHERE title = 'Whitening'`);
  // A plan Dr Mehta does a step of.
  await plan(asha, 'Implant', 'in_progress', c.ownerId, [['Implant', 25000, 'done', c.ownerId], ['Crown', 12000, 'planned', mehta.id]]);

  // The owner sees every plan; Open plans by default.
  let list = await ok(await doc.get(at('/treatment-plans')));
  expect(list.own).toBe(false);
  expect(list.counts).toEqual({ open: 3, proposed: 1, accepted: 2, draft: 0, completed: 0, declined: 1 });
  expect(list.plans.map((p) => p.title).sort()).toEqual(['Braces', 'Implant', 'Lower molar care']);
  const molar = list.plans.find((p) => p.title === 'Lower molar care');
  expect(molar).toMatchObject({ statusLabel: 'Accepted', done: 1, total: 2, estimate: 14000, doneValue: 4500, next: { name: 'Crown', on: null }, visitId: visitOwner });
  expect(list.plans.find((p) => p.title === 'Braces')).toMatchObject({ statusLabel: 'Proposed', practitioners: 'Dr. Rahul Mehta', visitId: visitMehta });
  expect(list.plans.find((p) => p.title === 'Implant').visitId).toBeNull(); // no visit yet

  // Filters and search.
  expect((await ok(await doc.get(at('/treatment-plans?status=declined')))).plans).toEqual([expect.objectContaining({ title: 'Whitening', declinedReason: 'Too expensive', patient: expect.objectContaining({ name: 'Asha Iyer' }) })]);
  expect((await ok(await doc.get(at('/treatment-plans?status=proposed')))).plans.map((p) => p.title)).toEqual(['Braces']);
  expect((await ok(await doc.get(at('/treatment-plans?q=ravi')))).plans.map((p) => p.title)).toEqual(['Braces']);
  expect((await ok(await doc.get(at('/treatment-plans?q=molar')))).plans.map((p) => p.title)).toEqual(['Lower molar care']);
  expect((await ok(await doc.get(at('/treatment-plans?q=100%25')))).plans).toEqual([]);

  // A practitioner sees plans they wrote or do a step of; Open only goes to visits they may open.
  list = await ok(await mehta.client.get(at('/treatment-plans')));
  expect(list.own).toBe(true);
  expect(list.plans.map((p) => p.title).sort()).toEqual(['Braces', 'Implant']);
  expect(list.counts.open).toBe(2);
  expect(list.plans.find((p) => p.title === 'Braces').visitId).toBe(visitMehta);
});
