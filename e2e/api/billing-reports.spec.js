// Billing and Review pages through the API: the Invoices filters, pages, totals and CSV rows; payment reminders; the
// extra report sections; the end-of-day summary email; earlier days not closed. Who may use each of them.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn, watchOutbox } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Money Dental', slug: 'qa-e2e-money', ownerEmail: 'qa-money-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const TZ = 'Asia/Kolkata';
const todayIn = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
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
  await q('UPDATE clinics SET timezone = $2 WHERE id = $1', [c.clinicId, TZ]);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 5, practitioner_seats = 5 WHERE clinic_id = $1', [c.clinicId]);
});
test.afterAll(() => removeClinics([C.slug]));

const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};
async function owner(newClient) {
  const client = await newClient();
  ok(await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD }));
  ok(await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) }));
  return client;
}
async function staff(newClient, boss, { role, email, mobile, ...more }) {
  const { staff: s } = ok(await boss.post(at('/staff'), { name: `QA ${role}`, email, role, mobile, mobileCountry: 'IN', ...more }), 201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, s.id, 'Money-Staff-2026');
  ok(await client.post(at('/auth/login'), { email, password: 'Money-Staff-2026' }));
  ok(await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, s.id) }));
  client.staffId = s.id;
  return client;
}
const practitioner = (newClient, boss) => staff(newClient, boss, {
  role: 'practitioner', email: 'qa-money-doc@example.test', mobile: '+91 98450 95011',
  practitioner: {
    displayName: 'Dr. QA Doc', specialty: 'dental', qualifications: 'BDS', registrationNo: 'KA-DEN-2020-0002', languages: ['English'],
    serviceIds: [svc.plain.id], showOnline: true, choosableByName: true,
  },
});
const patient = async (client, firstName, mobile, more = {}) => ok(await client.post(at('/patients'), { firstName, lastName: 'Rao', dateOfBirth: '1980-01-01', gender: 'Male', mobile, email: `p${mobile.replace(/\D/g, '')}@example.test`, ...more }), 201).patient;
/** A booking of any day, time and state: a walk-in, then set as asked. */
async function booking(client, p, { day, time = '10:00', minutes = 30, who = c.ownerId, service = svc.plain, ...set }) {
  const id = ok(await client.post(at('/appointments'), { patientId: p.id, serviceId: service.id, mode: 'walk_in' }), 201).appointments[0].id;
  const start = `(($2::date + $3::time) AT TIME ZONE '${TZ}')`;
  await q(`UPDATE appointments SET overlap_ok = true, starts_at = ${start}, ends_at = ${start} + make_interval(mins => $4), busy_until = ${start} + make_interval(mins => $4), practitioner_id = $5 WHERE id = $1`,
    [id, day, time, minutes, who]);
  for (const [k, v] of Object.entries(set)) await q(`UPDATE appointments SET ${k} = ${typeof v === 'string' && v.startsWith('sql:') ? v.slice(4) : '$2'} WHERE id = $1`, typeof v === 'string' && v.startsWith('sql:') ? [id] : [id, v]);
  return id;
}
const invoice = async (client, p, items) => ok(await client.post(at(`/patients/${p.id}/invoices`), { items }), 201);

