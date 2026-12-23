// Reports (A01) through the API: the overview figures, appointments and no-shows, daily collections (confirmed
// payments only, refunds taken off), receivables, practitioner revenue and service mix; the filters; the range
// checks; a practitioner sees only their own figures; reception has no reports.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Reports Dental', slug: 'qa-e2e-reports', ownerEmail: 'qa-reports-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let c;
let svc;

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
});
test.afterAll(() => removeClinics([C.slug]));

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}

async function staff(newClient, ownerClient, { role, email, mobile, ...more }) {
  const res = await ownerClient.post(at('/staff'), { name: `QA ${role}`, email, role, mobile, mobileCountry: 'IN', ...more });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Reports-Staff-2026');
  expect((await client.post(at('/auth/login'), { email, password: 'Reports-Staff-2026' })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) })).status).toBe(200);
  return client;
}

test('figures, filters, range checks and who sees what', async ({ newClient }) => {
  const desk = await owner(newClient);
  const ok = async (res, status = 200) => {
    expect(res.status, JSON.stringify(res.json)).toBe(status);
    return res.json;
  };
  const patient = async (firstName, mobile) => (await ok(await desk.post(at('/patients'), { firstName, lastName: 'Rao', dateOfBirth: '1980-01-01', gender: 'Male', mobile }), 201)).patient;
  const walkIn = async (p, service) => (await ok(await desk.post(at('/appointments'), { patientId: p.id, serviceId: service.id, mode: 'walk_in' }), 201)).appointments[0].id;
  const billed = async (id, service) => {
    await ok(await desk.post(at(`/visits/${id}/check-in`), { identityConfirmed: true }));
    await ok(await desk.post(at(`/visits/${id}/sign`), { items: [{ serviceId: service.id, done: true }] }));
    await ok(await desk.post(at(`/visits/${id}/invoice/issue`)));
  };

  // A 4500 root canal: 300 deposit online, then 1000 cash and 3200 UPI; 200 of it refunded in cash.
  const ravi = await patient('Ravi', '98450 81001');
  const rc = await walkIn(ravi, svc.withDeposit);
  await q(`INSERT INTO patient_payments (clinic_id, appointment_id, kind, amount, currency, provider, provider_ref, status, receipt_no, paid_at)
           VALUES ($1, $2, 'deposit', 300, 'INR', 'test', 'pay_rep_1', 'paid', 'DEP-R-1', now())`, [c.clinicId, rc]);
  // A pending online payment is never counted.
  await q(`INSERT INTO patient_payments (clinic_id, appointment_id, kind, amount, currency, provider, status)
           VALUES ($1, $2, 'deposit', 999, 'INR', 'test', 'pending')`, [c.clinicId, rc]);
  await billed(rc, svc.withDeposit);
  await ok(await desk.post(at(`/visits/${rc}/payments`), { payments: [{ method: 'cash', amount: 1000 }, { method: 'upi', amount: 3200, reference: 'UTR55501' }] }));
  const inv = await one(`SELECT i.id, i.patient_id FROM invoices i JOIN visits v ON v.id = i.visit_id WHERE v.appointment_id = $1`, [rc]);
  await q(`INSERT INTO credit_notes (clinic_id, invoice_id, patient_id, number, kind, amount, reason, method, status, decided_at, paid_out_at)
           VALUES ($1, $2, $3, 'CN-0001', 'refund', 200, 'Goodwill', 'cash', 'refunded', now(), now())`, [c.clinicId, inv.id, inv.patient_id]);
  // A 500 check-up, billed and not paid: a receivable.
  const asha = await patient('Asha', '98450 81002');
  await billed(await walkIn(asha, svc.plain), svc.plain);
  // A no-show earlier today and a booking cancelled (neither billed).
  const ns = await walkIn(asha, svc.plain);
  await q(`UPDATE appointments SET status = 'no_show', source = 'desk', starts_at = now() - interval '1 minute', ends_at = now() WHERE id = $1`, [ns]);
  const cx = await walkIn(ravi, svc.plain);
  await q(`UPDATE appointments SET status = 'cancelled', cancel_reason = 'Patient asked', source = 'desk' WHERE id = $1`, [cx]);

  const today = (await ok(await desk.get(at('/reports')))).range.today;
  const range = `from=${addDays(today, -7)}&to=${today}`;
  const r = await ok(await desk.get(at(`/reports?${range}`)));
  expect(r.overview).toEqual({
    appointments: 3, onlineShare: 0, noShows: 1, noShowRate: 33.3,
    collected: 4500, reconciledShare: 6.7, // only the gateway-confirmed 300 so far
    receivables: 500, openInvoices: 1, refunds: 200, refundCount: 1,
  });
  expect(r.appointments.byStatus.filter((s) => s.count)).toEqual([
    { key: 'completed', label: 'Completed', count: 2 }, { key: 'no_show', label: 'No-show', count: 1 }, { key: 'cancelled', label: 'Cancelled', count: 1 },
  ]);
  expect(r.appointments.bySource).toEqual([{ key: 'online', label: 'Online', count: 0 }, { key: 'desk', label: 'Desk', count: 2 }, { key: 'walk_in', label: 'Walk-in', count: 2 }]);
  expect(r.noShows.rows).toEqual([expect.objectContaining({ patient: 'Asha Rao', service: svc.plain.name, statusLabel: 'No-show' })]);
  expect(r.daily.totals).toEqual({ cash: 1000, upi: 3200, card: 0, bank: 0, online: 300, refunds: 200, collected: 4500, net: 4300 });
  expect(r.daily.rows).toHaveLength(8);
  expect(r.daily.rows.at(-1)).toMatchObject({ date: today, collected: 4500, net: 4300 });
  expect(r.receivables).toMatchObject({ total: 500, count: 1, rows: [expect.objectContaining({ patient: 'Asha Rao', due: 500, days: 0 })] });
  expect(r.receivables.buckets[0]).toEqual({ label: '0–30 days', count: 1, amount: 500 });
  expect(r.practitioners).toEqual([{ id: c.ownerId, name: 'Dr. QA Owner', appointments: 4, completed: 2, noShows: 1, cancelled: 1, invoiced: 5000, collected: 4500 }]);
  expect(r.serviceMix).toEqual([
    { id: svc.plain.id, name: svc.plain.name, appointments: 2, share: 66.7, invoiced: 500 },
    { id: svc.withDeposit.id, name: svc.withDeposit.name, appointments: 1, share: 33.3, invoiced: 4500 },
  ]);

  // Reconciling the desk payments raises the reconciled share.
  const ids = (await q(`SELECT id FROM invoice_payments WHERE clinic_id = $1 AND method IN ('cash', 'upi')`, [c.clinicId])).map((x) => x.id);
  await ok(await desk.post(at('/collections/reconcile'), { ids }));
  expect((await ok(await desk.get(at(`/reports?${range}`)))).overview.reconciledShare).toBe(100);

  // Filters: one service; a source with nothing in it.
  const rootCanal = await ok(await desk.get(at(`/reports?${range}&service=${svc.withDeposit.id}`)));
  expect(rootCanal.overview).toMatchObject({ appointments: 1, collected: 4500, receivables: 0, openInvoices: 0, refunds: 200 });
  const online = await ok(await desk.get(at(`/reports?${range}&source=online`)));
  expect(online.overview).toMatchObject({ appointments: 0, collected: 0, receivables: 0, refunds: 0 });
  // Today only: the no-show (a minute ago) and everything billed today are in it.
  expect((await ok(await desk.get(at(`/reports?from=${today}&to=${today}`)))).overview.collected).toBe(4500);

  // Range checks.
  expect((await desk.get(at(`/reports?from=${today}&to=${addDays(today, -1)}`))).json.error.fields).toEqual({ to: 'Choose an end on or after the start' });
  expect((await desk.get(at(`/reports?from=${addDays(today, -400)}&to=${today}`))).json.error.fields).toEqual({ to: 'Choose a range of a year or less' });

  // A practitioner sees their own figures only, whatever they ask for; reception has no reports.
  const doc = await staff(newClient, desk, {
    role: 'practitioner', email: 'qa-reports-doc@example.test', mobile: '+91 98450 81011',
    practitioner: {
      displayName: 'Dr. QA Doc', specialty: 'dental', qualifications: 'BDS', registrationNo: 'KA-DEN-2020-0001', languages: ['English'],
      serviceIds: [svc.plain.id], showOnline: true, choosableByName: true,
    },
  });
  const mine = await ok(await doc.get(at(`/reports?${range}&practitioner=${c.ownerId}`)));
  expect(mine.own).toBe(true);
  expect(mine.overview).toMatchObject({ appointments: 0, collected: 0, receivables: 0 });
  expect(mine.options.practitioners.map((p) => p.name)).toEqual(['Dr. QA Doc']);
  const desk2 = await staff(newClient, desk, { role: 'reception', email: 'qa-reports-desk@example.test', mobile: '+91 98450 81012' });
  expect((await desk2.get(at('/reports'))).status).toBe(403);
});

