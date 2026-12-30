// An invoice outside a visit, from the patient record (B01): raised and issued at once, discounts within the role's
// limit, part-paid at the desk; and an invoice whose total is fully credited back is Cancelled.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Counter Dental', slug: 'qa-e2e-counter', ownerEmail: 'qa-counter-owner@example.test' };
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
  await q('UPDATE clinic_services SET price = 500 WHERE id = $1', [svc.plain.id]);
});
test.afterAll(() => removeClinics([C.slug]));

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}
async function reception(newClient, ownerClient) {
  const res = await ownerClient.post(at('/staff'), { name: 'Anita R', email: 'qa-counter-desk@example.test', role: 'reception', mobile: '+91 98450 23334', mobileCountry: 'IN' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Counter-Desk-2026');
  expect((await client.post(at('/auth/login'), { email: 'qa-counter-desk@example.test', password: 'Counter-Desk-2026' })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) })).status).toBe(200);
  return client;
}

test('an invoice from the patient record: issued at once, paid in part, then fully refunded and Cancelled', async ({ newClient }) => {
  const doc = await owner(newClient);
  const desk = await reception(newClient, doc);
  const p = (await doc.post(at('/patients'), { firstName: 'Kiran', lastName: 'Patel', dateOfBirth: '1985-02-01', gender: 'Male', mobile: '98450 61002', email: 'p9845061002@example.test' })).json.patient;

  const form = (await desk.get(at(`/patients/${p.id}/new-invoice`))).json;
  expect(form.patient).toMatchObject({ id: p.id, name: 'Kiran Patel' });
  expect(form.services.find((s) => s.id === svc.plain.id)).toMatchObject({ price: 500 });
  expect(form.discountLimit).toBe(5);

  const raise = (client, body) => client.post(at(`/patients/${p.id}/invoices`), body);
  expect((await raise(desk, { items: [] })).json.error.fields).toEqual({ items: 'Add an item' });
  expect((await raise(desk, { items: [{ serviceId: svc.plain.id, qty: 2, discountPct: 20 }] })).json.error.fields)
    .toEqual({ 'items.0.discountPct': 'That is 20% off. Your discount limit is 5%: a manager needs to approve it.' });
  expect((await raise(desk, { items: [{ serviceId: 'nope', qty: 0 }] })).json.error.fields).toEqual({ 'items.0.serviceId': 'Choose an item', 'items.0.qty': 'Enter 1 to 99' });
  const made = await raise(desk, { items: [{ serviceId: svc.plain.id, qty: 2 }] });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  expect(made.json.number).toMatch(/^QA-\d{4}$/);

  let view = (await desk.get(at(`/invoices/${made.json.id}`))).json;
  expect(view).toMatchObject({ patient: { id: p.id }, appointmentId: null, canPay: true });
  expect(view.invoice).toMatchObject({ status: 'issued', paymentState: 'unpaid', items: [expect.objectContaining({ name: svc.plain.name, qty: 2, price: 500 })] });
  const total = view.invoice.total;
  expect(total).toBeGreaterThanOrEqual(1000);
  expect((await one('SELECT visit_id FROM invoices WHERE id = $1', [made.json.id])).visit_id).toBeNull();
  expect((await desk.get(at('/invoices'))).json.invoices).toEqual([expect.objectContaining({ id: made.json.id, appointmentId: null, due: total })]);

  // Paid in two parts at the desk.
  const pay = (body) => desk.post(at(`/invoices/${made.json.id}/payments`), body);
  expect((await pay({ payments: [{ method: 'upi', amount: 100 }] })).json.error.fields).toEqual({ 'payments.0.reference': 'Enter the UTR' });
  expect((await pay({ payments: [{ method: 'cash', amount: total + 1 }] })).json.error.fields.payments).toMatch(/more than/);
  expect((await pay({ payments: [{ method: 'cash', amount: 400 }] })).json.number).toMatch(/^RCP-/);
  expect((await pay({ payments: [{ method: 'cash', amount: total - 400 }] })).status).toBe(200);
  view = (await desk.get(at(`/invoices/${made.json.id}`))).json;
  expect(view.invoice).toMatchObject({ paymentState: 'paid', balance: 0 });
  expect(view.invoice.receipts).toHaveLength(2);
  expect((await pay({ payments: [{ method: 'cash', amount: 1 }] })).json.error.fields.payments).toMatch(/more than the 0 due/);

  // Refunded in full: the invoice is Cancelled.
  const pays = (await desk.get(at(`/invoices/${made.json.id}/payments`))).json.payments;
  const ids = [];
  for (const x of pays) {
    const cn = await desk.post(at('/credit-notes'), { invoiceId: made.json.id, kind: 'refund', paymentId: x.id, amount: x.refundable, method: 'cash', reason: 'Billing error' });
    expect(cn.status, JSON.stringify(cn.json)).toBe(201);
    ids.push(cn.json.id);
  }
  const first = await doc.post(at(`/credit-notes/${ids[0]}/decide`), { action: 'approve', code: await freshClinicCode(c.secret, c.ownerId) });
  expect(first.json).toEqual({ status: 'approved', invoiceCancelled: false });
  const last = await doc.post(at(`/credit-notes/${ids[1]}/decide`), { action: 'approve', code: await freshClinicCode(c.secret, c.ownerId) });
  expect(last.json).toEqual({ status: 'approved', invoiceCancelled: true });
  view = (await desk.get(at(`/invoices/${made.json.id}`))).json;
  expect(view.invoice).toMatchObject({ status: 'cancelled', statusLabel: 'Cancelled' });
  expect((await pay({ payments: [{ method: 'cash', amount: 1 }] })).json.error.code).toBe('NOT_ISSUED');
  expect((await one(`SELECT meta FROM audit_log WHERE action = 'credit_note.approved' AND clinic_id = $1 ORDER BY created_at DESC LIMIT 1`, [c.clinicId])).meta)
    .toMatchObject({ invoiceCancelled: made.json.number });
});