test('invoices: filters by date, practitioner and payment, pages, totals of the whole set, and the CSV rows', async ({ newClient }) => {
  const boss = await owner(newClient);
  const desk = await staff(newClient, boss, { role: 'reception', email: 'qa-money-desk@example.test', mobile: '+91 98450 95012' });
  const doc = await practitioner(newClient, boss);
  const p = await patient(boss, '=Kiran', '98450 95001');
  const today = todayIn(TZ);
  // 60 invoices of 100: 50 last month's, 10 today's. Of today's, one is part paid (40), one paid, one a draft.
  await q(`INSERT INTO invoices (clinic_id, patient_id, number, status, payment_state, subtotal, total, issued_at, issued_by)
           SELECT $1, $2, 'T-' || lpad(n::text, 3, '0'), 'issued', 'unpaid', 100, 100, CASE WHEN n <= 50 THEN now() - interval '40 days' ELSE now() - make_interval(secs => 60 - n) END, $3 FROM generate_series(1, 60) n`,
  [c.clinicId, p.id, c.ownerId]);
  await q(`UPDATE invoices SET paid = 40, payment_state = 'partially_paid' WHERE clinic_id = $1 AND number = 'T-060'`, [c.clinicId]);
  await q(`UPDATE invoices SET paid = 100, payment_state = 'paid' WHERE clinic_id = $1 AND number = 'T-059'`, [c.clinicId]);
  await q(`UPDATE invoices SET status = 'draft', issued_at = NULL, number = NULL WHERE clinic_id = $1 AND number = 'T-058'`, [c.clinicId]);
  // One belongs to a visit with the other practitioner.
  const theirs = await booking(boss, p, { day: today, who: doc.staffId });
  const visit = await one(`INSERT INTO visits (clinic_id, appointment_id, patient_id) VALUES ($1, $2, $3) RETURNING id`, [c.clinicId, theirs, p.id]);
  await q(`UPDATE invoices SET visit_id = $2 WHERE clinic_id = $1 AND number = 'T-057'`, [c.clinicId, visit.id]);

  const list = async (qs, who = desk) => ok(await who.get(at(`/invoices?${qs}`)));
  // Pages of 50; the totals are of everything, not of the page.
  const first = await list('page=1');
  expect(first.invoices).toHaveLength(50);
  expect(first).toMatchObject({ page: 1, pages: 2, total: { count: 60, total: 5900, due: 5760 }, owing: { count: 58, due: 5760 }, counts: { '': 60, owing: 58, draft: 1, paid: 1, refunded: 0 } });
  const second = await list('page=2');
  expect(second.invoices).toHaveLength(10);
  expect(new Set([...first.invoices, ...second.invoices].map((i) => i.id)).size).toBe(60);
  expect((await list('page=99')).page).toBe(2);
  // Without a page: the first 100, as the refund search and the patient record ask for.
  expect((await list('')).invoices).toHaveLength(60);

  // Dates, payment and practitioner, on their own and together with the search and the state.
  const now = await list(`page=1&from=${today}&to=${today}`);
  expect(now).toMatchObject({ total: { count: 10, total: 900, due: 760 }, counts: { '': 10, owing: 8 }, owing: { count: 58 } });
  expect((await list(`page=1&from=${addDays(today, -45)}&to=${addDays(today, -35)}`)).total.count).toBe(50);
  expect((await list('page=1&payment=partially_paid')).total).toEqual({ count: 1, total: 100, due: 60 });
  expect((await list(`page=1&payment=unpaid&show=owing&from=${today}`)).total.count).toBe(7);
  expect((await list(`page=1&practitioner=${doc.staffId}`)).invoices.map((i) => i.number)).toEqual(['T-057']);
  expect((await list('page=1&q=t-060')).total.count).toBe(1);
  expect((await desk.get(at(`/invoices?page=1&from=${today}&to=${addDays(today, -1)}`))).json.error.fields).toEqual({ to: 'Choose an end on or after the start' });
  expect((await list('page=1')).practitioners.map((x) => x.name)).toEqual(['Dr. QA Doc', 'Dr. QA Owner']);

  // A practitioner: their own patients' invoices only, whoever they ask for, and no download.
  const own = await list('page=1', doc);
  expect(own).toMatchObject({ total: { count: 1, due: 100 }, owing: { count: 1 }, practitioners: [], canExport: false, canRefund: false, canRemind: true });
  expect((await list(`page=1&practitioner=${c.ownerId}`, doc)).total.count).toBe(0);
  // One patient's bills: all of them for someone who may open the record; another practitioner's patient isn't theirs to ask about.
  expect(await list(`patient=${p.id}`, doc)).toMatchObject({ total: { count: 60 }, owing: { count: 58 } });
  const other = await patient(boss, 'Meera', '98450 95009');
  await invoice(boss, other, [{ serviceId: svc.plain.id, qty: 1, price: 500 }]);
  await q(`UPDATE clinic_roles SET settings = settings || '{"patients.view": "own"}' WHERE clinic_id = $1 AND key = 'practitioner'`, [c.clinicId]);
  expect((await doc.get(at(`/invoices?patient=${other.id}`))).status).toBe(404);
  expect((await list(`patient=${p.id}`, doc)).total.count).toBe(60);
  expect((await list(`patient=${other.id}`)).owing).toMatchObject({ count: 1, due: 500 });
  await q('DELETE FROM invoices WHERE patient_id = $1', [other.id]);
  expect((await doc.post(at('/invoices/export'), {})).status).toBe(403);

  // The download: the same filters, and a line in the audit log.
  const out = ok(await desk.post(at('/invoices/export'), { from: today, to: today, payment: 'partially_paid' }));
  expect(out).toMatchObject({ more: false, rows: [{ number: 'T-060', state: 'Issued', payment: 'Partially paid', date: today, patient: '=Kiran Rao', total: 100, paid: 40, due: 60 }] });
  expect((await one(`SELECT meta, actor_id FROM audit_log WHERE clinic_id = $1 AND action = 'invoice.exported'`, [c.clinicId]))).toEqual({ actor_id: desk.staffId, meta: { rows: 1, from: today, to: today } });
  expect(ok(await desk.post(at('/invoices/export'), {})).rows).toHaveLength(60);
});

