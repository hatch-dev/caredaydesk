// Lab finance: each test's charge, what was paid of it and what the lab is due, through part payments of a shared
// invoice, a refund and a discount. The lab can't set its own amount; roles without the permission see nothing.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable, removePatients } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Lab Finance', slug: 'qa-e2e-labfin', ownerEmail: 'qa-labfin-owner@example.test' };
const MOBILE = '+91 98450 41301';
const PASSWORD = 'Portal-Desk-2026';
const at = (path) => `/api/clinic/${C.slug}${path}`;
const ok = (res, status = 200) => { expect(res.status, JSON.stringify(res.json)).toBe(status); return res.json; };
const who = {};
let c;
let svc;

async function enter({ email, password, secret, id }) {
  const client = await AdminClient.create(E2E.apiUrl);
  ok(await client.post(at('/auth/login'), { email, password }));
  ok(await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, id) }));
  return client;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await resetAuthState();
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const { secret } = await enrollAdmin();
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  c = await clinicWithOwner(admin.ctx, C);
  await admin.dispose();
  svc = await makeBookable(c);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 20 WHERE clinic_id = $1', [c.clinicId]);
  who.owner = await enter({ email: C.ownerEmail, password: OWNER_PASSWORD, secret: c.secret, id: c.ownerId });
  for (const [i, role] of ['reception', 'lab', 'finance'].entries()) {
    const email = `qa-labfin-${role}@example.test`;
    const { staff } = ok(await who.owner.post(at('/staff'), { name: `QA ${role}`, email, role, mobile: `+91 98450 5310${i}`, mobileCountry: 'IN' }), 201);
    const fresh = await AdminClient.create(E2E.apiUrl);
    const { secret: s } = await acceptInvite(fresh.ctx, staff.id, PASSWORD);
    await fresh.dispose();
    who[role] = await enter({ email, password: PASSWORD, secret: s, id: staff.id });
  }
});
test.afterAll(async () => {
  for (const x of Object.values(who)) await x.dispose();
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
});

