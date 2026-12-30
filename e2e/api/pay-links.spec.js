// Payment links (FD-17, BL-11): a deposit for a desk booking and an invoice's balance, paid on a page that opens without
// an account. Only the gateway's event marks them paid; a newer link replaces the older one; a deposit that comes after
// the booking was cancelled goes back in full.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, makeBookable } from '../support/portal.js';

freshApiServerPerFile();
const todayIn = (tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const C = { name: 'QA Paylink Dental', slug: 'qa-e2e-paylink', ownerEmail: 'qa-paylink-owner@example.test' };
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
  await q('UPDATE clinic_services SET price = 500 WHERE id = $1', [svc.plain.id]);
});
test.afterAll(() => removeClinics([C.slug]));

const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};
const gateway = (on) => q(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{payments}', $2::jsonb) WHERE id = $1`, [c.clinicId, JSON.stringify(on ? { online: { provider: 'test', status: 'connected' } } : {})]);
/** The token in the last payment link message. */
const lastToken = async () => (await one(`SELECT body FROM message_log WHERE clinic_id = $1 AND template = 'payment_link' ORDER BY created_at DESC LIMIT 1`, [c.clinicId])).body.match(/\/pay\/([\w-]+)/)[1];

test('an invoice and a deposit paid from a link', async ({ newClient }) => {
  const desk = await newClient();
  ok(await desk.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD }));
  ok(await desk.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) }));
  const phone = await newClient(); // nobody signed in
  const page = async (token) => ok(await phone.get(P(`/pay/${token}`))).link;
  const pay = async (token, outcome) => {
    const { url } = ok(await phone.post(P(`/pay/${token}`)));
    const id = url.match(/\/pay\/test\/([0-9a-f-]{36})\?link=/)[1];
    return ok(await phone.post(P(`/test-gateway/${id}`), { outcome }));
  };
  const p = ok(await desk.post(at('/patients'), { firstName: 'Kiran', lastName: 'Patel', dateOfBirth: '1985-02-01', gender: 'Male', mobile: '98450 61882', email: 'p9845061882@example.test', prefs: { whatsapp: false, sms: true, email: false } }), 201).patient;

  // ---- an invoice
  const inv = ok(await desk.post(at(`/patients/${p.id}/invoices`), { items: [{ serviceId: svc.plain.id, qty: 1 }] }), 201);
  await gateway(false);
  expect((await desk.post(at(`/invoices/${inv.id}/pay-link`))).json.error.code).toBe('NO_ONLINE_PAYMENTS');
  expect(ok(await desk.get(at(`/invoices/${inv.id}`))).canSendLink).toBe(false);
  await gateway(true);
  const due = ok(await desk.get(at(`/invoices/${inv.id}`))).invoice.balance;
  expect(ok(await desk.post(at(`/invoices/${inv.id}/pay-link`)))).toEqual({ sent: 'SMS', amount: due });
  const first = await lastToken();
  expect(await page(first)).toMatchObject({ status: 'open', amount: due, canPay: true, kind: 'invoice', invoice: inv.number, patient: 'Kiran', clinic: { name: C.name } });
  // Sent again: the first link stops working.
  ok(await desk.post(at(`/invoices/${inv.id}/pay-link`)));
  const second = await lastToken();
  expect(second).not.toBe(first);
  expect((await page(first)).status).toBe('closed');
  expect((await phone.post(P(`/pay/${first}`))).json.error.code).toBe('LINK_CLOSED');
  // Declined, then the bank is confirming (no second payment meanwhile), then paid.
  expect((await pay(second, 'failed')).status).toBe('failed');
  expect((await page(second)).status).toBe('open');
  expect((await pay(second, 'pending')).status).toBe('pending');
  expect((await phone.post(P(`/pay/${second}`))).json.error.code).toBe('LINK_CLOSED');
  expect(ok(await desk.get(at(`/invoices/${inv.id}`)))).toMatchObject({ invoice: { paymentState: 'unpaid' }, payLink: { status: 'pending', via: 'SMS' } });
  const waiting = await one(`SELECT id FROM patient_payments WHERE clinic_id = $1 AND status = 'pending'`, [c.clinicId]);
  ok(await phone.post(P(`/test-gateway/${waiting.id}`), { outcome: 'paid' }));
  expect(await page(second)).toMatchObject({ status: 'paid', receiptNo: expect.any(String), canPay: false });
  expect(ok(await desk.get(at(`/invoices/${inv.id}`))).invoice).toMatchObject({ paymentState: 'paid', balance: 0 });
  expect((await desk.post(at(`/invoices/${inv.id}/pay-link`))).json.error.code).toBe('NOTHING_DUE');
  expect((await phone.get(P('/pay/not-a-real-token-at-all-000'))).status).toBe(404);

  // ---- a deposit with a desk booking
  const day = addDays(todayIn(), 6);
  const book = (time, depositAmount) => desk.post(at('/appointments'), { patientId: p.id, serviceId: svc.plain.id, practitionerId: 'any', date: day, time, notify: false, depositAmount });
  expect((await book('10:00', '900')).json.error.fields).toEqual({ depositAmount: 'At most the price (500)' });
  const made = ok(await book('10:00', '200'), 201);
  expect(made.payLink).toEqual({ sent: 'SMS', amount: 200 });
  const dep = await lastToken();
  expect(await page(dep)).toMatchObject({ status: 'open', amount: 200, kind: 'deposit', visit: expect.stringContaining('10:00') });
  // Moved meanwhile: the link follows the booking.
  const moved = ok(await desk.post(at('/appointments'), { patientId: p.id, rescheduleOf: made.appointments[0].id, serviceId: svc.plain.id, practitionerId: 'any', date: day, time: '11:00', rescheduleReason: 'Patient asked', notify: false }), 201).appointments[0];
  expect((await page(dep)).visit).toContain('11:00');
  expect((await pay(dep, 'paid')).status).toBe('paid');
  const panel = ok(await desk.get(at(`/appointments/${moved.id}`))).appointment;
  expect(panel).toMatchObject({ deposit: { amount: 200, status: 'paid' }, depositLink: null, status: 'confirmed' });
  expect((await desk.post(at(`/appointments/${moved.id}/deposit-link`), { depositAmount: 100 })).json.error.code).toBe('ALREADY_PAID');

  // Asked for later, then the booking is cancelled while the bank confirms: the money goes back and the patient is told.
  const other = ok(await book('12:00', null), 201).appointments[0];
  expect(ok(await desk.get(at(`/appointments/${other.id}`))).appointment).toMatchObject({ payLink: null, depositLink: { suggested: expect.anything() } });
  expect((await desk.post(at(`/appointments/${other.id}/deposit-link`), { depositAmount: '' })).json.error.fields).toEqual({ depositAmount: 'Enter the amount' });
  ok(await desk.post(at(`/appointments/${other.id}/deposit-link`), { depositAmount: 150 }));
  const late = await lastToken();
  expect((await pay(late, 'pending')).status).toBe('pending');
  ok(await desk.post(at(`/appointments/${other.id}/status`), { action: 'cancel', reason: 'Clinic closed' }));
  const pending = await one(`SELECT id FROM patient_payments WHERE clinic_id = $1 AND status = 'pending'`, [c.clinicId]);
  expect(ok(await phone.post(P(`/test-gateway/${pending.id}`), { outcome: 'paid' })).status).toBe('refunded');
  expect(await page(late)).toMatchObject({ status: 'refunded', reason: 'The booking had changed' });
  expect((await one(`SELECT body FROM message_log WHERE clinic_id = $1 AND template = 'late_refund'`, [c.clinicId])).body).toContain('the full amount is refunded');
});
