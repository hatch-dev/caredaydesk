// Billing and Review pages in the browser: the Invoices filters, pages, CSV and reminder; the extra report tabs; the
// notice about earlier days not closed; the end-of-day summary settings.
import fs from 'node:fs';
import { test, expect } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';

const C = { name: 'QA Money UI Dental', slug: 'qa-ui-money', ownerEmail: 'qa-ui-money-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const TZ = 'Asia/Kolkata';
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let owner;
let svc;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async ({ page }) => {
  await removeClinics([C.slug]);
  await signInPage(page, adminSecret);
  owner = await clinicWithOwner(page.request, C);
  svc = await makeBookable(owner);
  await q('UPDATE clinics SET timezone = $2 WHERE id = $1', [owner.clinicId, TZ]);
  await page.context().clearCookies();
  expect((await page.request.post(at('/auth/login'), { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(at('/auth/mfa'), { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const post = async (page, path, data, status = 200) => {
  const r = await page.request.post(at(path), { headers: HEADERS, data });
  expect(r.status(), await r.text()).toBe(status);
  return r.json();
};
const register = async (page, firstName, mobile, more = {}) => (await post(page, '/patients', { firstName, lastName: 'Patel', dateOfBirth: '1985-02-01', gender: 'Male', mobile, email: `p${mobile.replace(/\D/g, '')}@example.test`, ...more }, 201)).patient;
const noSideways = async (page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test('invoices: filters, pages, the CSV and a reminder', async ({ page }) => {
  const p = await register(page, '=Kiran', '98450 72001', { prefs: { whatsapp: true, sms: true, email: false } });
  // 59 old unpaid ones, and one from today; a name a spreadsheet would take for a formula.
  await q(`INSERT INTO invoices (clinic_id, patient_id, number, status, payment_state, subtotal, total, issued_at, issued_by)
           SELECT $1, $2, 'T-' || lpad(n::text, 3, '0'), 'issued', 'unpaid', 100, 100, now() - interval '40 days', $3 FROM generate_series(1, 59) n`, [owner.clinicId, p.id, owner.ownerId]);
  const inv = await post(page, `/patients/${p.id}/invoices`, { items: [{ serviceId: svc.plain.id, qty: 1, price: 500 }] }, 201);

  await page.goto(`/clinic/${C.slug}/invoices`);
  await expect(page.locator('.inv-sum')).toHaveText(/60 invoices.*₹6,400.*billed.*₹6,400.*due/);
  await expect(page.locator('.inl-row')).toHaveCount(50);
  await page.getByRole('button', { name: /Next/ }).click();
  await expect(page.locator('.inl-row')).toHaveCount(10);

  // A filter starts again at the first page; the totals follow it.
  await page.getByRole('button', { name: 'Filters' }).click();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  await page.getByLabel('From', { exact: true }).fill(today);
  await expect(page.locator('.inl-row')).toHaveCount(1);
  await expect(page.locator('.inv-sum')).toHaveText(/1 invoice.*₹500/);
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()]);
  expect(file.suggestedFilename()).toBe(`invoices-from-${today}.csv`);
  const csv = fs.readFileSync(await file.path(), 'utf8').split('\r\n');
  expect(csv).toHaveLength(2);
  expect(csv[1]).toContain(`"${inv.number}"`);
  expect(csv[1], 'a name can’t run as a formula').toContain(`"'=Kiran Patel"`);
  await expect(page.getByRole('status')).toHaveText('1 invoice downloaded.');
  await page.getByLabel('Payment', { exact: true }).selectOption('paid');
  await expect(page.getByText('No invoices match these filters.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.locator('.inl-row')).toHaveCount(50);

  // The reminder: from the row, then the button rests for a day; the invoice page says when it went.
  await page.getByRole('button', { name: `Send reminder: ${inv.number}` }).click();
  await expect(page.getByRole('status')).toHaveText(new RegExp(`Reminder for ${inv.number} sent by (WhatsApp|SMS|email)\\.`));
  await expect(page.getByRole('button', { name: `Send reminder: ${inv.number}` })).toBeDisabled();
  const row = page.locator('.inl-row').filter({ hasText: inv.number });
  await expect(row).toContainText(/Reminded \d+ \w{3}/);
  await row.getByRole('link', { name: inv.number, exact: true }).click();
  await expect(page.getByText(/^Reminded \d+ \w+ by /)).toBeVisible();
  await expect(page.getByRole('button', { name: /Send reminder/ })).toBeDisabled();
  // A reason when it can't be sent.
  await q('UPDATE invoices SET reminded_at = NULL WHERE id = $1', [inv.id]);
  await q('UPDATE patients SET mobile = NULL, email = NULL WHERE id = $1', [p.id]);
  await page.reload();
  await page.getByRole('button', { name: /Send reminder/ }).click();
  await expect(page.getByRole('alert')).toContainText('no mobile number or email address');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`/clinic/${C.slug}/invoices`);
  await expect(page.locator('.inl-row')).toHaveCount(50);
  await noSideways(page);
});

test('reports: the groups, the new tabs and their CSV', async ({ page }) => {
  const names = ['Asha', 'Bela', 'Chirag', 'Dev', 'Esha', 'Farid'];
  const reasons = ['Feeling better', 'Work came up', 'Feeling better', 'Clinic closed'];
  const patients = [];
  for (const [i, n] of names.entries()) patients.push(await register(page, n, `98450 7300${i}`));
  for (let i = 0; i < 24; i++) {
    const id = (await post(page, '/appointments', { patientId: patients[i % 6].id, serviceId: svc.plain.id, mode: 'walk_in' }, 201)).appointments[0].id;
    const start = `((((now() AT TIME ZONE '${TZ}')::date - $2::int) + make_interval(hours => $3)) AT TIME ZONE '${TZ}')`;
    await q(`UPDATE appointments SET overlap_ok = true, starts_at = ${start}, ends_at = ${start} + interval '30 minutes', busy_until = ${start} + interval '30 minutes' WHERE id = $1`, [id, i % 12, 9 + ((i * 5) % 9)]);
    if (i % 6 === 5) await q(`UPDATE appointments SET status = 'cancelled', cancelled_by = $3, cancel_reason = $2, cancelled_at = starts_at - make_interval(hours => $4) WHERE id = $1`, [id, reasons[(i - 5) / 6], i > 20 ? 'clinic' : 'patient', i]);
    else await q(`UPDATE appointments SET status = 'completed', arrived_at = starts_at, started_at = starts_at + make_interval(mins => $2), completed_at = ends_at + interval '30 minutes' WHERE id = $1`, [id, 5 + i]);
  }
  const rate = await one(`INSERT INTO clinic_tax_rates (clinic_id, name, rate) VALUES ($1, 'GST QA 18%', 18) RETURNING id`, [owner.clinicId]);
  await q(`UPDATE clinics SET tax_registered = true, tax_id = '29ABCDE1234F1Z5' WHERE id = $1`, [owner.clinicId]);
  await q('UPDATE clinic_services SET tax_rate_id = $2 WHERE id = $1', [svc.withDeposit.id, rate.id]);
  const taxed = await post(page, `/patients/${patients[0].id}/invoices`, { items: [{ serviceId: svc.withDeposit.id, qty: 1, discountPct: 10 }] }, 201);
  await page.goto(`/clinic/${C.slug}/invoices/${taxed.id}`);
  await expect(page.getByText('Clinic GSTIN: 29ABCDE1234F1Z5')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'GST QA 18%', exact: true })).toBeVisible();

  await page.goto(`/clinic/${C.slug}/reports`);
  await page.getByLabel('Date range').selectOption('custom');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  await page.getByLabel('From', { exact: true }).fill(new Date(Date.parse(today) - 13 * 86_400_000).toISOString().slice(0, 10));
  await page.getByLabel('To', { exact: true }).fill(today);
  const openTab = async (group, name) => {
    await page.getByRole('tab', { name: group, exact: true }).click();
    await page.getByRole('tab', { name, exact: true }).click();
    await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
    return page.getByRole('region', { name, exact: true });
  };
  const csv = async () => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
    return fs.readFileSync(await file.path(), 'utf8').split('\r\n');
  };

  await expect(await openTab('Appointments', 'Cancellations')).toContainText('Feeling better');
  expect((await csv()).length).toBeGreaterThan(3);
  await expect(await openTab('Appointments', 'New and returning')).toContainText('New patients');
  await expect(await openTab('Appointments', 'Busiest hours')).toContainText('Mon');
  expect((await csv())[0]).toContain('Monday');
  await expect(await openTab('Appointments', 'Waiting time')).toContainText('Dr. QA Owner');
  await expect(await openTab('Money', 'Tax')).toContainText('GST QA 18%');
  expect((await csv())[1]).toContain('"GST QA 18%"');
  await expect(await openTab('Money', 'Discounts')).toContainText('Dr. QA Owner');
  await expect(await openTab('Team and services', 'Booked hours')).toContainText('Dr. QA Owner');
  // The page's filters apply here too: walk-ins only, so nothing booked online.
  await openTab('Appointments', 'Busiest hours');
  await page.getByLabel('Source').selectOption({ label: 'Online' });
  await expect(page.getByText('No bookings in this range.')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await noSideways(page);
});

test('collections: earlier days not closed; setup: the end-of-day summary', async ({ page }) => {
  const p = await register(page, 'Kiran', '98450 72001');
  const inv = await post(page, `/patients/${p.id}/invoices`, { items: [{ serviceId: svc.plain.id, qty: 1, price: 500 }] }, 201);
  for (const back of [2, 4, 9]) {
    await q(`INSERT INTO invoice_payments (clinic_id, invoice_id, method, amount, reference, state, collected_at) VALUES ($1, $2, 'cash', 50, '', 'reconciled', now() - make_interval(days => $3))`, [owner.clinicId, inv.id, back]);
  }
  await page.goto(`/clinic/${C.slug}/collections`);
  const notice = page.locator('.col-unclosed');
  await expect(notice).toContainText('3 earlier days aren’t closed:');
  await notice.getByRole('button').first().click();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() - 9 * 86_400_000));
  await expect(page.locator('input[type=date]')).toHaveValue(day);
  await expect(page.locator('.table')).toContainText('Kiran Patel');
  await page.goto(`/clinic/${C.slug}/collections?date=${day}`);
  await expect(page.locator('input[type=date]')).toHaveValue(day);

  // Off until the owner turns it on.
  await page.goto(`/clinic/${C.slug}/setup/payments`);
  const card = page.locator('form').filter({ has: page.getByRole('heading', { name: 'End-of-day summary' }) });
  await expect(card.getByLabel('Email the day’s figures')).not.toBeChecked();
  await expect(card.getByLabel(/send at/)).toHaveCount(0);
  await card.getByLabel('Email the day’s figures').check();
  await card.getByLabel(/send at/).selectOption('21:00');
  await expect(card).toContainText('Dr. QA Owner (owner)');
  await card.getByRole('button', { name: 'Save summary email' }).click();
  await expect(card).toContainText('Saved: End-of-day summary turned on');
  await expect.poll(async () => (await one(`SELECT settings->'daySummary' AS s FROM clinics WHERE id = $1`, [owner.clinicId])).s).toEqual({ on: true, at: '21:00', managers: [] });
  await page.reload();
  await expect(card.getByLabel('Email the day’s figures')).toBeChecked();
  await expect(card.getByLabel(/send at/)).toHaveValue('21:00');
});
