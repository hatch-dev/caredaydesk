// The platform admin's clinics list, clinic page, dashboard and audit log in the browser: what needs attention is found
// from the dashboard, the list keeps its filter and order, and every admin page fits a phone.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { ADMIN } from '../support/env.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';

const QUIET = { name: 'QA Quiet Dental', slug: 'qa-ui-platform-quiet', ownerEmail: 'qa-ui-platform-quiet@example.test' };
const BUSY = { name: 'QA Busy Dental', slug: 'qa-ui-platform-busy', ownerEmail: 'qa-ui-platform-busy@example.test' };
let quiet;
let busy;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  await removeClinics([QUIET.slug, BUSY.slug]);
});
test.beforeEach(async ({ page }) => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await signInPage(page, secret);
  if (quiet) return;
  quiet = await clinicWithOwner(page.request, QUIET);
  busy = await clinicWithOwner(page.request, BUSY);
  await q(`UPDATE clinic_users SET last_login_at = now() - interval '21 days', activated_at = now() - interval '30 days' WHERE id = $1`, [quiet.ownerId]);
  await q('UPDATE clinic_users SET last_login_at = now() WHERE id = $1', [busy.ownerId]);
});
test.afterAll(() => removeClinics([QUIET.slug, BUSY.slug]));

test('from the dashboard to a clinic that has gone quiet, and back to the same list', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.stats.kpis').getByText(/On trial|Past due/)).toHaveCount(0);
  await page.getByRole('link', { name: /^Needs attention/ }).click();
  await expect(page).toHaveURL(/\/clinics\?status=attention$/);
  await expect(page.getByRole('tab', { name: /^Needs attention/ })).toHaveAttribute('aria-selected', 'true');
  const row = page.getByRole('row').filter({ hasText: QUIET.name });
  await expect(row).toContainText(/No sign-in for 21 days · Setup unfinished: \d of 7 steps/);
  await expect(page.getByRole('row').filter({ hasText: BUSY.name })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /Trial|Past due/ })).toHaveCount(0);

  await page.getByLabel('Search clinics').fill('quiet');
  await page.getByLabel('Order').selectOption({ label: 'Most patients' });
  await expect(page).toHaveURL(/q=quiet/);
  await row.getByRole('link', { name: 'Manage' }).click();
  await expect(page.locator('.alert.warn').filter({ hasText: 'Needs attention:' })).toContainText('No sign-in for 21 days');
  await expect(page.getByRole('button', { name: 'Change plan' }), 'Free is the only plan').toHaveCount(0);
  await page.goBack();
  await expect(page.getByLabel('Search clinics')).toHaveValue('quiet');
  await expect(page.getByLabel('Order')).toHaveValue('patients');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByRole('row').filter({ hasText: BUSY.name })).toBeVisible();
});

test('the audit log: filters stay in the address, a custom period, and an empty list', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Audit log');
  await page.getByLabel('Clinic', { exact: true }).selectOption({ label: BUSY.name });
  await page.getByLabel('Type').selectOption({ label: 'Clinics' });
  const created = page.getByRole('row').filter({ hasText: 'Workspace created' });
  await expect(created).toHaveCount(1);
  await expect(created).toContainText(ADMIN.name);
  await expect(created).toContainText('Plan: Free');
  await page.reload();
  await expect(page.getByLabel('Clinic', { exact: true })).toHaveValue(busy.clinicId);
  await expect(created).toHaveCount(1);

  await page.getByLabel('Period').selectOption({ label: 'Choose dates' });
  await expect(created).toHaveCount(1);
  await page.getByLabel('To', { exact: true }).fill('2020-02-01');
  await expect(page.getByText('Choose a From date and a To date, with From first.')).toBeVisible();
  await page.getByLabel('From', { exact: true }).fill('2020-01-01');
  await expect(page.getByText('Nothing recorded for these filters.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByRole('row').nth(1)).toBeVisible();
});

test('every admin page fits the screen on a computer, a tablet and a phone', async ({ page }) => {
  test.setTimeout(120_000);
  const pages = ['/', '/clinics', `/clinics/${quiet.clinicId}`, `/clinics/${quiet.clinicId}?tab=activity`, '/plans', '/system-health', '/support-access', '/audit-log'];
  for (const width of [1440, 1366, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of pages) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('.loading-block, .loading-screen')).toHaveCount(0);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over, `${path} at ${width}: the page doesn't scroll sideways`).toBeLessThanOrEqual(0);
      const cut = await page.locator('.table-wrap').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).length);
      expect.soft(cut, `${path} at ${width}: no list scrolls sideways`).toBe(0);
      const unnamed = await page.locator('select, input, button').evaluateAll((els) => els.filter((e) => e.offsetParent && !e.labels?.length && !e.getAttribute('aria-label') && !e.textContent.trim()).map((e) => e.outerHTML));
      expect.soft(unnamed, `${path}: every control has a name`).toEqual([]);
    }
  }
});