test('each test’s charge, payments and what the lab is due', async () => {
  test.setTimeout(90_000);
  const report = async (role = 'lab', query = '') => ok(await who[role].get(at(`/lab/finance${query}`)));
  const row = (r, name) => r.rows.find((x) => x.test === name);
  const near = (n) => expect.closeTo(n, 5);

  // The amounts: agreed by whoever runs the clinic, not by the lab.
  const cbc = ok(await who.lab.post(at('/lab/tests'), { name: 'Blood count', sampleType: 'Blood', price: 350, labAmount: 1 }), 201).test;
  expect(cbc.labAmount).toBeNull();
  const xray = ok(await who.lab.post(at('/lab/tests'), { name: 'Chest X-ray', category: 'imaging', price: 500 }), 201).test;
  const put = (role, t, extra) => who[role].put(at(`/lab/tests/${t.id}`), { ...t, ...extra });
  expect((await put('owner', xray, { labAmount: 501 })).error.fields).toEqual({ labAmount: 'More than the price' });
  expect(ok(await put('owner', xray, { labAmount: 300 })).test.labAmount).toBe(300);
  expect(ok(await put('lab', xray, { labAmount: 500, preparation: 'Remove metal' })).test).toMatchObject({ labAmount: 300, preparation: 'Remove metal' });
  expect((await put('lab', xray, { price: 200 })).error.fields.price).toContain('The lab is due 300');

  // Ordered: nothing yet. Accepted: charged, but not billed.
  const { patient } = ok(await who.reception.post(at('/patients'), { firstName: 'Asha', lastName: 'Rao', dateOfBirth: '1988-02-03', gender: 'Female', mobile: '98450 41301', email: 'p9845041301@example.test' }), 201);
  const order = ok(await who.owner.post(at(`/patients/${patient.id}/lab-orders`), { tests: [cbc.id, xray.id], priority: 'routine' }), 201);
  expect((await report()).totals.count).toBe(0);
  ok(await who.lab.post(at(`/lab/orders/${order.id}/accept`)));
  let r = await report();
  expect(r.totals).toMatchObject({ count: 2, amount: 850, paid: 0, unpaid: 850, notBilled: 850, payable: 650, earned: 0, pending: 650 });
  expect(row(r, 'Chest X-ray')).toMatchObject({ state: 'to_bill', amount: 500, payable: 300, agreed: true, patient: 'Asha Rao', orderNo: order.number, invoiceNo: null });
  // A later change of the test doesn't touch what was ordered.
  ok(await put('owner', xray, { labAmount: 400 }));
  expect(row(await report(), 'Chest X-ray').payable).toBe(300);

  // On one invoice with a consultation: 333 + 350 + 500 = 1183.
  const charges = ok(await who.reception.get(at(`/patients/${patient.id}/new-invoice`))).charges.map((x) => x.id);
  const inv = ok(await who.owner.post(at(`/patients/${patient.id}/invoices`), { items: [{ serviceId: svc.plain.id, qty: 1, price: 333 }], charges }), 201);
  const invoiceId = inv.invoice?.id ?? inv.id;
  r = await report();
  expect(r.totals).toMatchObject({ amount: 850, paid: 0, unpaid: 850, notBilled: 0 });
  expect(row(r, 'Blood count').state).toBe('unpaid');

  const pay = async (amount) => ok(await who.reception.post(at(`/invoices/${invoiceId}/payments`), { payments: [{ method: 'cash', amount }] }));
  await pay(500);
  r = await report();
  // 500 of 1183: the first line 140.74, then 147.93 and 211.33, which add up to 500 exactly.
  expect(row(r, 'Blood count')).toMatchObject({ state: 'part', paid: near(147.93), unpaid: near(202.07), payable: 350, earned: near(147.93), paidBy: 'Cash' });
  expect(row(r, 'Chest X-ray')).toMatchObject({ state: 'part', paid: near(211.33), unpaid: near(288.67), payable: 300, earned: near(126.8), pending: near(173.2) });
  expect(r.totals.paid + r.totals.unpaid).toBeCloseTo(850, 5);
  expect(r.totals.earned + r.totals.pending).toBeCloseTo(650, 5);

  await pay(683);
  r = await report();
  expect(r.totals).toMatchObject({ amount: 850, paid: 850, unpaid: 0, payable: 650, earned: 650, pending: 0 });
  expect(r.rows.map((x) => x.state)).toEqual(['paid', 'paid']);

  // Handed over to the lab: by finance or the owner, never by the lab, and never more than it is due.
  const payout = (role, extra = {}) => who[role].post(at('/lab/finance/payouts'), { amount: 400, paidOn: r.range.today, method: 'bank', reference: 'UTR-1', ...extra });
  expect((await payout('lab')).status).toBe(403);
  expect((await payout('reception')).status).toBe(403);
  expect((await payout('finance', { amount: '', method: '', paidOn: '2999-01-01' })).error.fields).toEqual({ amount: 'Enter the amount', method: 'Choose how it was paid', paidOn: 'Choose today or an earlier day' });
  expect((await payout('finance', { reference: '' })).error.fields).toEqual({ reference: 'Enter the reference number' });
  expect((await payout('finance', { amount: 650.01 })).error.fields.amount).toContain('At most 650');
  // Two at once for the same balance: only one goes through.
  const both = await Promise.all([payout('finance'), payout('owner')]);
  expect(both.map((x) => x.status).sort()).toEqual([201, 422]);
  ok(await payout('finance', { amount: 250, method: 'cash', reference: '' }), 201);
  r = await report();
  expect(r.balance).toEqual({ earned: 650, paid: 650, owed: 0, most: 0 });
  expect(r).toMatchObject({ canPay: false, paidToLab: 650 });
  expect((await report('finance')).canPay).toBe(true);
  // Each is an expense too: the owner's counts at once, anyone else's waits for approval.
  const spending = async () => ok(await who.owner.get(at('/expenses')));
  const summary = async () => ok(await who.owner.get(at('/finance/summary')));
  let ex = (await spending()).expenses;
  expect(ex).toHaveLength(2);
  const [first] = r.payouts.filter((p) => p.methodLabel !== 'Cash');
  expect(first.expense).toBeNull(); // not shown to the lab
  const byFinance = ex.find((x) => x.amount === 250);
  expect(byFinance).toMatchObject({ category: 'Lab and outside services', vendor: 'Laboratory', status: 'submitted', method: 'Cash', canEdit: false, spentOn: r.range.today });
  const changed = (await who.finance.put(at(`/expenses/${byFinance.id}`), { category: 'Other', vendor: 'X', amount: 1, spentOn: r.range.today })).error;
  expect(changed.code).toBe('LAB_PAYMENT');
  expect((await who.owner.post(at(`/expenses/${byFinance.id}/decide`), { action: 'clarify', note: 'Why?' })).error.code).toBe('LAB_PAYMENT');
  const counted = both[1].status === 201 ? 400 : 0;
  expect((await summary()).expenses).toBe(counted);
  ok(await who.owner.post(at(`/expenses/${byFinance.id}/decide`), { action: 'approve' }));
  expect(await summary()).toMatchObject({ expenses: counted + 250, waiting: { total: 400 - counted } });
  expect((await payout('owner', { amount: 1 })).error.fields.amount).toBe('The lab isn’t due anything more');
  // One entered by mistake: a reason is needed, once, and the balance comes back.
  const cash = r.payouts.find((p) => p.methodLabel === 'Cash');
  const remove = (role, reason) => who[role].post(at(`/lab/finance/payouts/${cash.id}/remove`), { reason });
  expect((await remove('lab', 'x')).status).toBe(403);
  expect((await remove('finance', '')).error.fields.reason).toBe('Say why it is removed');
  ok(await remove('finance', 'Entered twice'));
  expect((await remove('finance', 'Entered twice')).status).toBe(409);
  r = await report();
  expect(r.balance).toMatchObject({ paid: 400, owed: 250 });
  ex = (await spending()).expenses.find((x) => x.id === byFinance.id);
  expect(ex).toMatchObject({ status: 'rejected', decisionNote: `${cash.number} was removed: Entered twice` });
  expect((await summary()).expenses).toBe(counted);
  expect(r.payouts.find((p) => p.id === cash.id)).toMatchObject({ removed: true, removeReason: 'Entered twice' });
  expect((await report('lab', '?period=last'))).toMatchObject({ payouts: [], paidToLab: 0, balance: { paid: 400, owed: 250 } });

  // Half of the invoice goes back: the tests' charge and the lab's amount fall in step.
  const [payment] = ok(await who.owner.get(at(`/invoices/${invoiceId}/payments`))).payments.filter((p) => p.amount === 683);
  const cn = ok(await who.reception.post(at('/credit-notes'), { invoiceId, kind: 'refund', paymentId: payment.id, about: 'all', amount: 591.5, method: 'cash', reason: 'Billing error' }), 201);
  expect((await report()).totals.paid).toBe(850); // asked for, not approved
  ok(await who.owner.post(at(`/credit-notes/${cn.id}/decide`), { action: 'approve', code: await freshClinicCode(c.secret, c.ownerId) }));
  r = await report();
  expect(r.totals).toMatchObject({ amount: near(425), paid: near(425), unpaid: 0, payable: near(325), earned: near(325), pending: 0 });
  expect(row(r, 'Chest X-ray').refunded).toBeCloseTo(250, 1);
  expect(r.balance).toMatchObject({ earned: near(325), paid: 400, owed: near(-75), most: 0 }); // paid ahead

  // A second invoice, half paid: 333 + 350 + 500, of which 591.50 is in.
  const again = ok(await who.owner.post(at(`/patients/${patient.id}/lab-orders`), { tests: [cbc.id, xray.id], priority: 'routine' }), 201);
  ok(await who.lab.post(at(`/lab/orders/${again.id}/accept`)));
  const more = ok(await who.reception.get(at(`/patients/${patient.id}/new-invoice`))).charges.map((x) => x.id);
  const second = ok(await who.owner.post(at(`/patients/${patient.id}/invoices`), { items: [{ serviceId: svc.plain.id, qty: 1, price: 333 }], charges: more }), 201);
  const id2 = second.invoice?.id ?? second.id;
  ok(await who.reception.post(at(`/invoices/${id2}/payments`), { payments: [{ method: 'cash', amount: 591.5 }] }));
  const of2 = async (name) => { const x = (await report()).rows.find((y) => y.orderNo === again.number && y.test === name); return { amount: x.amount, paid: x.paid, unpaid: x.unpaid, payable: x.payable, earned: x.earned, refunded: x.refunded }; };
  const before = { cbc: await of2('Blood count'), xray: await of2('Chest X-ray') };
  expect(before.cbc).toMatchObject({ amount: 350, paid: 175, unpaid: 175, payable: 350, earned: 175 });
  // Asked what it is for, and no more than that comes to.
  const form2 = ok(await who.reception.get(at(`/invoices/${id2}/payments`)));
  expect(form2.about.map((o) => [o.label, o.most])).toEqual([['Blood count', 350], ['Chest X-ray', 500], ['Other treatments, not a lab test', 333], ['Everything on the invoice', 1183]]);
  const refund = async (extra) => who.reception.post(at('/credit-notes'), { invoiceId: id2, kind: 'refund', paymentId: form2.payments[0].id, method: 'cash', reason: 'Billing error', ...extra });
  expect((await refund({ amount: 100 })).error.fields).toEqual({ about: 'Choose what it is for' });
  expect((await refund({ amount: 400, about: 'other' })).error.fields).toEqual({ amount: 'At most 333 is left for this' });
  const approve = async (x) => ok(await who.owner.post(at(`/credit-notes/${x.id}/decide`), { action: 'approve', code: await freshClinicCode(c.secret, c.ownerId) }));
  // For another treatment: nothing changes for the lab, even on a bill that is only half paid.
  await approve(ok(await refund({ amount: 100, about: 'other' }), 201));
  expect({ cbc: await of2('Blood count'), xray: await of2('Chest X-ray') }).toEqual(before);
  // One from before this was asked: the same, as long as the other treatments can take it.
  await q("UPDATE credit_notes SET about = NULL WHERE invoice_id = $1", [id2]);
  expect({ cbc: await of2('Blood count'), xray: await of2('Chest X-ray') }).toEqual(before);
  // For the blood count: only that one goes down.
  await approve(ok(await refund({ amount: 50, about: form2.about[0].key }), 201));
  expect(await of2('Blood count')).toEqual({ amount: 300, paid: 125, unpaid: 175, payable: 300, earned: 125, refunded: 50 });
  expect(await of2('Chest X-ray')).toEqual(before.xray);
  expect(ok(await who.reception.get(at(`/invoices/${id2}`))).invoice.balance).toBeCloseTo(175 + 250 + 166.5, 5);

  // By test, by period, and who may see it.
  r = await report();
  expect(r.tests.map((t) => [t.test, t.count])).toEqual([['Chest X-ray', 2], ['Blood count', 2]]);
  expect((await report('finance', '?period=last')).totals.count).toBe(0);
  expect((await report('owner', '?period=all')).totals.count).toBe(4);
  expect((await report('finance')).opensOrders).toBe(false);
  expect(JSON.stringify(r)).not.toMatch(/results|components/);
  for (const [m, p] of [['get', '/lab/finance'], ['post', '/lab/finance/export']]) expect((await who.reception[m](at(p))).status).toBe(403);
  expect(ok(await who.lab.post(at('/lab/finance/export'), { period: 'month' })).rows).toHaveLength(4);
  expect(await q(`SELECT meta->>'rows' AS n FROM audit_log WHERE clinic_id = $1 AND action = 'lab.finance_exported'`, [c.clinicId])).toEqual([{ n: '4' }]);
  ok(await who.owner.put(at('/modules'), { lab: false }));
  expect((await who.lab.get(at('/lab/finance'))).error.code).toBe('MODULE_OFF');
});
