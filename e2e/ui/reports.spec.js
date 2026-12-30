// Reports (A01) in the browser: the overview cards, the collections chart with its hover split, the tabs, a filter,
// a custom range and the CSV export.
import fs from 'node:fs';
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable, publish } from '../support/portal.js';

const C = { name: 'QA Reports UI Dental', slug: 'qa-ui-reports', ownerEmail: 'qa-ui-reports-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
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
  await page.context().clearCookies();
  expect((await page.request.post(at('/auth/login'), { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(at('/auth/mfa'), { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

test('overview, chart, tabs, a filter, a custom range and CSV', async ({ page }) => {
  const post = async (path, data, status = 200) => {
    const r = await page.request.post(at(path), { headers: HEADERS, data });
    expect(r.status(), await r.text()).toBe(status);
    return r.json();
  };
  // Two billed walk-ins today: a 4500 root canal paid 1000 cash + 3500 UPI, and a 500 check-up left owing.
  const visit = async (firstName, mobile, service) => {
    const p = (await post('/patients', { firstName, lastName: 'Shah', dateOfBirth: '1985-02-01', gender: 'Female', mobile, email: `p${mobile.replace(/\D/g, '')}@example.test` }, 201)).patient;
    const id = (await post('/appointments', { patientId: p.id, serviceId: service.id, mode: 'walk_in' }, 201)).appointments[0].id;
    await post(`/visits/${id}/check-in`, { identityConfirmed: true });
    await post(`/visits/${id}/sign`, { items: [{ serviceId: service.id, done: true }] });
    await post(`/visits/${id}/invoice/issue`);
    return id;
  };
  const rc = await visit('Meera', '98450 91001', svc.withDeposit);
  await post(`/visits/${rc}/payments`, { payments: [{ method: 'cash', amount: 1000 }, { method: 'upi', amount: 3500, reference: 'UTR777' }] });
  await visit('Nisha', '98450 91002', svc.plain);

  await page.goto(`/clinic/${C.slug}`);
  await page.getByRole('link', { name: 'Reports', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Reports');

  await test.step('overview: the cards and the chart', async () => {
    await expect(page.getByRole('region', { name: 'Appointments' })).toContainText('2');
    await expect(page.getByRole('region', { name: 'Collected' })).toContainText('₹4,500');
    await expect(page.getByRole('region', { name: 'Receivables' })).toContainText('₹500');
    await expect(page.getByRole('region', { name: 'Receivables' })).toContainText('1 invoice open');
    const today = page.locator('.bar-slot').last();
    await today.hover();
    await expect(page.getByRole('tooltip')).toContainText('₹4,500');
    await expect(page.getByRole('tooltip')).toContainText('Cash ₹1,000');
    await expect(page.getByRole('tooltip')).toContainText('UPI ₹3,500');
    await expect(page.getByRole('region', { name: 'Practitioner revenue and attendance' })).toContainText('₹5,000');
    await shot(page, 'a01-overview.png');
  });

  await test.step('tabs: receivables and daily collections, exported to CSV', async () => {
    await page.getByRole('tab', { name: 'Money' }).click();
    await expect(page.getByRole('tab', { name: 'Money' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: 'Receivables' }).click();
    await expect(page.getByRole('tab', { name: 'Receivables' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.table tbody tr')).toHaveCount(1);
    await expect(page.locator('.table tbody')).toContainText('Nisha Shah');
    await page.getByRole('tab', { name: 'Daily collections' }).click();
    await expect(page.locator('.table tfoot')).toContainText('₹4,500');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
    expect(download.suggestedFilename()).toMatch(/^report-collections-\d{4}-\d{2}-01-to-\d{4}-\d{2}-\d{2}\.csv$/);
    const csv = fs.readFileSync(await download.path(), 'utf8').split('\r\n');
    expect(csv[0]).toBe('"Day","Cash","UPI","Card","Bank","Online","Refunds","Net"');
    expect(csv.at(-1)).toMatch(/^"\d{4}-\d{2}-\d{2}","1000","3500","0","0","0","0","4500"$/);
    await shot(page, 'a01-collections.png');
  });

  await test.step('a service filter and a custom range', async () => {
    await page.getByRole('tab', { name: 'Overview' }).click();
    await page.getByLabel('Service', { exact: true }).selectOption({ label: svc.plain.name });
    await expect(page.getByRole('region', { name: 'Collected' })).toContainText('₹0');
    await expect(page.getByRole('region', { name: 'Appointments' })).toContainText('1');
    await page.getByLabel('Service', { exact: true }).selectOption({ label: 'All' });
    await page.getByLabel('Date range').selectOption('custom');
    const to = await page.getByLabel('To', { exact: true }).inputValue();
    // An end before the start moves the start with it.
    const before = new Date(Date.parse(`${to}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
    await page.getByLabel('From', { exact: true }).fill(to);
    await page.getByLabel('To', { exact: true }).fill(before);
    await expect(page.getByLabel('From', { exact: true })).toHaveValue(before);
    await expect(page.getByRole('region', { name: 'Collected' })).toContainText('₹0');
  });
});

test('owners land on the Dashboard: the setup first while it is unfinished, then the charts; Today is the queue', async ({ page }) => {
  // Not finished yet (no rooms, no staff, booking page off): the setup banner and steps on top, then the charts.
  await page.goto(`/clinic/${C.slug}`);
  await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/dashboard$`));
  await expect(page.locator('.clinic-nav a.active')).toHaveText('Dashboard');
  await expect(page.locator('.home-hero')).toContainText('Set up your clinic');
  for (const name of ['Bookings, last 14 days', 'Revenue, last 14 days', 'Today by status', 'Top services this month']) {
    await expect(page.getByRole('region', { name })).toBeVisible();
  }
  await expect(page.locator('.setup-card'), 'the full list of steps is in Clinic setup').toHaveCount(0);
  const order = await page.evaluate(() => ['.home-hero', '.hc'].map((sel) => document.querySelector(sel)?.getBoundingClientRect().top ?? -1));
  expect(order.every((y, i) => y > 0 && (i === 0 || y > order[i - 1])), String(order)).toBe(true);
  await expect(page.getByRole('region', { name: 'Top services this month' })).toContainText('No bookings this month yet.');
  await expect(page.getByRole('heading', { name: 'Queue' })).toHaveCount(0);
  await shot(page, 'clinic-dashboard-setup.png');

  // Today is the day's queue with its counts, nothing else.
  await page.locator('.clinic-nav').getByRole('link', { name: 'Today' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Today');
  await expect(page.locator('.today-stats')).toBeVisible();
  await expect(page.locator('.setup-card')).toHaveCount(0);
  await expect(page.locator('.hc')).toHaveCount(0);

  // Finished: the Dashboard without the setup steps, just the charts. Reports is one click away.
  await q(`INSERT INTO clinic_rooms (clinic_id, name, kind) VALUES ($1, 'Chair 1', 'chair')`, [owner.clinicId]);
  const inv = await page.request.post(at('/staff'), { headers: HEADERS, data: { name: 'Anita R', email: 'qa-ui-reports-desk@example.test', role: 'reception', mobile: '+91 98450 74001', mobileCountry: 'IN' } });
  expect(inv.status(), await inv.text()).toBe(201);
  await publish(owner);
  await page.goto(`/clinic/${C.slug}`);
  await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/dashboard$`));
  await expect(page.getByRole('region', { name: 'Bookings, last 14 days' })).toBeVisible();
  await expect(page.locator('.setup-card')).toHaveCount(0);
  await expect(page.locator('.home-hero')).toHaveCount(0);
  await shot(page, 'clinic-dashboard.png');
  await page.getByRole('link', { name: 'Open reports' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Reports');
  await page.locator('.clinic-brand').first().click();
  await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/dashboard$`));
});
