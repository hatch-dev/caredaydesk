// Between the patient portal and the clinic: questions and answers, reports the patient sends, "I'm here" on the day
// with the queue number, rating a visit, a follow-up to book, and letters in the portal, with who may see each.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { startScanner, stopScanner } from '../support/scanner.js';
import { P, freeTime, hold, makeBookable, publish, removePatients, signInPatient } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Contact Dental', slug: 'qa-e2e-contact', ownerEmail: 'qa-contact-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const MOBILES = ['+91 98450 14001', '+91 98450 14002'];
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
let c;
let svc;
let owner;
let desk;
let nurse;
let priya;
let ravi;
let bookingId;
let patientId;

async function staff(newClient, by, role, email, extra = {}) {
  const res = await by.post(at('/staff'), { name: `QA ${role}`, email, role, mobile: `+91 98450 2${role.length}${role.length}${role.length}${role.length}`, mobileCountry: 'IN', ...extra });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Contact-Desk-2026');
  expect((await client.post(at('/auth/login'), { email, password: 'Contact-Desk-2026' })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) })).status).toBe(200);
  return client;
}
const client = () => AdminClient.create(E2E.apiUrl);

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  await startScanner();
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
  const admin = await signIn(await client(), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
  await publish(c);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 5 WHERE clinic_id = $1', [c.clinicId]);
  owner = await client();
  expect((await owner.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await owner.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  desk = await staff(client, owner, 'reception', 'qa-contact-desk@example.test');
  nurse = await staff(client, owner, 'nurse', 'qa-contact-nurse@example.test');
  [priya, ravi] = [await client(), await client()];
  await signInPatient(priya, '98450 14001');
  await signInPatient(ravi, '98450 14002');
  const slot = await freeTime(priya, C.slug, svc.plain.id);
  const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...slot });
  const r = await priya.post(P(`/holds/${h.hold.id}/details`), { agree: true, reason: 'Check', details: { name: 'Priya Sharma', dateOfBirth: '1990-05-14', gender: 'Female', mobile: '98450 14001' } }, { headers: h.headers });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  bookingId = h.hold.id;
  patientId = (await one('SELECT patient_id FROM appointments WHERE id = $1', [bookingId])).patient_id;
});
test.afterAll(async () => {
  await stopScanner();
  for (const x of [owner, desk, nurse, priya, ravi]) await x?.dispose();
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
});

test('a question is asked in the portal, answered at the desk, and read by the patient only', async () => {
  const mine = (await priya.get(P('/messages'))).json;
  expect(mine.threads).toEqual([expect.objectContaining({ slug: C.slug, patientId, open: true, unread: 0, messages: [] })]);
  expect((await priya.post(P('/messages'), { clinic: C.slug, patientId, text: ' ' })).error.fields).toEqual({ text: 'Write your message' });
  expect((await priya.post(P('/messages'), { clinic: C.slug, patientId, text: 'Can I eat before?' })).status).toBe(201);
  expect((await priya.post(P('/messages'), { clinic: C.slug, patientId, text: 'And drink?' })).status).toBe(201);
  // Someone else's account can't write as her or see it.
  expect((await ravi.post(P('/messages'), { clinic: C.slug, patientId, text: 'x' })).status).toBe(404);
  expect((await ravi.get(P('/messages'))).json.threads).toEqual([]);

  // Reception is told once, not per message; a nurse without the permission is not, and can't open it.
  const bell = (await desk.get(at('/notifications'))).json.items.filter((n) => n.kind === 'question');
  expect(bell).toEqual([expect.objectContaining({ title: 'Priya Sharma asked a question', path: `questions/${patientId}` })]);
  expect((await nurse.get(at('/questions'))).status).toBe(403);
  expect((await desk.get(at('/questions'))).json).toMatchObject({ waiting: 1, canSwitch: false, threads: [expect.objectContaining({ patientId, waiting: 2, last: 'And drink?' })] });
  const reply = await desk.post(at(`/questions/${patientId}`), { text: 'Yes, a light meal is fine.' });
  expect(reply.status, JSON.stringify(reply.json)).toBe(200);
  expect(reply.json.told).toBeTruthy();
  expect(reply.json.messages.map((m) => m.waiting)).toEqual([false, false, false]);
  // The notice says there is an answer, not what it is.
  const log = await one(`SELECT body FROM message_log WHERE clinic_id = $1 AND template = 'clinic_reply'`, [c.clinicId]);
  expect(log.body ?? '').not.toContain('light meal');

  expect((await priya.get(P('/messages'))).json.unread).toBe(1);
  expect((await priya.post(P('/messages/read'), { clinic: C.slug, patientId })).status).toBe(200);
  expect((await priya.get(P('/messages'))).json.unread).toBe(0);
  // A thank-you needs no reply.
  await priya.post(P('/messages'), { clinic: C.slug, patientId, text: 'Thank you!' });
  expect((await desk.post(at(`/questions/${patientId}/done`))).status).toBe(200);
  expect((await desk.get(at('/questions'))).json.waiting).toBe(0);
  // Only owners and managers switch it off; then patients are pointed to the phone.
  expect((await desk.put(at('/questions/settings'), { on: false })).status).toBe(403);
  expect((await owner.put(at('/questions/settings'), { on: false })).status).toBe(200);
  expect((await priya.post(P('/messages'), { clinic: C.slug, patientId, text: 'Hello?' })).error.code).toBe('QUESTIONS_OFF');
  await owner.put(at('/questions/settings'), { on: true });
});