test('the clinic home charts: bookings and revenue by day, today by status, top services', async ({ newClient }) => {
  const desk = await owner(newClient);
  const ok = async (res, status = 200) => {
    expect(res.status, JSON.stringify(res.json)).toBe(status);
    return res.json;
  };
  const patient = async (firstName, mobile) => (await ok(await desk.post(at('/patients'), { firstName, lastName: 'Rao', dateOfBirth: '1980-01-01', gender: 'Male', mobile }), 201)).patient;
  const walkIn = async (p, service) => (await ok(await desk.post(at('/appointments'), { patientId: p.id, serviceId: service.id, mode: 'walk_in' }), 201)).appointments[0].id;
  const ravi = await patient('Ravi', '98450 82001');
  const asha = await patient('Asha', '98450 82002');

  // Today: one online visit for two services (completed, 300 paid online), one desk booking, one cancelled.
  const a1 = await walkIn(ravi, svc.plain);
  await q(`UPDATE appointments SET status = 'completed', source = 'online', extra_service_ids = $2 WHERE id = $1`, [a1, [svc.withDeposit.id]]);
  await q(`INSERT INTO patient_payments (clinic_id, appointment_id, kind, amount, currency, provider, provider_ref, status, receipt_no, paid_at)
           VALUES ($1, $2, 'deposit', 300, 'INR', 'test', 'pay_home_1', 'paid', 'DEP-H-1', now())`, [c.clinicId, a1]);
  const a2 = await walkIn(asha, svc.withDeposit);
  await q(`UPDATE appointments SET status = 'confirmed', source = 'desk' WHERE id = $1`, [a2]);
  const a3 = await walkIn(asha, svc.plain);
  await q(`UPDATE appointments SET status = 'cancelled', cancel_reason = 'Patient asked', source = 'desk' WHERE id = $1`, [a3]);
  // Three days ago: a walk-in.
  const a4 = await walkIn(ravi, svc.plain);
  await q(`UPDATE appointments SET status = 'completed', source = 'walk_in', starts_at = starts_at - interval '3 days', ends_at = ends_at - interval '3 days' WHERE id = $1`, [a4]);

  const s = await ok(await desk.get(at('/home/stats')));
  const today = s.today;
  expect(s.own).toBe(false);
  expect(s.bookings.days).toHaveLength(14);
  expect(s.bookings.days[13]).toMatchObject({ date: today, online: 1, desk: 1, walk_in: 0, total: 2 });
  expect(s.bookings.days[10]).toMatchObject({ date: addDays(today, -3), online: 0, desk: 0, walk_in: 1, total: 1 });
  expect(s.bookings.total).toBe(3);
  expect(s.bookings.sources).toEqual([
    { key: 'online', label: 'Online', count: 1 }, { key: 'desk', label: 'Desk', count: 1 }, { key: 'walk_in', label: 'Walk-in', count: 1 },
  ]);
  expect(s.revenue.days).toHaveLength(14);
  expect(s.revenue.days[13]).toMatchObject({ date: today, amount: 300 });
  expect(s.revenue.total).toBe(300);
  expect(s.todayByStatus.total).toBe(2);
  expect(Object.fromEntries(s.todayByStatus.statuses.map((x) => [x.key, x.count]))).toEqual({
    confirmed: 1, arrived: 0, in_treatment: 0, completed: 1, no_show: 0, cancelled: 1,
  });
  // Every service of a several-service visit counts; the walk-in three days ago counts if it was this month.
  const inMonth = addDays(today, -3).slice(0, 7) === today.slice(0, 7);
  const top = Object.fromEntries(s.topServices.services.map((x) => [x.id, x.count]));
  expect(top).toEqual({ [svc.plain.id]: inMonth ? 2 : 1, [svc.withDeposit.id]: 2 });
  expect(s.topServices.appointments).toBe(inMonth ? 3 : 2);
  expect(s.topServices.from).toBe(`${today.slice(0, 8)}01`);

  // Reception has no reports, so no home charts.
  const desk2 = await staff(newClient, desk, { role: 'reception', email: 'qa-reports-desk2@example.test', mobile: '+91 98450 82012' });
  expect((await desk2.get(at('/home/stats'))).status).toBe(403);
});