test('payment reminder: what it says, once a day, who can send it, and why it can’t', async ({ newClient }) => {
  const boss = await owner(newClient);
  const desk = await staff(newClient, boss, { role: 'reception', email: 'qa-money-desk@example.test', mobile: '+91 98450 95012' });
  const doc = await practitioner(newClient, boss);
  const p = await patient(boss, 'Kiran', '98450 95001', { prefs: { whatsapp: false, sms: true, email: false } });
  const inv = await invoice(desk, p, [{ serviceId: svc.plain.id, qty: 1, price: 500 }]);
  const remind = (who = desk, id = inv.id) => who.post(at(`/invoices/${id}/reminder`));
  const last = () => one(`SELECT channel, recipient, body, sent_by FROM message_log WHERE clinic_id = $1 AND template = 'payment_due' ORDER BY created_at DESC LIMIT 1`, [c.clinicId]);
  const phone = (await one('SELECT phone FROM clinics WHERE id = $1', [c.clinicId])).phone;

  // It is among the clinic's messages, on, and can be reworded; nothing sends it by itself.
  const page = ok(await boss.get(at('/messages')));
  expect(page.messages.find((m) => m.key === 'payment_due')).toMatchObject({ label: 'Payment reminder', always: false, manual: false });
  expect(page.auto.payment_due.on).toBe(true);
  expect(page.messages.find((m) => m.key === 'payment_due').vars.every((v) => page.sample[v])).toBe(true);
  ok(await boss.post(at('/messages/run-due')));
  expect(await last()).toBeUndefined();

  // On the patient's own channel, with the amount, the number, where to pay and the clinic's phone.
  expect(ok(await remind())).toMatchObject({ sent: 'SMS' });
  const msg = await last();
  expect(msg).toMatchObject({ channel: 'sms', recipient: '+91 98450 95001', sent_by: desk.staffId });
  expect(msg.body).toBe(`Kiran, a reminder from ${C.name}: INR 500.00 is still to pay on invoice ${inv.number}. You can see the bill at ${E2E.webUrl}/my/bills and pay at the clinic. Questions? Call ${phone}.`);
  const view = ok(await desk.get(at(`/invoices/${inv.id}`)));
  expect(view).toMatchObject({ canRemind: true, remindedVia: 'SMS' });
  expect(view.remindedAt).toBeTruthy();
  expect(ok(await desk.get(at('/invoices?page=1'))).invoices[0].remindedAt).toBe(view.remindedAt);
  expect((await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'invoice.reminded'`, [c.clinicId])).meta).toEqual({ invoice: inv.number, amount: 500, by: 'SMS' });

  // Once in 24 hours, also when two people press at the same time.
  expect((await remind()).json.error).toMatchObject({ code: 'REMINDED', message: 'A reminder for this invoice was sent in the last 24 hours. Try again tomorrow.' });
  await q(`UPDATE invoices SET reminded_at = now() - interval '25 hours' WHERE id = $1`, [inv.id]);
  expect((await Promise.all([remind(), remind(boss)])).map((r) => r.status).sort()).toEqual([200, 409]);

  // With an account, it says where in the portal.
  const again = () => q(`UPDATE invoices SET reminded_at = NULL WHERE id = $1`, [inv.id]);
  await again();
  const account = await one(`INSERT INTO patient_accounts (mobile, email) VALUES ('+91 98450 95001', 'p9845095001@patients.test') RETURNING id`);
  await q('UPDATE patients SET account_id = $2 WHERE id = $1', [p.id, account.id]);
  ok(await remind());
  expect((await last()).body).toContain(`You can pay online at ${E2E.webUrl}/my/bills or at the clinic.`);
  await q(`UPDATE clinics SET settings = settings - 'payments' WHERE id = $1`, [c.clinicId]);
  await again();
  ok(await remind());
  expect((await last()).body).toContain(`You can see the bill at ${E2E.webUrl}/my/bills and pay at the clinic.`);
  await q('UPDATE patients SET account_id = NULL WHERE id = $1', [p.id]);
  await q('DELETE FROM patient_accounts WHERE id = $1', [account.id]);

  // Not sent, and why; the invoice isn't marked as reminded.
  const refused = async (code, text) => {
    const r = await remind();
    expect(r.json.error).toMatchObject({ code, message: expect.stringContaining(text) });
    expect((await one('SELECT reminded_at FROM invoices WHERE id = $1', [inv.id])).reminded_at).toBeNull();
  };
  await again();
  await q(`UPDATE clinic_patients SET prefs = '{"whatsapp": false, "sms": false, "email": false}' WHERE patient_id = $1`, [p.id]);
  await refused('NO_CONSENT', 'hasn’t agreed to get messages this way');
  await q('UPDATE patients SET mobile = NULL, email = NULL WHERE id = $1', [p.id]);
  await refused('NO_CONTACT', 'no mobile number or email address');
  const auto = { ...page.auto, payment_due: { on: true, channels: ['email'] } };
  ok(await boss.put(at('/messages/settings'), { auto, optedOnly: true, quiet: page.quiet }));
  await q(`UPDATE patients SET mobile = '+91 98450 95001' WHERE id = $1`, [p.id]);
  await refused('NO_CONTACT', 'Payment reminders go by email');
  expect(ok(await boss.put(at('/messages/settings'), { auto: { ...auto, payment_due: { on: false, channels: ['email'] } }, optedOnly: true, quiet: page.quiet })).changed).toEqual(['Payment reminder turned off']);
  await refused('MESSAGE_OFF', 'turned off');
  ok(await boss.put(at('/messages/settings'), { auto: page.auto, optedOnly: false, quiet: page.quiet }));
  ok(await remind()); // the clinic writes on any channel, not only the ones agreed to

  // Paid: nothing to remind about. Someone else's invoice, and a role that only views.
  const other = await invoice(boss, p, [{ serviceId: svc.plain.id, qty: 1, price: 500 }]);
  expect((await remind(doc, other.id)).status).toBe(403);
  await q(`UPDATE clinic_roles SET settings = settings || '{"billing.invoices": "view"}' WHERE clinic_id = $1 AND key = 'reception'`, [c.clinicId]);
  expect((await remind(desk, other.id)).status).toBe(403);
  await q(`UPDATE invoices SET paid = 500, payment_state = 'paid' WHERE id = $1`, [other.id]);
  expect((await remind(boss, other.id)).json.error.code).toBe('NOTHING_DUE');
  expect((await remind(boss, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
});

test('tax is charged only once the clinic has a tax number, which its invoices then show', async ({ newClient }) => {
  const boss = await owner(newClient);
  const p = await patient(boss, 'Kiran', '98450 95001');
  const tax = ok(await boss.get(at('/tax')));
  const gst18 = tax.rates.find((r) => r.name === 'GST 18%');
  await q('UPDATE clinic_services SET tax_rate_id = $2, price = 1000 WHERE id = $1', [svc.withDeposit.id, gst18.id]);
  const bill = async () => ok(await boss.get(at(`/invoices/${(await invoice(boss, p, [{ serviceId: svc.withDeposit.id, qty: 1, discountPct: 0 }])).id}`))).invoice;
  const setTaxId = (id) => q('UPDATE clinics SET tax_registered = $2::text IS NOT NULL, tax_id = $2 WHERE id = $1', [c.clinicId, id]);

  await setTaxId(null);
  expect(await bill()).toMatchObject({ tax: 0, total: 1000, clinicTaxId: null, items: [{ taxName: 'No tax', taxRate: 0 }] });
  await setTaxId('29ABCDE1234F1Z5');
  expect(await bill()).toMatchObject({ tax: 180, total: 1180, clinicTaxId: { label: 'GSTIN', number: '29ABCDE1234F1Z5' }, items: [{ taxName: 'GST 18%', taxRate: 18 }] });
  // An exempt service keeps its own rate's name, registered or not.
  const exempt = tax.rates.find((r) => r.rate === 0);
  await q('UPDATE clinic_services SET tax_rate_id = $2 WHERE id = $1', [svc.withDeposit.id, exempt.id]);
  await setTaxId(null);
  expect(await bill()).toMatchObject({ tax: 0, items: [{ taxName: exempt.name, taxRate: 0 }] });
});

test('reports: tax, discounts, cancellations, new patients, busiest hours, waiting and booked hours', async ({ newClient }) => {
  const boss = await owner(newClient);
  const desk = await staff(newClient, boss, { role: 'reception', email: 'qa-money-desk@example.test', mobile: '+91 98450 95012' });
  const doc = await practitioner(newClient, boss);
  const today = todayIn(TZ);
  const from = addDays(today, -13);
  const section = async (key, more = '', who = boss) => ok(await who.get(at(`/reports/sections/${key}?from=${from}&to=${today}${more}`)));

  // Nothing yet: every section answers.
  for (const key of ['tax', 'discounts', 'cancellations', 'patients', 'hours', 'waiting', 'booked']) expect((await section(key)).section).toBe(key);
  expect((await boss.get(at('/reports/sections/nope'))).status).toBe(404);
  expect((await desk.get(at('/reports/sections/tax'))).status).toBe(403);
  expect((await boss.get(at(`/reports/sections/tax?from=${today}&to=${from}`))).status).toBe(422);

  const kiran = await patient(boss, 'Kiran', '98450 95001');
  const asha = await patient(boss, 'Asha', '98450 95002');

  await test.step('tax by rate, less credit notes; discounts by who gave them', async () => {
    const rate = await one(`INSERT INTO clinic_tax_rates (clinic_id, name, rate) VALUES ($1, 'GST QA', 18) RETURNING id`, [c.clinicId]);
    await q('UPDATE clinic_services SET tax_rate_id = $2 WHERE id = $1', [svc.withDeposit.id, rate.id]);
    await q(`UPDATE clinics SET tax_registered = true, tax_id = '29ABCDE1234F1Z5' WHERE id = $1`, [c.clinicId]);
    await q(`UPDATE clinics SET settings = jsonb_set(settings, '{invoicing}', coalesce(settings->'invoicing', '{}') || '{"pricesIncludeTax": false}') WHERE id = $1`, [c.clinicId]);
    // Reception: 1000 + 18% with 5% off. Owner: 2000 + 18% with 20% off. And one without tax or discount.
    await q('UPDATE clinic_services SET price = 1000 WHERE id = $1', [svc.withDeposit.id]);
    const a = await invoice(desk, kiran, [{ serviceId: svc.withDeposit.id, qty: 1, discountPct: 5 }]);
    const b = await invoice(boss, kiran, [{ serviceId: svc.withDeposit.id, qty: 2, discountPct: 20 }]);
    const before = await section('tax');
    expect(before.rows.find((r) => r.rate === 18)).toEqual({ name: 'GST QA', rate: 18, invoices: 2, taxable: 2550, charged: 459, credited: 0, net: 459, paid: 0 });
    // The first is paid; half of the second is credited.
    await q(`UPDATE invoices SET paid = total, payment_state = 'paid' WHERE id = $1`, [a.id]);
    await q(`UPDATE invoices SET credited = total / 2 WHERE id = $1`, [b.id]);
    expect((await section('tax')).rows.find((r) => r.rate === 18)).toMatchObject({ charged: 459, credited: 144, net: 315, paid: 171 });

    const d = await section('discounts');
    expect(d.rows).toEqual([
      { id: c.ownerId, name: 'Dr. QA Owner', invoices: 1, discount: 400, average: 20, largest: 20, approved: 0 },
      { id: desk.staffId, name: 'QA reception', invoices: 1, discount: 50, average: 5, largest: 5, approved: 0 },
    ]);
    expect(d.totals).toEqual({ discount: 450, invoices: 2, share: 15 });
    // With a filter, invoices without an appointment are left out, as on the other tabs.
    expect((await section('tax', `&practitioner=${c.ownerId}`)).rows).toEqual([]);
  });

  // Kiran came 10 days ago (new then) and today; Asha today, with the other practitioner, for the first time.
  await booking(boss, kiran, { day: addDays(today, -10), time: '10:00', status: 'completed', arrived_at: `sql:starts_at - interval '20 minutes'`, started_at: 'sql:starts_at', completed_at: 'sql:ends_at' });
  await booking(boss, kiran, { day: today, time: '10:00', status: 'completed', arrived_at: 'sql:starts_at', started_at: `sql:starts_at + interval '40 minutes'`, completed_at: 'sql:ends_at' });
  await booking(boss, asha, { day: today, time: '10:30', minutes: 60, who: doc.staffId, status: 'completed', arrived_at: 'sql:starts_at', started_at: 'sql:ends_at', completed_at: 'sql:ends_at' });
  // Cancelled: by the patient in good time and too late, by the clinic, and a moved one that doesn't count.
  const rules = { freeCancellationHours: 24, lateCancel: 'keep', rescheduleLimit: 1 };
  const cancelled = { status: 'cancelled', cancelled_by: 'patient', cancel_reason: 'Feeling better', terms: JSON.stringify(rules) };
  await booking(boss, asha, { day: today, time: '12:00', ...cancelled, cancelled_at: `sql:starts_at - interval '3 days'` });
  await booking(boss, asha, { day: today, time: '12:00', ...cancelled, cancelled_at: `sql:starts_at - interval '2 hours'` });
  await booking(boss, asha, { day: today, time: '12:00', ...cancelled, cancelled_by: 'clinic', cancel_reason: 'Clinic closed', cancelled_at: `sql:starts_at - interval '1 hour'` });
  await booking(boss, asha, { day: today, time: '12:00', ...cancelled, cancel_reason: 'Rescheduled', cancelled_at: 'sql:now()' });

  await test.step('cancellations', async () => {
    const r = await section('cancellations');
    expect(r.rows).toEqual([
      { reason: 'Feeling better', by: 'Patient', count: 2, late: 1, share: 66.7 },
      { reason: 'Clinic closed', by: 'Clinic', count: 1, late: 1, share: 33.3 },
    ]);
    expect(r.totals).toEqual({ cancelled: 3, booked: 6, rate: 50, late: 2, lateShare: 66.7, byPatient: 2, byClinic: 1 });
  });

  await test.step('new and returning patients', async () => {
    const r = await section('patients');
    expect(r.step).toBe('day');
    expect(r.rows).toHaveLength(14);
    expect(r.rows.find((x) => x.key === addDays(today, -10))).toMatchObject({ new: 1, returning: 0 });
    expect(r.rows.at(-1)).toMatchObject({ key: today, new: 1, returning: 1, total: 2 });
    expect(r.totals).toEqual({ patients: 2, new: 2, returning: 0, newShare: 100, visits: 3 });
    // From today only, Kiran has been here before. By week and month over longer ranges.
    expect(ok(await boss.get(at(`/reports/sections/patients?from=${today}&to=${today}`))).totals).toMatchObject({ patients: 2, new: 1, returning: 1 });
    expect(ok(await boss.get(at(`/reports/sections/patients?from=${addDays(today, -60)}&to=${today}`))).step).toBe('week');
    expect(ok(await boss.get(at(`/reports/sections/patients?from=${addDays(today, -300)}&to=${today}`)))).toMatchObject({ step: 'month', totals: { patients: 2 } });
  });

  await test.step('busiest hours', async () => {
    const r = await section('hours');
    expect(r).toMatchObject({ hours: [10], total: 3 });
    expect(r.busiest).toMatchObject({ day: new Date(`${today}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }), hour: 10, count: 2 });
  });

  await test.step('waiting time: without a real “send in” there is none', async () => {
    const r = await section('waiting');
    expect(r.rows).toEqual([{ id: c.ownerId, name: 'Dr. QA Owner', visits: 2, average: 30, longest: 40, over: 1 }]);
    expect(r.totals).toEqual({ visits: 2, average: 30, longest: 40, over: 1 });
  });

  await test.step('booked share of the working hours', async () => {
    const r = await section('booked');
    // The owner's 9 hours a day count from the first visit, 11 days ago with today; the other one's from today.
    expect(r.rows.find((x) => x.id === c.ownerId)).toMatchObject({ working: 11 * 540, booked: 60 });
    const theirs = r.rows.find((x) => x.id === doc.staffId);
    expect(theirs).toMatchObject({ booked: 60, working: 540, free: 480, share: 11.1 });
    // On leave, there are no working hours.
    await q(`INSERT INTO clinic_staff_leave (clinic_id, clinic_user_id, start_date, end_date, kind, status) VALUES ($1, $2, $3, $3, 'leave', 'approved')`, [c.clinicId, doc.staffId, today]);
    expect((await section('booked')).rows.find((x) => x.id === doc.staffId)).toMatchObject({ booked: 0, working: 0, share: 0 });
  });

  await test.step('a practitioner sees their own figures only, whatever they ask for', async () => {
    const ask = `&practitioner=${c.ownerId}`;
    expect((await section('cancellations', ask, doc)).totals.cancelled).toBe(0);
    expect((await section('patients', ask, doc)).totals.patients).toBe(1);
    expect((await section('hours', ask, doc)).total).toBe(1);
    expect((await section('waiting', ask, doc)).rows).toEqual([]);
    expect((await section('booked', ask, doc)).rows.map((x) => x.id)).toEqual([doc.staffId]);
    expect((await section('tax', ask, doc)).rows).toEqual([]);
    expect((await section('discounts', ask, doc)).rows).toEqual([]);
  });
});

