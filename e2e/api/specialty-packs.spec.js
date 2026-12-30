// Specialty packs (test systems load all of them): starter services and draft consents, the assessment form with its
// field types and worked-out values, measurements charted across visits (CL-17), notes that start restricted in mental
// health, and the guardian a minor needs (FD-20).
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Packs', slug: 'qa-e2e-packs', ownerEmail: 'qa-packs-owner@example.test', practitionerType: 'nutrition', specialties: ['nutrition', 'mental_health', 'endocrinology', 'diagnostics'] };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let c;
let owner;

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
  await makeBookable(c);
  owner = await AdminClient.create(E2E.apiUrl);
  expect((await owner.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await owner.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
});
test.afterAll(async () => {
  await owner?.dispose();
  await removeClinics([C.slug]);
});

const service = (specialty) => one('SELECT * FROM clinic_services WHERE clinic_id = $1 AND specialty = $2 ORDER BY name LIMIT 1', [c.clinicId, specialty]);
const patient = async (firstName, dateOfBirth = '1980-04-12') =>
  (await owner.post(at('/patients'), { firstName, lastName: 'Pack', dateOfBirth, gender: 'Female', mobile: `98450 3${String(Math.floor(Math.random() * 1e4)).padStart(4, '0')}`, email: `pack-${firstName.toLowerCase()}@example.test` })).json.patient.id;
/** A visit open for notes: a walk-in, moved `days` back. */
async function visit(patientId, specialty, days = 0) {
  const r = await owner.post(at('/appointments'), { patientId, serviceId: (await service(specialty)).id, mode: 'walk_in' });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  const { id } = r.json.appointments[0];
  await q(`UPDATE appointments SET starts_at = starts_at - make_interval(days => $2), ends_at = ends_at - make_interval(days => $2), busy_until = busy_until - make_interval(days => $2) WHERE id = $1`, [id, days]);
  expect((await owner.post(at(`/visits/${id}/check-in`), { identityConfirmed: true })).status).toBe(200);
  const open = async () => (await owner.get(at(`/visits/${id}`))).json;
  const save = (body) => owner.post(at(`/visits/${id}/notes`), body);
  return { id, open, save };
}

test('a specialty from the packs starts with its services and a consent to write', async () => {
  expect((await service('endocrinology')).test_only).toBe(false);
  expect((await service('diagnostics')).test_only).toBe(true);
  const forms = (await owner.get(at('/forms'))).json.forms;
  expect(forms.find((f) => f.title === 'Scan consent')).toMatchObject({ kind: 'consent', specialty: 'diagnostics', timing: 'before_procedures', status: 'draft', body: '' });
});

test('the form checks each answer, works out the BMI, and two visits make a chart', async () => {
  const p = await patient('Nina');
  const first = await visit(p, 'nutrition', 30);
  const form = (await first.open()).assessmentForm;
  expect(form.find((f) => f.key === 'height')).toEqual({ key: 'height', label: 'Height', type: 'number', unit: 'cm' });
  const bad = await first.save({ assessment: { height: 'tall', diet_type: 'Meat' } });
  expect(bad.error.fields).toEqual({ 'assessment.height': 'Enter a number', 'assessment.diet_type': 'Choose one' });
  const note = (weight, waist) => ({ complaint: 'Wants to lose weight', vitals: { bp: weight > 80 ? '150/95' : '130/85', weight: String(weight) }, assessment: { height: '170', bmi: '99', waist: String(waist) }, sign: true });
  expect((await first.save(note(90, 100))).status).toBe(200);
  expect((await first.open()).notes.assessment).toEqual({ height: '170', bmi: '31.1', waist: '100' });
  expect((await first.open()).measurements).toEqual([]);

  const second = await visit(p, 'nutrition');
  expect((await second.save(note(78, 92))).status).toBe(200);
  const charts = (await second.open()).measurements;
  expect(charts.map((m) => [m.label, m.unit, ...m.lines.map((l) => `${l.label}: ${l.points.map((x) => x.value).join(' → ')}`)])).toEqual([
    ['Blood pressure', 'mmHg', 'Upper: 150 → 130', 'Lower: 95 → 85'],
    ['Weight', 'kg', 'Weight: 90 → 78'],
    ['BMI', '', 'BMI: 31.1 → 27'],
    ['Waist', 'cm', 'Waist: 100 → 92'],
  ]);
  expect((await owner.get(at(`/patients/${p}`))).json.measurements).toEqual(charts);
});

test('a mental health note starts restricted, and the practitioner can open it up; a minor needs a guardian', async () => {
  const child = await patient('Tara');
  await q("UPDATE patients SET date_of_birth = current_date - interval '10 years' WHERE id = $1", [child]);
  const v = await visit(child, 'mental_health');
  let page = await v.open();
  expect(page.notes.restricted).toBe(true);
  expect(page.checklist.find((r) => r.key === 'guardian')).toMatchObject({ state: 'missing' });
  expect((await v.save({ complaint: 'Low mood', assessment: { phq_9_score: '31' } })).error.fields).toEqual({ 'assessment.phq_9_score': 'Enter 0 to 27' });
  expect((await v.save({ complaint: 'Low mood', assessment: { phq_9_score: '14' } })).status).toBe(200);
  expect(await one('SELECT restricted, assessment FROM visits WHERE appointment_id = $1', [v.id])).toEqual({
    restricted: true, assessment: { template: 'mental_health', form: 'pack', answers: { phq_9_score: '14' } },
  });
  expect((await v.save({ complaint: 'Low mood', restricted: false })).status).toBe(200);
  page = await v.open();
  expect(page.notes.restricted).toBe(false);
});