test('a report sent by the patient is on the record for clinicians, and still visible to the patient', async () => {
  const send = (who, fields, file = { name: 'blood_test.pdf', mimeType: 'application/pdf', buffer: PDF }) =>
    who.ctx.post(P('/records/documents'), { headers: { 'X-Requested-With': 'caredaydesk' }, multipart: { ...fields, file } });
  expect((await send(ravi, { clinic: C.slug, patientId })).status()).toBe(422);
  expect((await send(priya, { clinic: C.slug, patientId }, { name: 'x.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') })).status()).toBe(422);
  const ok = await send(priya, { clinic: C.slug, patientId, title: 'Blood test, May' });
  expect(ok.status(), await ok.text()).toBe(201);
  const { document } = await ok.json();
  const rec = (await owner.get(at(`/patients/${patientId}`))).json;
  expect(rec.documents.items).toEqual([expect.objectContaining({ id: document.id, title: 'Blood test, May', fromPatient: true })]);
  expect((await desk.get(at(`/patients/${patientId}`))).json.documents).toBeFalsy();
  expect((await owner.ctx.get(at(`/patients/${patientId}/documents/${document.id}`))).status()).toBe(200);
  expect((await owner.get(at('/notifications'))).json.items.find((n) => n.kind === 'document').title).toBe('Priya Sharma sent a document');
  const bills = (await priya.get(P('/bills'))).json;
  expect(bills.sendTo).toEqual([{ slug: C.slug, clinic: C.name, patientId, patient: 'Priya Sharma' }]);
  expect(bills.records.find((r) => r.id === document.id)).toMatchObject({ type: 'document', mine: true });
});