test('end-of-day summary: off by default, sent on closing or in the evening, once a day, without names; days left open', async ({ newClient }) => {
  const boss = await owner(newClient);
  const manager = await staff(newClient, boss, { role: 'manager', email: 'qa-money-mgr@example.test', mobile: '+91 98450 95013' });
  const desk = await staff(newClient, boss, { role: 'reception', email: 'qa-money-desk@example.test', mobile: '+91 98450 95012' });
  const today = todayIn(TZ);
  const evening = (day, time = '20:30') => ({ now: new Date(`${day}T${time}:00+05:30`).toISOString() });
  const run = async (day, time) => ok(await boss.post(at('/day-summary/run-due'), evening(day, time))).sent;
  const logged = () => q(`SELECT recipient FROM message_log WHERE clinic_id = $1 AND template = 'day_summary' ORDER BY recipient`, [c.clinicId]);

  // The day: one seen (500 paid 300 cash, 100 UPI), a no-show, a cancellation; two booked tomorrow.
  const p = await patient(boss, 'Zubinqa', '98450 95001');
  await booking(boss, p, { day: today, status: 'completed' });
  await booking(boss, p, { day: today, status: 'no_show' });
  await booking(boss, p, { day: today, status: 'cancelled', cancel_reason: 'Patient asked' });
  await booking(boss, p, { day: addDays(today, 1), time: '09:30', status: 'confirmed' });
  await booking(boss, p, { day: addDays(today, 1), time: '11:00', status: 'confirmed' });
  const inv = await invoice(desk, p, [{ serviceId: svc.plain.id, qty: 1, price: 500 }]);
  ok(await desk.post(at(`/invoices/${inv.id}/payments`), { payments: [{ method: 'cash', amount: 300 }, { method: 'upi', amount: 100, reference: 'UTR1' }] }));

  // Off: nothing goes. Only setup roles see or change it.
  expect(ok(await boss.get(at('/day-summary')))).toEqual({
    on: false, at: '20:00', hours: ['17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00'], owners: ['Dr. QA Owner'], managers: [{ id: manager.staffId, name: 'QA manager', on: false }],
  });
  expect(await run(today)).toBe(0);
  expect((await desk.get(at('/day-summary'))).status).toBe(403);
  expect((await desk.put(at('/day-summary'), { on: true, at: '20:00', managers: [] })).status).toBe(403);
  expect((await boss.put(at('/day-summary'), { on: true, at: '03:00', managers: [] })).json.error.fields).toEqual({ at: 'Choose a time' });
  expect(ok(await manager.put(at('/day-summary'), { on: true, at: '20:00', managers: [manager.staffId, desk.staffId] })).changed).toEqual(['End-of-day summary turned on', 'QA manager gets it']);

  // In the evening: from the hour on, once, to the owner and the ticked manager.
  expect(await run(today, '19:59')).toBe(0);
  expect(await run(addDays(today, 3)), 'no appointments that day').toBe(0);
  const outbox = watchOutbox();
  expect(await run(today)).toBe(2);
  expect(await run(today, '21:00')).toBe(0);
  expect((await logged()).map((m) => m.recipient)).toEqual(['qa-money-mgr@example.test', 'qa-money-owner@example.test']);
  const mail = outbox.to(C.ownerEmail).at(-1);
  for (const line of ['Patients seen: 1', 'No-shows: 1', 'Cancelled: 1', 'Collected: ₹400.00', '– Cash: ₹300.00', '– UPI: ₹100.00', 'Refunded: ₹0.00', 'Still unpaid from the day: ₹100.00 on 1 invoice', 'Booked for the next day: 2, first at 09:30']) expect(mail).toContain(line);
  expect(mail).not.toContain('Zubinqa');
  expect(mail).toContain(`/clinic/${C.slug}/collections?date=${today}`);

  // Closing the day after that sends no second one.
  const close = async () => {
    const day = ok(await boss.get(at('/collections')));
    const ids = day.rows.filter((r) => r.state === 'recorded_offline').map((r) => r.id);
    if (ids.length) ok(await boss.post(at('/collections/reconcile'), { ids }));
    ok(await boss.post(at('/collections/close'), { date: today, cashCounted: 250 }));
  };
  await close();
  await new Promise((r) => setTimeout(r, 500));
  expect(await logged()).toHaveLength(2);

  // Closed first: it goes then, with who closed it, and not again in the evening.
  ok(await boss.post(at('/collections/reopen'), { reason: 'Test again' }));
  await q('DELETE FROM clinic_day_summaries WHERE clinic_id = $1', [c.clinicId]);
  const outbox2 = watchOutbox();
  await close();
  await expect.poll(async () => (await logged()).length).toBe(4);
  await expect.poll(() => outbox2.to(C.ownerEmail).length).toBe(1);
  expect(outbox2.to(C.ownerEmail)[0]).toContain('The day was closed by Dr. QA Owner. The cash drawer was ₹50.00 short.');
  expect(await run(today)).toBe(0);
  expect(await one('SELECT why, sent_to, attempts FROM clinic_day_summaries WHERE clinic_id = $1', [c.clinicId])).toEqual({ why: 'closed', sent_to: 2, attempts: 1 });

  // Earlier days with desk payments nobody closed: shown to those who can close them; closing an old day emails nothing.
  expect(ok(await boss.get(at('/collections'))).unclosed).toEqual([]);
  const pay = await one(`SELECT invoice_id FROM invoice_payments WHERE clinic_id = $1 LIMIT 1`, [c.clinicId]);
  for (const back of [3, 5, 5, 60]) {
    await q(`INSERT INTO invoice_payments (clinic_id, invoice_id, method, amount, reference, state, collected_at) VALUES ($1, $2, 'cash', 10, '', 'reconciled', (($3::date + time '12:00') AT TIME ZONE '${TZ}'))`, [c.clinicId, pay.invoice_id, addDays(today, -back)]);
  }
  expect(ok(await boss.get(at('/collections'))).unclosed).toEqual([{ date: addDays(today, -5), payments: 2 }, { date: addDays(today, -3), payments: 1 }]);
  expect(ok(await desk.get(at('/collections'))).unclosed).toEqual([]);
  ok(await boss.post(at('/collections/close'), { date: addDays(today, -5), cashCounted: 20 }));
  await new Promise((r) => setTimeout(r, 300));
  expect(await logged()).toHaveLength(4);
  expect(ok(await boss.get(at('/collections'))).unclosed.map((d) => d.date)).toEqual([addDays(today, -3)]);
});
