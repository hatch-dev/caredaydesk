// Billing through the API: the Invoices list, credit notes and refunds (B03: request, approve with the manager's own
// 2-step code, reject with a reason, pay out an offline refund, a credit kept as an advance and used on the next
// invoice), and the day's collections (B04: totals by method, reconcile, mismatch, close the day, locked after).
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Billing Dental', slug: 'qa-e2e-billing', ownerEmail: 'qa-billing-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let c;
let svc;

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
test.afterAll(() => removeClinics([C.slug]));

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}
async function reception(newClient, ownerClient) {
  const res = await ownerClient.post(at('/staff'), { name: 'Anita R', email: 'qa-billing-desk@example.test', role: 'reception', mobile: '+91 98450 23333', mobileCountry: 'IN' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Billing-Desk-2026');
  expect((await client.post(at('/auth/login'), { email: 'qa-billing-desk@example.test', password: 'Billing-Desk-2026' })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) })).status).toBe(200);
  return client;
}

/** A walk-in for `patientId`, checked in, signed with the booked service done, and the invoice issued. */
async function billedVisit(doc, patientId, service, { deposit = 0 } = {}) {
  const walk = await doc.post(at('/appointments'), { patientId, serviceId: service.id, mode: 'walk_in' });
  expect(walk.status, JSON.stringify(walk.json)).toBe(201);
  const id = walk.json.appointments[0].id;
  if (deposit) {
    await q(`INSERT INTO patient_payments (clinic_id, appointment_id, kind, amount, currency, provider, provider_ref, status, receipt_no, paid_at)
             VALUES ($1, $2, 'deposit', $3, 'INR', 'test', 'pay_test_1', 'paid', 'DEP-1', now())`, [c.clinicId, id, deposit]);
  }
  const V = (path = '') => at(`/visits/${id}${path}`);
  expect((await doc.post(V('/check-in'), { identityConfirmed: true })).status).toBe(200);
  expect((await doc.post(V('/sign'), { items: [{ serviceId: service.id, done: true }] })).status).toBe(200);
  const issued = await doc.post(V('/invoice/issue'));
  expect(issued.status, JSON.stringify(issued.json)).toBe(200);
  // Let the practitioner see the next walk-in.
  await q(`UPDATE appointments SET starts_at = starts_at - interval '3 hours', ends_at = ends_at - interval '3 hours', busy_until = busy_until - interval '3 hours' WHERE id = $1`, [id]);
  return { id, V, invoice: (await doc.get(V())).json.invoice };
}

