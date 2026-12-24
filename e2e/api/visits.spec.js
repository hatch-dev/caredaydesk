// The in-clinic visit through the API (V01–V08): check-in, notes and vitals, the treatment plan and its versions,
// signing what was done (which locks the notes, completes the appointment and drafts the invoice), discounts within
// the role's limit, issuing with the deposit deducted, part-payments with references, receipts, the follow-up and
// Today's "Follow-ups to book", and what each role may see and do.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Visit Dental', slug: 'qa-e2e-visit', ownerEmail: 'qa-visit-owner@example.test' };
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
  await q(`UPDATE clinic_forms SET status = 'ready' WHERE clinic_id = $1`, [c.clinicId]);
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
});

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}
async function staff(newClient, ownerClient, role, email) {
  const res = await ownerClient.post(at('/staff'), { name: `QA ${role}`, email, role, mobile: `+91 98450 2${role.length}${role.length}${role.length}${role.length}`, mobileCountry: 'IN' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Visit-Desk-2026');
  expect((await client.post(at('/auth/login'), { email, password: 'Visit-Desk-2026' })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) })).status).toBe(200);
  return client;
}

/** A patient booked for today (as a scheduled appointment, not yet arrived), with a 300 deposit paid online. */
async function bookedToday(desk, service) {
  const p = await desk.post(at('/patients'), { firstName: 'Priya', lastName: 'Sharma', dateOfBirth: '1990-04-12', gender: 'Female', mobile: '98450 31001', email: 'priya@example.test' });
  expect(p.status, JSON.stringify(p.json)).toBe(201);
  const walk = await desk.post(at('/appointments'), { patientId: p.json.patient.id, serviceId: service.id, mode: 'walk_in' });
  expect(walk.status, JSON.stringify(walk.json)).toBe(201);
  const id = walk.json.appointments[0].id;
  await q(`UPDATE appointments SET status = 'confirmed', arrived_at = NULL, source = 'desk' WHERE id = $1`, [id]);
  await q(`INSERT INTO patient_payments (clinic_id, appointment_id, kind, amount, currency, provider, status, receipt_no, paid_at) VALUES ($1, $2, 'deposit', 300, 'INR', 'test', 'paid', $3, now())`, [
    c.clinicId, id, `DEP-${Date.now()}`,
  ]);
  return { id, patientId: p.json.patient.id };
}