test('a role that can only view invoices can’t raise one', async ({ newClient }) => {
  const doc = await owner(newClient);
  const desk = await reception(newClient, doc);
  const p = (await doc.post(at('/patients'), { firstName: 'Meera', lastName: 'Rao', dateOfBirth: '1990-02-01', gender: 'Female', mobile: '98450 61003', email: 'p9845061003@example.test' })).json.patient;
  await q(`UPDATE clinic_roles SET settings = settings || '{"billing.invoices": "view"}' WHERE clinic_id = $1 AND key = 'reception'`, [c.clinicId]);
  expect((await desk.get(at(`/patients/${p.id}/new-invoice`))).status).toBe(403);
  expect((await desk.post(at(`/patients/${p.id}/invoices`), { items: [{ serviceId: svc.plain.id }] })).status).toBe(403);
});

test('the "charge" rule bills a no-show at the full price, once; the deposit counts towards it', async ({ newClient }) => {
  const doc = await owner(newClient);
  await q(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{booking_rules}', coalesce(settings->'booking_rules', '{}') || '{"lateCancel": "charge", "noShowGraceMinutes": 0}') WHERE id = $1`, [c.clinicId]);
  const p = (await doc.post(at('/patients'), { firstName: 'Asha', lastName: 'Nair', dateOfBirth: '1988-02-01', gender: 'Female', mobile: '98450 61004', email: 'p9845061004@example.test' })).json.patient;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const ahead = new Date(Date.parse(`${today}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
  const r = await doc.post(at('/appointments'), { patientId: p.id, serviceId: svc.plain.id, date: ahead, time: '09:00', notify: false });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  const id = r.json.appointments[0].id;
  await q(`UPDATE appointments SET starts_at = now() - interval '5 minutes', ends_at = now() + interval '25 minutes', busy_until = now() + interval '25 minutes' WHERE id = $1`, [id]);
  await q(`INSERT INTO patient_payments (clinic_id, appointment_id, kind, amount, currency, provider, provider_ref, status, receipt_no, paid_at)
           VALUES ($1, $2, 'deposit', 100, 'INR', 'test', 'pay_test_ns', 'paid', 'DEP-NS', now())`, [c.clinicId, id]);
  const ns = await doc.post(at(`/appointments/${id}/status`), { action: 'no_show' });
  expect(ns.json, JSON.stringify(ns.json)).toMatchObject({ status: 'no_show', depositOutcome: 'kept', charged: expect.stringMatching(/^QA-\d{4}$/) });
  const inv = await one('SELECT * FROM invoices WHERE missed_appointment_id = $1', [id]);
  expect(inv).toMatchObject({ status: 'issued', number: ns.json.charged, payment_state: 'partially_paid' });
  expect(Number(inv.paid)).toBe(100);
  expect((await one('SELECT name FROM invoice_items WHERE invoice_id = $1', [inv.id])).name).toBe(`${svc.plain.name} (missed appointment)`);
  expect((await doc.get(at('/booking-rules'))).json.rules.policy).toContain('or if you miss the visit, the full price is charged');
});

test('the patient record tabs: invoices, plans and activity for one patient; Today shows what they owe', async ({ newClient }) => {
  const doc = await owner(newClient);
  const mk = async (firstName, mobile) => (await doc.post(at('/patients'), { firstName, lastName: 'Shah', dateOfBirth: '1980-02-01', gender: 'Male', mobile, email: `p${mobile.replace(/\D/g, '')}@example.test` })).json.patient;
  const a = await mk('Arjun', '98450 61005');
  const b = await mk('Bina', '98450 61006');
  const inv = (await doc.post(at(`/patients/${a.id}/invoices`), { items: [{ serviceId: svc.plain.id, qty: 1 }] })).json;
  await doc.post(at(`/patients/${b.id}/invoices`), { items: [{ serviceId: svc.plain.id, qty: 1 }] });
  expect((await doc.get(at(`/invoices?patient=${a.id}`))).json.invoices.map((i) => i.id)).toEqual([inv.id]);
  expect((await doc.get(at(`/treatment-plans?patient=${a.id}`))).json).toMatchObject({ status: 'all', plans: [] });

  const log = (await doc.get(at(`/audit?patient=${a.id}&period=365d`))).json.rows.map((r) => r.action);
  expect(log.sort()).toEqual(['invoice.issued', 'patient.registered']);
  expect(log).toHaveLength(2);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const custom = (await doc.get(at(`/audit?period=custom&from=${today}&to=${today}`))).json;
  expect(custom).toMatchObject({ period: 'custom', from: today, to: today });
  expect((await doc.get(at('/audit?period=custom&from=2020-01-01&to=2019-01-01'))).json.period).toBe('7d');

  const walk = await doc.post(at('/appointments'), { patientId: a.id, serviceId: svc.plain.id, mode: 'walk_in' });
  expect(walk.status, JSON.stringify(walk.json)).toBe(201);
  const t = (await doc.get(at('/today'))).json;
  expect(t.queue.find((x) => x.patient.id === a.id).due).toBeGreaterThanOrEqual(500);
  expect(t.newOnline).toEqual([]);
});