test('credit notes and refunds, advances, and the day’s collections', async ({ newClient }) => {
  const doc = await owner(newClient);
  const desk = await reception(newClient, doc);
  const p = (await doc.post(at('/patients'), { firstName: 'Kiran', lastName: 'Patel', dateOfBirth: '1985-02-01', gender: 'Male', mobile: '98450 61001', email: 'p9845061001@example.test' })).json.patient;

  // A 4500 visit: 300 deposit online, then 1000 cash and 3200 UPI at the desk.
  const v1 = await billedVisit(doc, p.id, svc.withDeposit, { deposit: 300 });
  expect((await desk.post(v1.V('/payments'), { payments: [{ method: 'cash', amount: 1000 }, { method: 'upi', amount: 3200, reference: 'UTR40291187' }] })).status).toBe(200);

  // The Invoices list.
  let list = (await desk.get(at('/invoices'))).json;
  expect(list.invoices).toEqual([expect.objectContaining({ number: 'QA-0001', paymentStateLabel: 'Paid', total: 4500, due: 0, patient: expect.objectContaining({ name: 'Kiran Patel' }) })]);
  expect((await desk.get(at('/invoices?show=owing'))).json.invoices).toEqual([]);
  expect((await desk.get(at('/invoices?q=qa-0001'))).json.invoices).toHaveLength(1);
  expect((await desk.get(at('/invoices?q=nobody'))).json.invoices).toHaveLength(0);

  // B03 requests (reception): the payments and what is left on each.
  const pays = (await desk.get(at(`/invoices/${v1.invoice.id}/payments`))).json.payments;
  expect(pays.map((x) => [x.method, x.refundable, x.gateway])).toEqual([['deposit', 300, true], ['cash', 1000, false], ['upi', 3200, false]]);
  const [dep, cash, upi] = pays;
  const ask = (body) => desk.post(at('/credit-notes'), { invoiceId: v1.invoice.id, kind: 'refund', reason: 'Billing error', ...body });
  expect((await ask({ paymentId: cash.id, amount: 100, method: 'gateway' })).json.error.fields).toEqual({ method: 'Only an online payment can go back through the gateway' });
  expect((await ask({ paymentId: dep.id, amount: 400, method: 'gateway' })).json.error.fields).toEqual({ amount: 'At most 300 of this payment is left' });
  expect((await ask({ paymentId: dep.id, amount: 50, method: 'cash', reason: 'Other' })).json.error.fields).toEqual({ note: 'Say why' });
  const cn1 = await ask({ paymentId: dep.id, amount: 300, method: 'gateway', reason: 'Cancelled within policy', note: 'Patient cancelled 2 days ahead' });
  expect(cn1.status, JSON.stringify(cn1.json)).toBe(201);
  expect(cn1.json.number).toBe('CN-0001');
  const cn2 = await ask({ paymentId: cash.id, amount: 200, kind: 'credit', reason: 'Goodwill' });
  const cn3 = await ask({ paymentId: upi.id, amount: 100, method: 'cash' });
  expect([cn2.json.number, cn3.json.number]).toEqual(['CN-0002', 'CN-0003']);
  // Pending requests count against what is left.
  expect((await ask({ paymentId: dep.id, amount: 1, method: 'gateway' })).json.error.fields).toEqual({ amount: 'This payment is already fully refunded or credited' });
  let page = (await desk.get(at('/refunds'))).json;
  expect(page.pending.map((x) => [x.number, x.amount, x.statusLabel, x.requestedBy])).toEqual([
    ['CN-0001', 300, 'Waiting for approval', 'Anita R'], ['CN-0002', 200, 'Waiting for approval', 'Anita R'], ['CN-0003', 100, 'Waiting for approval', 'Anita R'],
  ]);
  expect(page).toMatchObject({ canRequest: true, canApprove: false });
  expect((await desk.post(at(`/credit-notes/${cn1.json.id}/decide`), { action: 'approve' })).status).toBe(403);

  // The manager (owner) decides: approving needs their own 2-step code.
  const decide = (id, body) => doc.post(at(`/credit-notes/${id}/decide`), body);
  expect((await decide(cn1.json.id, { action: 'approve', code: '000000' })).json.error.fields).toEqual({ code: "That code didn't work. Codes change every 30 seconds." });
  expect((await decide(cn1.json.id, { action: 'approve', code: await freshClinicCode(c.secret, c.ownerId) })).json.status).toBe('refunded');
  expect((await one(`SELECT status FROM patient_payments WHERE clinic_id = $1`, [c.clinicId])).status).toBe('refunded');
  expect((await decide(cn2.json.id, { action: 'reject' })).json.error.fields).toEqual({ reason: 'Say why it is rejected' });
  expect((await decide(cn2.json.id, { action: 'reject', reason: 'Outside policy' })).json.status).toBe('rejected');
  expect((await decide(cn3.json.id, { action: 'approve', code: await freshClinicCode(c.secret, c.ownerId) })).json.status).toBe('approved');
  // An offline refund is paid out with a reference.
  expect((await desk.post(at(`/credit-notes/${cn3.json.id}/pay-out`), {})).json.error.fields).toEqual({ reference: 'Enter the receipt number or UTR' });
  expect((await desk.post(at(`/credit-notes/${cn3.json.id}/pay-out`), { reference: 'RF-0012' })).status).toBe(200);
  // A credit kept as an advance.
  const cn4 = await desk.post(at('/credit-notes'), { invoiceId: v1.invoice.id, kind: 'credit', paymentId: cash.id, amount: 200, reason: 'Goodwill' });
  expect((await decide(cn4.json.id, { action: 'approve', code: await freshClinicCode(c.secret, c.ownerId) })).json.status).toBe('credited');
  page = (await desk.get(at('/refunds'))).json;
  expect(page.pending).toEqual([]);
  expect(page.recent.map((x) => [x.number, x.statusLabel])).toEqual(expect.arrayContaining([
    ['CN-0001', 'Refunded · gateway confirmed'], ['CN-0002', 'Rejected'], ['CN-0003', 'Refunded · recorded offline'], ['CN-0004', 'Kept as advance'],
  ]));
  expect(await one('SELECT paid, refunded, credited, payment_state FROM invoices WHERE id = $1', [v1.invoice.id])).toEqual({ paid: '4500.00', refunded: '400.00', credited: '600.00', payment_state: 'part_refunded' });
  expect((await doc.get(at(`/patients/${p.id}`))).json.billing).toEqual({ due: 0, advance: 200 });

  // The advance is taken off the next invoice.
  const v2 = await billedVisit(doc, p.id, svc.plain);
  expect(v2.invoice).toMatchObject({ total: 500, paid: 200, balance: 300, paymentState: 'partially_paid' });
  expect(v2.invoice.payments).toEqual([expect.objectContaining({ method: 'credit', amount: 200, reference: 'CN-0004' })]);
  expect((await doc.get(at(`/patients/${p.id}`))).json.billing).toEqual({ due: 300, advance: 0 });
  expect((await desk.get(at('/invoices?show=owing'))).json).toMatchObject({ owing: { count: 1, due: 300 } });

  // B04 the day: desk payments, the online deposit and the refunds paid out today, by method.
  let day = (await desk.get(at('/collections'))).json;
  expect(day.rows.map((r) => [r.methodLabel, r.amount, r.stateLabel])).toEqual([
    ['Online', 300, 'Gateway verified'], ['Cash', 1000, 'Recorded offline'], ['UPI', 3200, 'Recorded offline'],
    ['Refund · Back through the gateway', -300, 'Gateway confirmed'], ['Refund · Cash', -100, 'Paid out'],
  ]);
  expect(day.totals).toEqual({ cash: 900, upi: 3200, card: 0, bank: 0, online: 0 });
  expect(day).toMatchObject({ counts: { unreconciled: 2, mismatch: 0 }, closed: null, canReconcile: false });
  const [cashRow, upiRow] = day.rows.filter((r) => r.reconcilable);
  expect((await desk.post(at('/collections/reconcile'), { ids: [cashRow.id] })).status).toBe(403);

  // The manager matches the cash, flags the UPI, and closes the day with the drawer count.
  expect((await doc.post(at('/collections/close'), { date: day.date, cashCounted: 850 })).json.error.code).toBe('UNRECONCILED');
  expect((await doc.post(at('/collections/reconcile'), { ids: [cashRow.id] })).json.count).toBe(1);
  expect((await doc.post(at('/collections/mismatch'), { id: upiRow.id })).json.error.fields).toEqual({ note: 'Say what doesn’t match (e.g. bank shows 90)' });
  expect((await doc.post(at('/collections/mismatch'), { id: upiRow.id, note: 'bank shows 3100' })).status).toBe(200);
  expect((await doc.post(at('/collections/close'), { date: day.date })).json.error.fields).toEqual({ cashCounted: 'Enter the cash counted in the drawer' });
  expect((await doc.post(at('/collections/close'), { date: day.date, cashCounted: 850 })).json.cashOver).toBe(-50);
  day = (await doc.get(at('/collections'))).json;
  expect(day.counts).toMatchObject({ unreconciled: 0, mismatch: 1 });
  expect(day.closed).toMatchObject({ cashCounted: 850, cashExpected: 900, cashOver: -50, by: 'Dr QA Owner' });
  // The drawer is compared with the whole day, also when the list is filtered to one person.
  expect((await doc.get(at(`/collections?staff=${c.ownerId}`))).json.closed).toMatchObject({ cashExpected: 900, cashOver: -50 });
  expect(day.rows.find((r) => r.id === upiRow.id).stateLabel).toBe('Mismatch · bank shows 3100');

  // Closed: locked.
  expect((await doc.post(at('/collections/close'), { date: day.date, cashCounted: 850 })).json.error.code).toBe('CLOSED');
  expect((await doc.post(at('/collections/reconcile'), { ids: [upiRow.id] })).json.error.code).toBe('DAY_CLOSED');
  expect((await desk.post(v2.V('/payments'), { payments: [{ method: 'cash', amount: 300 }] })).json.error.code).toBe('DAY_CLOSED');

  expect((await one(`SELECT array_agg(action ORDER BY created_at) AS a FROM audit_log WHERE clinic_id = $1 AND action ~ '^(credit_note|payments?|day)\\.'`, [c.clinicId])).a).toEqual([
    'payment.recorded', 'credit_note.requested', 'credit_note.requested', 'credit_note.requested', 'credit_note.approved', 'credit_note.rejected', 'credit_note.approved',
    'credit_note.paid_out', 'credit_note.requested', 'credit_note.approved', 'payments.reconciled', 'payment.mismatch', 'day.closed',
  ]);
});