test('a visit from check-in to follow-up: notes, plan, sign-off, invoice, part-payments, receipts', async ({ newClient }) => {
  const doc = await owner(newClient);
  const { id, patientId } = await bookedToday(doc, svc.withDeposit);
  const V = (path = '') => at(`/visits/${id}${path}`);

  // Before check-in: step 1, no visit yet; the forms the patient still owes and the deposit are listed.
  let v = (await doc.get(V())).json;
  expect(v.current).toBe(1);
  expect(v.visit).toBeNull();
  expect(v.steps.map((s) => s.title)).toEqual(['Check-in', 'Consultation', 'Treatment plan', 'Procedures', 'Invoice', 'Payment', 'Receipt', 'Follow-up']);
  expect(v.checklist.find((r) => r.key === 'deposit')).toMatchObject({ state: 'done' });
  expect(v.checklist.some((r) => r.state === 'missing')).toBe(true);
  expect((await doc.post(V('/notes'), { complaint: 'x' })).json.error.code).toBe('NOT_CHECKED_IN');

  // 1 Check-in: identity must be confirmed.
  expect((await doc.post(V('/check-in'), {})).json.error.fields).toEqual({ identityConfirmed: 'Confirm the patient’s name, date of birth and mobile' });
  expect((await doc.post(V('/check-in'), { identityConfirmed: true, note: 'Anxious, prefers morning' })).status).toBe(200);
  expect(await one('SELECT status, desk_note FROM appointments WHERE id = $1', [id])).toEqual({ status: 'arrived', desk_note: 'Anxious, prefers morning' });
  v = (await doc.get(V())).json;
  expect(v.current).toBe(2);
  expect(v.visit.identityConfirmed).toBe(true);

  // 2 Consultation: vitals are checked; writing the note puts the patient in treatment.
  const bad = await doc.post(V('/notes'), { vitals: { bp: '12', pulse: '900' }, prescription: [{ dose: '500 mg' }] });
  expect(bad.json.error.fields).toEqual({ 'vitals.bp': 'Enter as 120/80', 'vitals.pulse': 'Enter beats per minute', 'prescription.0.medicine': 'Enter the medicine' });
  const notes = {
    complaint: 'Pain lower right', history: 'No known conditions', vitals: { bp: '120/80', pulse: '72' },
    assessment: { tooth_or_area: '46', finding: 'Deep decay', pain_score: '7' }, notes: 'RCT advised', diagnoses: ['Dental caries, 46', 'Dental caries, 46'],
    prescription: [{ medicine: 'Amoxicillin', dose: '500 mg', frequency: '3 times a day', duration: '5 days' }], next: true,
  };
  expect((await doc.post(V('/notes'), notes)).status).toBe(200);
  expect((await one('SELECT status FROM appointments WHERE id = $1', [id])).status).toBe('in_treatment');
  v = (await doc.get(V())).json;
  expect(v.notes).toMatchObject({ complaint: 'Pain lower right', diagnoses: ['Dental caries, 46'], vitals: { bp: '120/80', pulse: '72' }, assessment: { tooth_or_area: '46', finding: 'Deep decay', pain_score: '7' } });
  expect(v.current).toBe(3);

  // 3 Treatment plan: two stages; propose, accept; changing the price after acceptance makes version 2 to accept again.
  const plain = svc.plain;
  const item = (o) => ({ stage: 1, area: '', ...o });
  let res = await doc.post(V('/plan'), {
    title: 'Root canal and check-up', stages: [{ title: 'Urgent' }, { title: 'Review' }],
    items: [item({ serviceId: svc.withDeposit.id, area: '46', today: true }), item({ serviceId: plain.id, stage: 2, plannedOn: addDays(todayIn(), 30) })],
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  let plan = (await doc.get(V())).json.plan;
  expect(plan).toMatchObject({ status: 'draft', version: 1, estimate: 5000 });
  expect(plan.items.map((i) => [i.stage, i.status, i.price])).toEqual([[1, 'today', 4500], [2, 'planned', 500]]);
  expect((await doc.post(V('/plan/status'), { action: 'propose' })).status).toBe(200);
  expect((await doc.post(V('/plan/status'), { action: 'accept', how: 'verbal' })).json.error.fields).toEqual({ name: 'Enter who accepted (the patient or guardian)' });
  expect((await doc.post(V('/plan/status'), { action: 'accept', how: 'verbal', name: 'Priya Sharma' })).status).toBe(200);
  const items = plan.items.map((i) => ({ id: i.id, stage: i.stage, serviceId: i.serviceId, area: i.area, plannedOn: i.plannedOn, price: i.price, today: i.status === 'today' }));
  items[0].price = 4000;
  res = await doc.post(V('/plan'), { title: 'Root canal and check-up', items, next: true });
  expect(res.json.revised).toBe(true);
  plan = (await doc.get(V())).json.plan;
  expect(plan).toMatchObject({ status: 'proposed', version: 2, estimate: 4500, accepted: null });
  expect((await doc.post(V('/plan/status'), { action: 'accept', how: 'in_clinic', name: 'Priya Sharma' })).status).toBe(200);

  // 4 Procedures: only what is ticked is billed; signing locks the notes and completes the appointment.
  const sign = await doc.post(V('/sign'), {
    items: [{ planItemId: plan.items[0].id, done: true, notes: 'Canals 3' }, { serviceId: plain.id, done: false }],
    note: 'Went well', consentOnFile: true, aftercareShared: true,
  });
  expect(sign.status, JSON.stringify(sign.json)).toBe(200);
  expect(sign.json.billed).toBe(1);
  expect((await one('SELECT status FROM appointments WHERE id = $1', [id])).status).toBe('completed');
  expect((await doc.post(V('/notes'), notes)).json.error.code).toBe('LOCKED');
  v = (await doc.get(V())).json;
  expect(v.plan.status).toBe('in_progress');
  expect(v.procedures.map((p) => [p.name, p.done])).toEqual([[svc.withDeposit.name, true], [plain.name, false]]);
  expect(v.invoice).toMatchObject({ status: 'draft', total: 4000, deposit: 300, balance: 3700 });
  expect(v.invoice.items).toHaveLength(1);
  expect(v.current).toBe(5);

  // 5 Invoice (reception: discount limit 5%), then issue: numbered, deposit deducted, partially paid.
  const desk = await staff(newClient, doc, 'reception', 'qa-visit-reception@example.test');
  const lineId = v.invoice.items[0].id;
  expect((await desk.post(V('/invoice'), { items: [{ id: lineId, qty: 1, discountPct: 10 }] })).json.error.fields).toEqual({
    'items.0.discountPct': 'Your discount limit is 5%. Ask a manager for more.',
  });
  expect((await desk.post(V('/invoice'), { items: [{ id: lineId, qty: 1, discountPct: 5 }], billToTaxId: '29abcde1234f1z5' })).status).toBe(200);
  const issued = await desk.post(V('/invoice/issue'));
  expect(issued.status, JSON.stringify(issued.json)).toBe(200);
  expect(issued.json.number).toBe('QA-0001');
  v = (await desk.get(V())).json;
  expect(v.invoice).toMatchObject({ status: 'issued', paymentState: 'partially_paid', total: 3800, discount: 200, paid: 300, balance: 3500, billToTaxId: '29ABCDE1234F1Z5' });
  expect(v.invoice.payments).toEqual([expect.objectContaining({ method: 'deposit', amount: 300, stateLabel: 'Gateway verified' })]);
  expect((await desk.post(V('/invoice'), { items: [] })).json.error.code).toBe('ISSUED');
  // Reception sees no clinical notes and can't write them.
  expect(v.notes).toBeNull();
  expect((await desk.post(V('/plan'), { items: [] })).status).toBe(403);

  // 6 Payment: UPI needs the UTR, no more than is due; a part-payment, then the rest.
  const pay = (payments) => desk.post(V('/payments'), { payments });
  expect((await pay([{ method: 'upi', amount: 100 }])).json.error.fields).toEqual({ 'payments.0.reference': 'Enter the UTR' });
  expect((await pay([{ method: 'cash', amount: 4000 }])).json.error.fields).toEqual({ payments: 'That is more than the 3500 due' });
  const first = await pay([{ method: 'cash', amount: 1000 }, { method: 'card', amount: 500, reference: '4421' }]);
  expect(first.status, JSON.stringify(first.json)).toBe(200);
  expect(first.json.number).toMatch(/^RCP-\d{4}-0001$/);
  v = (await desk.get(V())).json;
  expect(v.invoice).toMatchObject({ paymentState: 'partially_paid', paid: 1800, balance: 2000 });
  const second = await pay([{ method: 'upi', amount: 2000, reference: 'UTR123456789' }]);
  expect(second.json.number).toMatch(/^RCP-\d{4}-0002$/);
  v = (await desk.get(V())).json;
  expect(v.invoice).toMatchObject({ paymentState: 'paid', paid: 3800, balance: 0 });
  expect(v.invoice.payments.map((p) => [p.methodLabel, p.amount, p.stateLabel])).toEqual([
    ['Deposit (online)', 300, 'Gateway verified'], ['Cash', 1000, 'Recorded offline'], ['Card (POS)', 500, 'Recorded offline'], ['UPI', 2000, 'Recorded offline'],
  ]);

  // 7 Receipts: each lists the payments up to it, with the balance after.
  expect(v.invoice.receipts.map((r) => [r.total, r.balance, r.payments.length])).toEqual([[1500, 2000, 3], [2000, 0, 4]]);
  const sent = await desk.post(V(`/receipts/${v.invoice.receipts[1].id}/send`), { channel: 'email' });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  expect(sent.json.to).toBe('priya@example.test');
  expect((await desk.post(V('/step'), { step: 7 })).status).toBe(200);

  // 8 Follow-up: remind to book later; it appears on Today's list from its date, and goes once booked.
  expect((await desk.post(V('/close'), { kind: 'remind', remindOn: todayIn() })).json.error.fields).toEqual({ remindOn: 'Choose a date after today' });
  const nextItem = (await desk.get(V())).json.followUp.nextItem;
  expect(nextItem).toMatchObject({ name: plain.name });
  expect((await desk.post(V('/close'), { kind: 'remind', remindOn: addDays(todayIn(), 30), planItemId: nextItem.id })).status).toBe(200);
  v = (await desk.get(V())).json;
  expect(v.steps.every((s) => s.done)).toBe(true);
  expect(v.followUp.recall).toMatchObject({ label: plain.name, status: 'due' });
  expect((await desk.get(at('/today'))).json.followUps).toEqual([]);
  await q(`UPDATE patient_recalls SET remind_on = now()::date - 1 WHERE patient_id = $1`, [patientId]);
  expect((await desk.get(at('/today'))).json.followUps).toEqual([expect.objectContaining({ patient: 'Priya Sharma', label: plain.name, serviceId: plain.id })]);
  expect((await desk.post(at('/appointments'), { patientId, serviceId: plain.id, mode: 'walk_in' })).status).toBe(201);
  expect((await desk.get(at('/today'))).json.followUps).toEqual([]);

  expect((await one(`SELECT array_agg(action ORDER BY created_at) AS a FROM audit_log WHERE clinic_id = $1 AND action ~ '^(visit|plan|invoice|payment|receipt)\\.'`, [c.clinicId])).a).toEqual([
    'visit.notes_changed', 'plan.propose', 'plan.accept', 'plan.revised', 'plan.accept', 'visit.signed', 'invoice.discount', 'invoice.issued', 'payment.recorded', 'payment.recorded', 'receipt.sent', 'visit.closed',
  ]);
});

test('nothing done to bill skips billing; a nurse records vitals only; restricted notes stay with their author', async ({ newClient }) => {
  const doc = await owner(newClient);
  const { id } = await bookedToday(doc, svc.plain);
  const V = (path = '') => at(`/visits/${id}${path}`);
  expect((await doc.post(V('/check-in'), { identityConfirmed: true })).status).toBe(200);

  // A nurse (assisting the owner) can record vitals, not the note; they don't see restricted notes.
  const nurse = await staff(newClient, doc, 'nurse', 'qa-visit-nurse@example.test');
  await q(`UPDATE clinic_users SET assists = ARRAY[$1::uuid] WHERE email = 'qa-visit-nurse@example.test'`, [c.ownerId]);
  expect((await nurse.post(V('/notes'), { vitals: { bp: '118/76', weight: '61' }, complaint: 'ignored' })).status).toBe(200);
  expect((await doc.post(V('/notes'), { complaint: 'Low mood', notes: 'Private session note', restricted: true, vitals: { bp: '118/76', weight: '61' } })).status).toBe(200);
  const seen = (await nurse.get(V())).json.notes;
  expect(seen).toMatchObject({ complaint: 'Low mood', notes: null, hidden: true, vitals: { bp: '118/76', weight: '61' } });
  expect((await nurse.post(V('/sign'), { items: [] })).status).toBe(403);

  // Signed with nothing ticked: no invoice; invoice, payment and receipt are skipped.
  expect((await doc.post(V('/sign'), { items: [{ serviceId: svc.plain.id, done: false }] })).json.billed).toBe(0);
  const v = (await doc.get(V())).json;
  expect(v.invoice).toBeNull();
  expect(v.steps.filter((s) => s.skipped).map((s) => s.no)).toEqual([3, 5, 6, 7]);
  expect(v.current).toBe(8);
  expect((await doc.post(V('/close'), { kind: 'none' })).status).toBe(200);
  expect((await doc.get(V())).json.visit.followUp).toEqual({ kind: 'none' });
});
