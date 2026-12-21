// Patient portal Bills & records (P09) through the API: bills for everyone on the account, the balance paid online
// through the test gateway (pending, paid, a bill that changed meanwhile), receipts, a treatment plan accepted or
// declined in the portal and recorded for the clinic, and signed forms. Nothing of another account is visible.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, makeBookable, removePatients, signInPatient } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Bills Dental', slug: 'qa-e2e-bills', ownerEmail: 'qa-bills-owner@example.test' };
const MOBILES = ['+91 98450 72001', '+91 98450 72002'];
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let c;

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  await makeBookable(c);
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
});

const ok = async (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};

/** A patient of the clinic on this account. */
async function person(mobile, name, relation = 'self') {
  const acc = await one('SELECT id FROM patient_accounts WHERE mobile = $1', [mobile]);
  const p = await one(`INSERT INTO patients (account_id, name, relation) VALUES ($1, $2, $3) RETURNING id`, [acc.id, name, relation]);
  await q('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2)', [c.clinicId, p.id]);
  return p.id;
}
/** An issued invoice: one line, `paid` already paid at the desk. */
async function bill(patientId, number, item, qty, total, paid = 0, daysAgo = 1) {
  const state = paid >= total ? 'paid' : paid > 0 ? 'partially_paid' : 'unpaid';
  const inv = await one(
    `INSERT INTO invoices (clinic_id, patient_id, number, status, payment_state, subtotal, total, paid, issued_at)
     VALUES ($1, $2, $3, 'issued', $4, $5, $5, $6, now() - make_interval(days => $7)) RETURNING id`,
    [c.clinicId, patientId, number, state, total, paid, daysAgo],
  );
  await q('INSERT INTO invoice_items (invoice_id, name, qty, price, amount) VALUES ($1, $2, $3, $4, $5)', [inv.id, item, qty, total / qty, total]);
  if (paid > 0) {
    const r = await one(`INSERT INTO receipts (clinic_id, invoice_id, number, total, balance) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [c.clinicId, inv.id, `RCP-${number}`, paid, total - paid]);
    await q(`INSERT INTO invoice_payments (clinic_id, invoice_id, receipt_id, method, amount, reference) VALUES ($1, $2, $3, 'cash', $4, '')`, [c.clinicId, inv.id, r.id, paid]);
  }
  return inv.id;
}

test('bills for the family, paying the balance online, receipts, and what another account sees', async ({ newClient }) => {
  const priya = await newClient();
  await signInPatient(priya, '98450 72001');
  const ravi = await newClient();
  await signInPatient(ravi, '98450 72002');
  const me = await person(MOBILES[0], 'Priya Sharma');
  const aarav = await person(MOBILES[0], 'Aarav Sharma', 'child');
  const raviId = await person(MOBILES[1], 'Ravi Kumar');
  const physio = await bill(aarav, 'INV-1042', 'Physio', 3, 2400, 600, 5);
  const filling = await bill(me, 'INV-1057', 'Filling', 1, 900, 0, 2);
  const consult = await bill(me, 'INV-0988', 'Consultation', 1, 500, 500, 30);
  await bill(raviId, 'INV-2000', 'Check-up', 1, 700);

  // Everyone on the account: balance 1,800 + 900, three bills newest first, the paid one with its receipt.
  let b = await ok(await priya.get(P('/bills')));
  expect(b.people.map((p) => p.name)).toEqual(['Priya Sharma', 'Aarav Sharma']);
  expect(b.balances).toEqual([expect.objectContaining({ clinic: C.name, slug: C.slug, due: 2700, count: 2, canPayOnline: true, pending: false })]);
  expect(b.bills.map((x) => [x.number, x.items, x.patient, x.due, x.stateLabel])).toEqual([
    ['INV-1057', 'Filling', 'Priya Sharma', 900, 'Unpaid'],
    ['INV-1042', 'Physio ×3', 'Aarav Sharma', 1800, 'Partially paid'],
    ['INV-0988', 'Consultation', 'Priya Sharma', 0, 'Paid'],
  ]);
  const paidReceipt = b.bills[2].receipts[0];
  expect(paidReceipt).toMatchObject({ number: 'RCP-INV-0988', amount: 500 });

  // Showing one person.
  const forAarav = await ok(await priya.get(P(`/bills?patient=${aarav}`)));
  expect(forAarav.balances[0]).toMatchObject({ due: 1800, count: 1 });
  expect(forAarav.bills.map((x) => x.number)).toEqual(['INV-1042']);

  // Receipts: only the account's own.
  const rc = await ok(await priya.get(P(`/receipts/${paidReceipt.id}`)));
  expect(rc.receipt).toMatchObject({ number: 'RCP-INV-0988', invoice: 'INV-0988', amount: 500, balance: 0, patient: 'Priya Sharma', payments: [{ method: 'cash', amount: 500, reference: '' }] });
  expect(rc.receipt.clinic.name).toBe(C.name);
  expect((await ravi.get(P(`/receipts/${paidReceipt.id}`))).status).toBe(404);
  const rb = await ok(await ravi.get(P('/bills')));
  expect(rb.bills.map((x) => x.number)).toEqual(['INV-2000']);
  expect(rb.people).toEqual([]);

  // Pay everything online: the test gateway shows a bill payment and returns to Bills & records.
  const pay = await ok(await priya.post(P('/bills/pay'), { clinic: C.slug }));
  expect(pay.amount).toBe(2700);
  const payId = pay.url.split('/').at(-1);
  expect((await ok(await priya.get(P(`/test-gateway/${payId}`)))).payment).toMatchObject({ amount: 2700, kind: 'balance', returnTo: '/my/bills' });
  // A deposit checkout can't be started on it.
  expect((await priya.post(P(`/payments/${payId}/checkout`))).json.error.code).toBe('NOT_A_DEPOSIT');

  // The bank is confirming: nothing marked paid, and no second payment meanwhile.
  await ok(await priya.post(P(`/test-gateway/${payId}`), { outcome: 'pending' }));
  b = await ok(await priya.get(P('/bills')));
  expect(b.balances[0]).toMatchObject({ due: 2700, pending: true });
  expect(b.bills.filter((x) => x.paying).map((x) => x.number)).toEqual(['INV-1057', 'INV-1042']);
  expect((await priya.post(P('/bills/pay'), { clinic: C.slug })).json.error.code).toBe('PAYMENT_PENDING');

  // Confirmed: a receipt on each bill, both paid, counted once in the clinic's collections as online.
  expect((await ok(await priya.post(P(`/test-gateway/${payId}`), { outcome: 'paid' }))).status).toBe('paid');
  b = await ok(await priya.get(P('/bills')));
  expect(b.balances).toEqual([]);
  expect(b.bills.map((x) => [x.number, x.stateLabel])).toEqual([['INV-1057', 'Paid'], ['INV-1042', 'Paid'], ['INV-0988', 'Paid']]);
  expect(b.bills[1].receipts.map((r) => r.amount)).toEqual([600, 1800]);
  const online = await ok(await priya.get(P(`/receipts/${b.bills[0].receipts[0].id}`)));
  expect(online.receipt).toMatchObject({ invoice: 'INV-1057', amount: 900, balance: 0, payments: [expect.objectContaining({ method: 'online', amount: 900 })] });
  // The patient gets a receipt message for each bill paid.
  expect(await one(`SELECT count(*)::int AS n FROM message_log WHERE template = 'receipt' AND clinic_id = $1`, [c.clinicId])).toEqual({ n: 2 });
  for (const id of [physio, filling]) expect(await one('SELECT payment_state, paid::float AS paid FROM invoices WHERE id = $1', [id])).toMatchObject({ payment_state: 'paid' });
  expect(await one(`SELECT count(*)::int AS n FROM invoice_payments WHERE patient_payment_id = $1 AND method = 'online' AND state = 'gateway_verified'`, [payId])).toEqual({ n: 2 });
  // Events can arrive twice.
  expect((await ok(await priya.post(P(`/test-gateway/${payId}`), { outcome: 'paid' }))).status).toBe('paid');
  expect(await one(`SELECT count(*)::int AS n FROM receipts WHERE invoice_id = $1`, [filling])).toEqual({ n: 1 });

  const owner = await newClient();
  await ok(await owner.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD }));
  await ok(await owner.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) }));
  const day = await ok(await owner.get(at('/collections')));
  expect(day.rows.filter((r) => r.method === 'online')).toEqual([expect.objectContaining({ what: 'INV-1042, INV-1057', patient: 'Priya Sharma', amount: 2700, counted: true })]);
  expect(day.totals.online).toBe(2700);
  const trail = await ok(await owner.get(at('/audit?period=today&area=billing')));
  expect(trail.rows[0]).toMatchObject({ label: 'Paid online', who: 'System', change: expect.stringMatching(/^₹2,700(\.00)? · INV-1042; INV-1057 · receipt /) });

  // A bill that changed while paying (paid at the desk meanwhile): the whole payment goes back.
  const extra = await bill(me, 'INV-1100', 'X-ray', 1, 1000);
  const again = await ok(await priya.post(P('/bills/pay'), { clinic: C.slug }));
  expect(again.amount).toBe(1000);
  await q(`UPDATE invoices SET paid = total, payment_state = 'paid' WHERE id = $1`, [extra]);
  expect((await ok(await priya.post(P(`/test-gateway/${again.url.split('/').at(-1)}`), { outcome: 'paid' }))).status).toBe('refunded');
  expect(await one('SELECT status, refund_reason FROM patient_payments WHERE id = $1', [again.url.split('/').at(-1)])).toEqual({
    status: 'refunded', refund_reason: 'Your bill changed while you were paying. The full amount is being refunded.',
  });
  expect(await one(`SELECT count(*)::int AS n FROM receipts WHERE invoice_id = $1`, [extra])).toEqual({ n: 0 });
  // Collections shows the money coming in and going straight back: the online total doesn't change.
  const after = await ok(await owner.get(at('/collections')));
  expect(after.rows.filter((r) => r.method === 'online').map((r) => [r.kind, r.amount, r.counted])).toEqual([['online', 2700, true], ['online', 1000, true], ['refund', -1000, true]]);
  expect(after.rows.at(-1)).toMatchObject({ what: 'bill payment · Your bill changed while you were paying. The full amount is being refunded.', methodLabel: 'Refund · Back through the gateway', patient: 'Priya Sharma' });
  expect(after.totals.online).toBe(2700);
  const rep = await ok(await owner.get(at('/reports')));
  expect(rep.overview).toMatchObject({ refunds: 1000, refundCount: 1 });
  expect(rep.daily.totals).toMatchObject({ online: 3700, refunds: 1000 });

  // Nothing due, or the clinic not taking payments online.
  expect((await priya.post(P('/bills/pay'), { clinic: C.slug })).json.error.code).toBe('NOTHING_DUE');
  await q(`UPDATE clinics SET settings = jsonb_set(settings, '{payments,online,status}', '"off"') WHERE id = $1`, [c.clinicId]);
  expect((await ravi.get(P('/bills'))).json.balances[0]).toMatchObject({ due: 700, canPayOnline: false });
  expect((await ravi.post(P('/bills/pay'), { clinic: C.slug })).json.error.code).toBe('NO_ONLINE_PAYMENTS');
  expect((await newClient().then((x) => x.get(P('/bills')))).status).toBe(401);
});

test('a proposed treatment plan accepted or declined in the portal, and signed forms', async ({ newClient }) => {
  const priya = await newClient();
  await signInPatient(priya, '98450 72001');
  const ravi = await newClient();
  await signInPatient(ravi, '98450 72002');
  const me = await person(MOBILES[0], 'Priya Sharma');
  const aarav = await person(MOBILES[0], 'Aarav Sharma', 'child');
  await person(MOBILES[1], 'Ravi Kumar');

  const plan = await one(
    `INSERT INTO treatment_plans (clinic_id, patient_id, title, status, version, stages)
     VALUES ($1, $2, 'Lower molar care', 'proposed', 2, '[{"no": 1, "title": "Stage 1", "target": ""}, {"no": 2, "title": "Crown", "target": "In 3 weeks"}]') RETURNING id`,
    [c.clinicId, aarav],
  );
  await q(
    `INSERT INTO treatment_plan_items (plan_id, stage, name, area, price, sort) VALUES
       ($1, 1, 'Root canal', '36', 4500, 0), ($1, 1, 'X-ray', '', 500, 1), ($1, 2, 'Crown', '36', 9500, 0), ($1, 2, 'Old item', '', 999, 1)`,
    [plan.id],
  );
  await q(`UPDATE treatment_plan_items SET status = 'cancelled' WHERE plan_id = $1 AND name = 'Old item'`, [plan.id]);
  const draft = await one(`INSERT INTO treatment_plans (clinic_id, patient_id, title, status) VALUES ($1, $2, 'Not shared yet', 'draft') RETURNING id`, [c.clinicId, me]);

  let b = await ok(await priya.get(P('/bills')));
  expect(b.plans).toEqual([expect.objectContaining({ id: plan.id, title: 'Lower molar care', patient: 'Aarav Sharma', stages: 2, estimate: 14500 })]);
  const p = (await ok(await priya.get(P(`/plans/${plan.id}`)))).plan;
  expect(p).toMatchObject({ title: 'Lower molar care', status: 'proposed', version: 2, estimate: 14500, patient: 'Aarav Sharma' });
  expect(p.stages.map((s) => [s.no, s.title, s.items.map((i) => i.name)])).toEqual([[1, 'Stage 1', ['Root canal', 'X-ray']], [2, 'Crown', ['Crown']]]);
  expect((await priya.get(P(`/plans/${draft.id}`))).status).toBe(404);
  expect((await ravi.get(P(`/plans/${plan.id}`))).status).toBe(404);
  expect((await ravi.post(P(`/plans/${plan.id}`), { decision: 'accept' })).status).toBe(404);

  // Declining needs a reason; accepting records who and when.
  expect((await priya.post(P(`/plans/${plan.id}`), { decision: 'decline', reason: ' ' })).json.error.fields.reason).toBeTruthy();
  expect((await ok(await priya.post(P(`/plans/${plan.id}`), { decision: 'accept' }))).status).toBe('accepted');
  expect(await one('SELECT status, accepted_how, accepted_name, accepted_at IS NOT NULL AS at FROM treatment_plans WHERE id = $1', [plan.id])).toEqual({
    status: 'accepted', accepted_how: 'portal', accepted_name: 'Priya Sharma', at: true,
  });
  expect((await priya.post(P(`/plans/${plan.id}`), { decision: 'decline', reason: 'Changed my mind' })).json.error.code).toBe('WRONG_STATUS');
  expect((await ok(await priya.get(P('/bills')))).plans).toEqual([]);

  // Another plan, declined: its planned items are cancelled.
  const other = await one(`INSERT INTO treatment_plans (clinic_id, patient_id, title, status) VALUES ($1, $2, 'Whitening', 'proposed') RETURNING id`, [c.clinicId, me]);
  await q(`INSERT INTO treatment_plan_items (plan_id, name, price) VALUES ($1, 'Whitening', 8000)`, [other.id]);
  await ok(await priya.post(P(`/plans/${other.id}`), { decision: 'decline', reason: 'Too expensive right now' }));
  expect(await one('SELECT status, declined_reason FROM treatment_plans WHERE id = $1', [other.id])).toEqual({ status: 'declined', declined_reason: 'Too expensive right now' });
  expect(await one('SELECT status FROM treatment_plan_items WHERE plan_id = $1', [other.id])).toEqual({ status: 'cancelled' });

  // The clinic's audit trail shows the patient's answers.
  const owner = await newClient();
  await ok(await owner.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD }));
  await ok(await owner.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) }));
  const trail = await ok(await owner.get(at('/audit?period=today&area=clinical')));
  expect(trail.rows.map((r) => [r.label, r.who, r.record, r.change])).toEqual([
    ['Treatment plan declined', 'Priya Sharma (patient portal)', 'Priya Sharma', 'Whitening · v1 · reason: Too expensive right now'],
    ['Treatment plan accepted', 'Priya Sharma (patient portal)', 'Aarav Sharma', 'Lower molar care · v2 · in the patient portal'],
  ]);

  // Signed forms on file.
  const form = await one(
    `INSERT INTO patient_form_responses (clinic_id, patient_id, form_key, title, version, kind, body, answers, signed_name)
     VALUES ($1, $2, 'consent', 'Dental procedure consent', '1.0', 'consent', 'I agree to the procedure.', $3, 'Priya Sharma') RETURNING id`,
    [c.clinicId, aarav, JSON.stringify([{ label: 'Any allergies?', type: 'yesno', answer: 'no' }])],
  );
  b = await ok(await priya.get(P('/bills')));
  expect(b.records).toEqual([expect.objectContaining({ id: form.id, title: 'Dental procedure consent', clinic: C.name, patient: 'Aarav Sharma' })]);
  expect((await ok(await priya.get(P(`/records/forms/${form.id}`)))).form).toMatchObject({
    title: 'Dental procedure consent', body: 'I agree to the procedure.', signedName: 'Priya Sharma', answers: [{ label: 'Any allergies?', answer: 'no' }],
  });
  expect((await ravi.get(P(`/records/forms/${form.id}`))).status).toBe(404);
  expect((await ravi.get(P('/bills'))).json.records).toEqual([]);
});
