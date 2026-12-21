// FD-23: the desk sends a self-registration link; the patient fills it in on their phone, once, within 7 days.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';

freshApiServerPerFile();

const C = { name: 'QA Self Register', slug: 'qa-e2e-selfreg', ownerEmail: 'qa-selfreg-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const R = (token) => `/api/portal/register/${token}`;
const tokenOf = (link) => link.split('/register/')[1];
let c;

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
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
});

test('the desk sends a link; the patient registers once; a known patient is matched, not changed', async ({ newClient }) => {
  const desk = await newClient();
  expect((await desk.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await desk.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);

  // The address is checked: an email, or a mobile number when SMS is connected.
  let res = await desk.post(at('/self-registrations'), { to: 'not an address' });
  expect(res.status).toBe(422);
  expect(res.json.error.fields.to).toBeTruthy();
  res = await desk.post(at('/self-registrations'), { to: 'Meera.Self@Example.test' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  expect(res.json).toMatchObject({ sentTo: 'meera.self@example.test', channel: 'email' });
  const token = tokenOf(res.json.link);
  // Sent and logged, but the log doesn't keep the link.
  const sent = await one(`SELECT recipient, status, body, sent_by FROM message_log WHERE clinic_id = $1 AND template = 'self_registration' ORDER BY created_at DESC LIMIT 1`, [c.clinicId]);
  expect(sent).toMatchObject({ recipient: 'meera.self@example.test', body: null, sent_by: c.ownerId });
  expect(sent.status).not.toBe('failed');

  // The patient opens it: no sign-in, the email is filled in.
  const phone = await newClient();
  res = await phone.get(R(token));
  expect(res.status).toBe(200);
  expect(res.json).toMatchObject({ clinic: { name: C.name }, prefill: { email: 'meera.self@example.test' } });
  expect(res.json.privacy.title).toBeTruthy();
  expect((await phone.get(R('x'.repeat(32)))).status).toBe(404);

  // Checked: names, a mobile, the privacy notice, and no children.
  const me = { firstName: 'Meera', lastName: 'Self', dateOfBirth: '1990-04-12', gender: 'Female', mobile: '98450 61001', email: 'meera.self@example.test', allergies: 'Penicillin', privacyAccepted: true };
  res = await phone.post(R(token), { ...me, firstName: '', mobile: '', privacyAccepted: false });
  expect(res.status).toBe(422);
  expect(Object.keys(res.json.error.fields).sort()).toEqual(['firstName', 'privacyAccepted']);
  res = await phone.post(R(token), { ...me, mobile: '' });
  expect(res.json.error.fields).toEqual({ mobile: 'Enter your mobile number' });
  res = await phone.post(R(token), { ...me, dateOfBirth: '2015-01-01' });
  expect(res.json.error.fields.dateOfBirth).toMatch(/Under 18/);

  res = await phone.post(R(token), me);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  expect(res.json).toMatchObject({ ok: true, clinic: C.name, matched: false });
  const p = await one(`SELECT p.*, cp.alerts, to_char(p.date_of_birth, 'YYYY-MM-DD') AS dob FROM patients p JOIN clinic_patients cp ON cp.patient_id = p.id WHERE cp.clinic_id = $1 AND p.name = 'Meera Self'`, [c.clinicId]);
  expect(p).toMatchObject({ mobile: '+91 98450 61001', email: 'meera.self@example.test', dob: '1990-04-12', gender: 'Female' });
  expect(p.alerts).toEqual([expect.objectContaining({ kind: 'allergy', text: 'Penicillin' })]);
  expect((await one(`SELECT count(*)::int AS n FROM patient_form_responses WHERE patient_id = $1 AND form_key = 'privacy_notice'`, [p.id])).n).toBe(1);
  // The desk finds them like any patient.
  res = await desk.get(at('/patients/search?q=Meera'));
  expect(res.json.patients.map((x) => x.name)).toContain('Meera Self');

  // Once only.
  res = await phone.post(R(token), me);
  expect(res.status).toBe(409);
  expect((await phone.get(R(token))).json.error.code).toBe('LINK_USED');

  // A second link for someone the clinic already has: matched, nothing changed.
  res = await desk.post(at('/self-registrations'), { to: 'someone@example.test' });
  const again = tokenOf(res.json.link);
  res = await phone.post(R(again), { ...me, firstName: 'Meera K', email: 'other@example.test' });
  expect(res.json).toMatchObject({ ok: true, matched: true });
  expect((await one(`SELECT email FROM patients WHERE id = $1`, [p.id])).email).toBe('meera.self@example.test');
  expect((await one(`SELECT patient_id, matched FROM patient_self_registrations WHERE clinic_id = $1 ORDER BY created_at DESC LIMIT 1`, [c.clinicId]))).toEqual({ patient_id: p.id, matched: true });

  // An expired link.
  res = await desk.post(at('/self-registrations'), { to: 'late@example.test' });
  await q(`UPDATE patient_self_registrations SET expires_at = now() - interval '1 minute' WHERE clinic_id = $1 AND sent_to = 'late@example.test'`, [c.clinicId]);
  expect((await phone.get(R(tokenOf(res.json.link)))).status).toBe(410);

  const actions = (await q(`SELECT action FROM audit_log WHERE clinic_id = $1 AND action LIKE 'patient.%' ORDER BY created_at`, [c.clinicId])).map((r) => r.action);
  expect(actions.filter((a) => a === 'patient.registration_link_sent')).toHaveLength(3);
  expect(actions.filter((a) => a === 'patient.self_registered')).toHaveLength(2);
});
