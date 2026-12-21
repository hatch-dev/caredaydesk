// "Other" specialties: a clinic can offer a specialty that isn't in the list by typing its name in step 1. The name is
// stored as the specialty and used as its label and practitioner title everywhere.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';

freshApiServerPerFile();

const CLINIC = { name: 'QA Speech Clinic', slug: 'qa-e2e-custom-specialty', ownerEmail: 'qa-speech-owner@example.test' };
const STEP_1 = {
  displayName: 'QA Other Specialty Clinic', phone: '+91 80 4123 4510', email: 'frontdesk@example.test', country: 'IN',
  addressLine: '12, 80 Feet Road', city: 'Bengaluru', stateCode: 'KA', postalCode: '560038',
};

let secret;
test.beforeAll(async () => {
  await resetAuthState();
  ({ secret } = await enrollAdmin());
  await removeClinics([CLINIC.slug]);
});
test.afterAll(async () => {
  await q("DELETE FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [STEP_1.displayName]);
  await removeClinics([CLINIC.slug]);
});

test('step 1 takes a typed-in specialty: checked, tidied, never a copy of a listed one', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const save = (specialties, primarySpecialty = specialties[0]) => admin.post('/api/drafts', { ...STEP_1, specialties, primarySpecialty });

  for (const [specialties, message] of [
    [['dental', 'X'], 'Type at least 2 characters for the specialty'],
    [['dental', 'S'.repeat(61)], 'Keep each specialty under 60 characters'],
    [['dental', '<b>Speech</b>'], "Use letters, numbers, spaces and & ( ) / , . ' + - in specialty names"],
    [['dental', ...Array.from({ length: 11 }, (_, i) => `Own specialty ${i + 1}`)], 'Add at most 10 specialties of your own'],
    [[], 'Choose at least one specialty'],
  ]) {
    const res = await save(specialties, 'dental');
    expect(res.status, message).toBe(422);
    expect(res.error.fields.specialties, 'shown under the picker, not on one item').toBe(message);
  }

  // Spaces are tidied, a second spelling of the same name is dropped, and a listed name typed in is the listed one.
  const ok = await save(['dental', '  Speech   therapy ', 'speech therapy', 'Dentistry', 'cardiology', 'Speech & language (paeds)'], 'Speech therapy');
  expect(ok.status, JSON.stringify(ok.json)).toBe(201);
  expect(ok.json.draft.data.details.specialties).toEqual(['Speech therapy', 'dental', 'cardiology', 'Speech & language (paeds)']);
  expect(ok.json.draft.data.details.primarySpecialty).toBe('Speech therapy');
  await q('DELETE FROM clinic_drafts WHERE id = $1', [ok.json.draft.id]);
});

test('a clinic with a typed-in specialty: stored, its owner practises it, and the clinic app offers it', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const ids = await clinicWithOwner(admin.ctx, { ...CLINIC, specialties: ['Speech therapy', 'dental'], practitionerType: 'Speech therapy' });

  const clinic = await one('SELECT * FROM clinics WHERE id = $1', [ids.clinicId]);
  expect(clinic.specialties).toEqual(['Speech therapy', 'dental']);
  expect(clinic.primary_specialty).toBe('Speech therapy');
  const owner = await one('SELECT practitioner_type, specialty, specialties FROM clinic_users WHERE id = $1', [ids.ownerId]);
  expect(owner).toEqual({ practitioner_type: 'Speech therapy', specialty: 'Speech therapy', specialties: ['Speech therapy'] });
  const services = await q('SELECT DISTINCT specialty FROM clinic_services WHERE clinic_id = $1', [ids.clinicId]);
  expect(services.map((s) => s.specialty), 'no starter services for a typed-in specialty').toEqual(['dental']);

  const detail = (await admin.get(`/api/clinics/${ids.clinicId}`)).json;
  expect(detail.clinic.specialties).toEqual(['Speech therapy', 'dental']);
  expect(detail.users.find((u) => u.role === 'owner')).toMatchObject({ practitionerType: 'Speech therapy', practitionerKey: 'Speech therapy' });

  const staff = await newClient();
  const at = (path) => `/api/clinic/${CLINIC.slug}${path}`;
  expect((await staff.post(at('/auth/login'), { email: CLINIC.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await staff.post(at('/auth/mfa'), { code: await freshClinicCode(ids.secret, ids.ownerId) })).status).toBe(200);

  const meta = (await staff.get(at('/meta'))).json;
  expect(meta.specialties, 'listed ones first, then the clinic\'s own').toEqual([
    { key: 'dental', label: 'Dentistry', practitioner: 'Dentist' },
    { key: 'Speech therapy', label: 'Speech therapy', practitioner: 'Speech therapy' },
  ]);
  const form = (await staff.get(at('/staff/invite-form'))).json;
  expect(form.specialties.map((s) => [s.key, s.label])).toEqual([['Speech therapy', 'Speech therapy'], ['dental', 'Dentistry']]);

  // The admin can drop it later, but not while the owner practises it.
  const keepOwner = await admin.req('PUT', `/api/clinics/${ids.clinicId}/profile/identity`, {
    body: { displayName: CLINIC.name, specialties: ['dental'], primarySpecialty: 'dental' },
  });
  expect(keepOwner.status).toBe(422);
  expect(keepOwner.error.fields.specialties).toMatch(/keep Speech therapy or change the owner's practitioner type first/);
});
