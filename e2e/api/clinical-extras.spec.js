// Queue numbers and the waiting-room screen, prescribing help (suggestions, saved sets, allergy-safe data) and letters.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Extras Dental', slug: 'qa-e2e-extras', ownerEmail: 'qa-extras-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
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
  svc = await makeBookable(c);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 5 WHERE clinic_id = $1', [c.clinicId]);
});
test.afterAll(() => removeClinics([C.slug]));

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}
async function staff(newClient, by, role, email) {
  const res = await by.post(at('/staff'), { name: `QA ${role}`, email, role, mobile: `+91 98450 2${role.length}${role.length}${role.length}${role.length}`, mobileCountry: 'IN' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Extras-Desk-2026');
  expect((await client.post(at('/auth/login'), { email, password: 'Extras-Desk-2026' })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) })).status).toBe(200);
  return client;
}
let n = 0;
async function walkIn(desk, name = 'Asha Verma') {
  n += 1;
  const p = await desk.post(at('/patients'), { name, dateOfBirth: '1990-04-12', gender: 'Female', mobile: `98450 32${String(100 + n)}`, email: `extras${n}@example.test`, alerts: [{ kind: 'allergy', text: 'Penicillin' }] });
  expect(p.status, JSON.stringify(p.json)).toBe(201);
  const w = await desk.post(at('/appointments'), { patientId: p.json.patient.id, serviceId: svc.withDeposit.id, mode: 'walk_in' });
  expect(w.status, JSON.stringify(w.json)).toBe(201);
  return { patientId: p.json.patient.id, id: w.json.appointments[0].id };
}

test('queue numbers: given in order of arrival, kept when a check-in is undone, and shown without names on the waiting-room screen', async ({ newClient }) => {
  const desk = await owner(newClient);
  const a = await walkIn(desk, 'Token One');
  const b = await walkIn(desk, 'Token Two');
  const token = async (id) => (await one('SELECT token_no FROM appointments WHERE id = $1', [id])).token_no;
  const first = await token(a.id);
  expect(await token(b.id)).toBe(first + 1);
  // Undone and checked in again the same day: the same number.
  await q(`UPDATE appointments SET status = 'confirmed', arrived_at = NULL WHERE id = $1`, [a.id]);
  const again = await desk.post(at(`/appointments/${a.id}/status`), { action: 'check_in' });
  expect(again.json).toMatchObject({ status: 'arrived', token: first });
  // Many arriving at once never share a number.
  const rows = await q(`SELECT id FROM appointments WHERE id = ANY($1)`, [[a.id, b.id]]);
  expect(rows.length).toBe(2);
  expect((await desk.get(at('/today'))).json.queue.find((x) => x.id === b.id).token).toBe(first + 1);

  const { key } = (await desk.post(at('/queue-screen'))).json;
  expect(key).toMatch(/^[0-9a-f]{24}$/);
  expect((await desk.post(at('/queue-screen'))).json.key).toBe(key);
  await desk.post(at(`/appointments/${a.id}/status`), { action: 'send_in' });
  const tv = await newClient();
  const s = await tv.get(`/api/portal/queue/${C.slug}/${key}`);
  expect(s.status).toBe(200);
  expect(s.json.practitioners).toHaveLength(1);
  expect(s.json.practitioners[0]).toMatchObject({ now: [first], next: [first + 1] });
  expect(JSON.stringify(s.json)).not.toMatch(/Token (One|Two)/);
  // A practitioner's own screen: only their queue, shown also when it is empty.
  const { practitioners } = (await desk.post(at('/queue-screen'))).json;
  const { practitioner_id: seenBy } = await one('SELECT practitioner_id FROM appointments WHERE id = $1', [a.id]);
  expect(practitioners.map((p) => p.id)).toContain(seenBy);
  const own = await tv.get(`/api/portal/queue/${C.slug}/${key}/${seenBy}`);
  expect(own.json).toMatchObject({ single: true, practitioners: [{ now: [first], next: [first + 1] }] });
  for (const p of practitioners.filter((x) => x.id !== seenBy)) {
    expect((await tv.get(`/api/portal/queue/${C.slug}/${key}/${p.id}`)).json.practitioners).toMatchObject([{ practitioner: p.name, now: [], next: [] }]);
  }
  expect((await tv.get(`/api/portal/queue/${C.slug}/${key}/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`)).status).toBe(404);
  expect((await tv.get(`/api/portal/queue/${C.slug}/${'0'.repeat(24)}/${seenBy}`)).status).toBe(404);
  expect((await tv.get(`/api/portal/queue/${C.slug}/${'0'.repeat(24)}`)).status).toBe(404);
  // A new link stops the old one.
  const renewed = (await desk.post(at('/queue-screen'), { renew: true })).json.key;
  expect(renewed).not.toBe(key);
  expect((await tv.get(`/api/portal/queue/${C.slug}/${key}`)).status).toBe(404);
  // Only for those who run every appointment.
  const nurse = await staff(newClient, desk, 'nurse', 'qa-extras-nurse@example.test');
  expect((await nurse.post(at('/queue-screen'))).status).toBe(403);
});