test('on the day: here or late, the queue number, then the rating; a letter and a follow-up show in the portal', async () => {
  const mine = async () => { const r = (await priya.get(P('/bookings'))).json; return [...r.upcoming, ...r.past].find((b) => b.id === bookingId); };
  expect((await priya.post(P(`/bookings/${bookingId}/arrival`), { status: 'here' })).error.code).toBe('NOT_TODAY');
  await q(`UPDATE appointments SET starts_at = now() - interval '1 minute', ends_at = now() + interval '29 minutes', busy_until = now() + interval '29 minutes' WHERE id = $1`, [bookingId]);
  expect((await priya.post(P(`/bookings/${bookingId}/arrival`), { status: 'late', minutes: 7 })).error.fields).toEqual({ minutes: 'Choose how late' });
  expect((await priya.post(P(`/bookings/${bookingId}/arrival`), { status: 'late', minutes: 10 })).status).toBe(200);
  expect((await desk.get(at('/today'))).json.queue.find((a) => a.id === bookingId).said).toMatchObject({ status: 'late', minutes: 10 });
  expect((await ravi.post(P(`/bookings/${bookingId}/arrival`), { status: 'here' })).status).toBe(404);
  expect((await priya.post(P(`/bookings/${bookingId}/arrival`), { status: 'here' })).status).toBe(200);
  expect(await mine()).toMatchObject({ canSayArrival: true, arrival: { status: 'here' }, token: null });
  await desk.post(at(`/appointments/${bookingId}/status`), { action: 'check_in' });
  expect(await mine()).toMatchObject({ canSayArrival: false, arrival: null, token: 1, ahead: 0, canRate: false });
  expect((await priya.post(P(`/bookings/${bookingId}/feedback`), { rating: 5 })).error.code).toBe('NOT_NOW');

  await q(`UPDATE appointments SET status = 'completed', completed_at = now() WHERE id = $1`, [bookingId]);
  expect(await mine()).toMatchObject({ canRate: true, sameAgain: true });
  expect((await priya.post(P(`/bookings/${bookingId}/feedback`), { rating: 9 })).error.fields).toEqual({ rating: 'Choose 1 to 5 stars' });
  expect((await priya.post(P(`/bookings/${bookingId}/feedback`), { rating: 4, comment: 'Kind and on time' })).status).toBe(201);
  expect((await priya.post(P(`/bookings/${bookingId}/feedback`), { rating: 1 })).error.code).toBe('ALREADY_RATED');
  expect(await mine()).toMatchObject({ canRate: false, rating: 4 });
  expect((await owner.get(at('/feedback'))).json).toMatchObject({ count: 1, average: 4, items: [expect.objectContaining({ rating: 4, comment: 'Kind and on time' })] });
  expect((await desk.get(at('/feedback'))).status).toBe(403);

  const l = await owner.post(at(`/patients/${patientId}/letters`), { kind: 'certificate', title: 'Medical certificate', body: 'Rest for 2 days.', share: true });
  expect((await priya.get(P(`/records/letters/${l.json.letter.id}`))).json).toMatchObject({ letter: { title: 'Medical certificate', body: 'Rest for 2 days.' }, letterhead: { clinic: C.name } });
  expect((await ravi.get(P(`/records/letters/${l.json.letter.id}`))).status).toBe(404);
  expect((await priya.get(P('/bills'))).json.records.some((r) => r.type === 'letter')).toBe(true);
  await owner.post(at(`/patients/${patientId}/letters/${l.json.letter.id}/withdraw`));
  expect((await priya.get(P(`/records/letters/${l.json.letter.id}`))).status).toBe(404);

  await q(`INSERT INTO patient_recalls (clinic_id, patient_id, service_id, label, remind_on) VALUES ($1, $2, $3, 'Six-month check-up', current_date + 5)`, [c.clinicId, patientId, svc.plain.id]);
  expect((await priya.get(P('/bookings'))).json.followUps).toEqual([expect.objectContaining({ label: 'Six-month check-up', serviceId: svc.plain.id, slug: C.slug })]);
  const data = (await priya.get(P('/me/export'))).json;
  expect(JSON.stringify(data)).toContain('a light meal is fine');
});

test('the bell: online changes (important for today or tomorrow) and an urgent request reach whoever manages the appointments', async () => {
  const bell = async (who, kind) => (await who.get(at('/notifications'))).json.items.filter((n) => n.kind.startsWith(kind));
  // The first booking was for a later day: told, but not marked important.
  expect(await bell(desk, 'online.')).toEqual([expect.objectContaining({ kind: 'online.booked', priority: 'normal' })]);
  const slot = await freeTime(priya, C.slug, svc.plain.id, { n: 3 });
  const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...slot });
  expect((await priya.post(P(`/holds/${h.hold.id}/details`), { agree: true, reason: 'Check', details: { name: 'Priya Sharma', dateOfBirth: '1990-05-14', gender: 'Female', mobile: '98450 14001' } }, { headers: h.headers })).status).toBe(200);
  expect((await bell(desk, 'online.')).length).toBe(2);
  await q(`UPDATE appointments SET starts_at = now() + interval '1 hour', ends_at = now() + interval '90 minutes', busy_until = now() + interval '90 minutes' WHERE id = $1`, [h.hold.id]);
  expect((await priya.post(P(`/bookings/${h.hold.id}/cancel`), { reason: 'Feeling better' })).status).toBe(200);
  expect(await bell(desk, 'online.cancelled')).toEqual([expect.objectContaining({ kind: 'online.cancelled', priority: 'high', title: 'Priya Sharma cancelled', path: expect.stringMatching(/^calendar\?date=/) })]);
  expect(await bell(nurse, 'online.')).toEqual([]);
});