test('everyone gets a Dashboard for their own job: practitioner, nurse and reception', async ({ newClient }) => {
  const owner1 = await owner(newClient);
  const ok = async (res, status = 200) => {
    expect(res.status, JSON.stringify(res.json)).toBe(status);
    return res.json;
  };
  const p = (await ok(await owner1.post(at('/patients'), { firstName: 'Meena', lastName: 'Iyer', dateOfBirth: '1979-03-01', gender: 'Female', mobile: '98450 82101' }), 201)).patient;
  const walkIn = (await ok(await owner1.post(at('/appointments'), { patientId: p.id, serviceId: svc.plain.id, mode: 'walk_in' }), 201)).appointments[0].id;
  await ok(await owner1.post(at(`/visits/${walkIn}/check-in`), { identityConfirmed: true }));

  // The owner is a practitioner, but has the clinic-wide Dashboard; their own figures still come back as a practitioner's.
  const mine = await ok(await owner1.get(at('/home/mine')));
  expect(mine.kind).toBe('practitioner');
  expect(mine.counts).toMatchObject({ today: 1, toSee: 1, waiting: 1, done: 0, walkIns: 1, plans: 0 });
  expect(mine.visits.days).toHaveLength(14);
  expect(mine.visits.days.at(-1)).toMatchObject({ date: mine.today, total: 1 });
  expect(mine.topServices.services[0]).toMatchObject({ name: svc.plain.name, count: 1 });

  // A nurse with no one ticked assists every practitioner: today's patients, and the tasks given to them.
  const nurse = await staff(newClient, owner1, { role: 'nurse', email: 'qa-reports-nurse@example.test', mobile: '+91 98450 82102' });
  const nurseId = (await one('SELECT id FROM clinic_users WHERE email = $1', ['qa-reports-nurse@example.test'])).id;
  await q(`INSERT INTO clinic_tasks (clinic_id, batch_id, title, assigned_to, created_by, due_at, status) VALUES
            ($1, gen_random_uuid(), 'Sterilise tray', $2, $3, now() - interval '2 hours', 'open'),
            ($1, gen_random_uuid(), 'Restock gloves', $2, $3, now() - interval '1 day', 'done')`, [c.clinicId, nurseId, c.ownerId]);
  const n = await ok(await nurse.get(at('/home/mine')));
  expect(n.kind).toBe('nurse');
  expect(n.counts).toMatchObject({ today: 1, waiting: 1, tasksOverdue: 1 });
  expect(n.tasks.days).toHaveLength(14);
  expect(n.tasks.done).toBe(1);
  expect(n.visits, 'no practitioner figures for a nurse').toBeUndefined();

  // Reception: everyone's day, walk-ins, bookings by source and follow-ups to book.
  // The Free plan includes one staff login besides practitioners: give this clinic a second one for the receptionist.
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 2 WHERE clinic_id = $1', [c.clinicId]);
  const desk = await staff(newClient, owner1, { role: 'reception', email: 'qa-reports-desk3@example.test', mobile: '+91 98450 82103' });
  const d = await ok(await desk.get(at('/home/mine')));
  expect(d.kind).toBe('desk');
  expect(d.counts).toMatchObject({ today: 1, waiting: 1, walkIns: 1, recalls: 0 });
  expect(d.bookings.days).toHaveLength(14);
  expect(d.bookings.sources.find((s) => s.key === 'walk_in').count).toBe(1);
  expect(d.todayByStatus.statuses.find((s) => s.key === 'arrived').count).toBe(1);
  expect(d.tasks, 'no task figures for reception').toBeUndefined();
});