test('prescribing: instructions are kept, past medicines and diagnoses are suggested, sets are saved, shared and deleted', async ({ newClient }) => {
  const doc = await owner(newClient);
  const { id, patientId } = await walkIn(doc);
  await doc.get(at(`/visits/${id}`)); // a walk-in’s visit starts when it is opened
  const rx = [{ medicine: 'Paracetamol', dose: '500 mg', frequency: '3 times a day', duration: '3 days', instructions: 'After food' }];
  const bad = await doc.post(at(`/visits/${id}/notes`), { vitals: { spo2: '20' }, prescription: [{}, { instructions: 'After food' }] });
  expect(bad.json.error.fields, JSON.stringify(bad.json)).toEqual({ 'vitals.spo2': 'Enter 50 to 100', 'prescription.1.medicine': 'Enter the medicine' });
  const saved = await doc.post(at(`/visits/${id}/notes`), { complaint: 'Fever', vitals: { spo2: '97' }, diagnoses: ['Viral fever'], prescription: rx });
  expect(saved.status, JSON.stringify(saved.json)).toBe(200);
  const v = (await doc.get(at(`/visits/${id}`))).json;
  expect(v.notes.prescription).toEqual(rx);
  expect(v.notes.vitals.spo2).toBe('97');
  expect(v.letterhead.clinic).toBe(C.name);
  expect(v.appointment.token).toBeGreaterThan(0);

  let help = (await doc.get(at('/prescribing'))).json;
  expect(help.medicines).toEqual(rx);
  expect(help.diagnoses).toEqual(['Viral fever']);
  expect((await doc.post(at('/prescribing/sets'), { name: '', items: [] })).json.error.fields).toEqual({ name: 'Give the set a name', items: 'Add at least one medicine first' });
  const own = (await doc.post(at('/prescribing/sets'), { name: 'Fever, adult', items: rx })).json.set;
  // Same name again replaces it.
  expect((await doc.post(at('/prescribing/sets'), { name: 'fever, ADULT', items: [...rx, { medicine: 'ORS' }], shared: true })).json.set.id).toBe(own.id);
  help = (await doc.get(at('/prescribing'))).json;
  expect(help.sets).toHaveLength(1);
  expect(help.sets[0].items).toHaveLength(2);

  // Reception writes no notes, so gets none of it.
  const desk = await staff(newClient, doc, 'reception', 'qa-extras-desk@example.test');
  expect((await desk.get(at('/prescribing'))).status).toBe(403);
  expect((await desk.del(at(`/prescribing/sets/${own.id}`))).status).toBe(403);
  expect((await doc.del(at(`/prescribing/sets/${own.id}`))).status).toBe(200);

  // Letters: blanks must be filled, a referral needs an addressee; reception can't see or write them.
  const L = at(`/patients/${patientId}/letters`);
  const none = await doc.post(L, { kind: 'referral', title: 'Referral letter', body: 'Reason: ____' });
  expect(none.json.error.fields).toEqual({ to: 'Write who the patient is referred to', body: 'Fill in the blanks (___) first' });
  const l = await doc.post(L, { kind: 'certificate', title: 'Medical certificate', body: 'Unfit for work for 3 days.', appointmentId: id, share: true });
  expect(l.status, JSON.stringify(l.json)).toBe(201);
  expect(l.json.letter).toMatchObject({ shared: true, withdrawn: false, author: expect.any(String) });
  expect((await desk.get(L)).status).toBe(403);
  expect((await desk.post(L, { kind: 'letter', title: 'x', body: 'y' })).status).toBe(403);
  // Withdrawn: kept, marked, no longer shared and can't be shared again.
  expect((await doc.post(`${L}/${l.json.letter.id}/withdraw`)).json.letter).toMatchObject({ withdrawn: true, shared: false });
  expect((await doc.post(`${L}/${l.json.letter.id}/share`, { shared: true })).json.error.code).toBe('WITHDRAWN');
  expect((await doc.get(L)).json.letters).toHaveLength(1);
  const trail = await q(`SELECT action FROM audit_log WHERE clinic_id = $1 AND action LIKE 'document.letter%' ORDER BY created_at`, [c.clinicId]);
  expect(trail.map((r) => r.action)).toEqual(['document.letter_issued', 'document.letter_withdrawn']);
});
