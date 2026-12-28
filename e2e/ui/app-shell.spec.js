// What every page shares, in the browser: the tab's title per panel, a new page opening at its top, "not found" pages
// with a way back, the admin menu, each panel only asking for its own session, and on a phone the alerts bell and lists
// that fit the screen.
import { test, expect } from '../support/fixtures.js';
import { resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';

const C = { name: 'QA Shell Dental', slug: 'qa-ui-shell', ownerEmail: 'qa-ui-shell-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
let owner;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
});
test.beforeEach(async ({ page }) => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await signInPage(page, secret);
  owner = await clinicWithOwner(page.request, C);
});
test.afterAll(() => removeClinics([C.slug]));

async function signInOwner(page) {
  const login = await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } });
  expect(login.ok()).toBe(true);
  const mfa = await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } });
  expect(mfa.ok()).toBe(true);
}

test('titles, menus and moving between pages in the admin and clinic panels', async ({ page }) => {
  await test.step('admin: every section is in the menu; an unknown address offers the way back', async () => {
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Main' });
    await expect(menu.getByRole('link')).toHaveText(['Dashboard', 'Clinics', 'Plans', 'System health', 'Support access', 'Audit log']);
    await menu.getByRole('link', { name: 'System health' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('System health');
    await expect(page).toHaveTitle('System health · Admin · CareDayDesk');
    await page.goto('/nowhere');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
    await page.getByRole('link', { name: 'Go to the dashboard' }).click();
    await expect(page).toHaveTitle('Dashboard · Admin · CareDayDesk');
  });

  await page.context().clearCookies();
  await signInOwner(page);
  const adminChecks = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname === '/api/auth/session') adminChecks.push(r.url()); });

  await test.step('clinic: a page opened from far down another one starts at its top', async () => {
    await page.setViewportSize({ width: 1280, height: 420 });
    await page.goto(`/clinic/${C.slug}/setup/booking`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booking rules');
    await expect(page).toHaveTitle(`Clinic setup · ${C.name} · CareDayDesk`);
    await page.getByRole('button', { name: 'Save changes' }).scrollIntoViewIfNeeded();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Audit & data' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Audit & data');
    await expect(page).toHaveTitle(`Audit & data · ${C.name} · CareDayDesk`);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Audit & data' }), 'the open page is in view in the menu').toBeInViewport();
  });

  await test.step('clinic: an unknown address offers the way back', async () => {
    await page.goto(`/clinic/${C.slug}/nowhere`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
    await page.getByRole('link', { name: 'Go to your start page' }).click();
    await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/dashboard$`));
  });

  await test.step('patient portal: its own title, and a page for an unknown address', async () => {
    await page.goto('/my/nowhere');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
    await expect(page).toHaveTitle('Page not found · CareDayDesk');
    await expect(page.getByRole('link', { name: 'Go to my bookings' })).toHaveAttribute('href', '/my');
  });
  expect(adminChecks, 'only the admin panel checks the admin session').toEqual([]);
});

test('on a phone: alerts are a bell in the menu bar, and lists fit without scrolling sideways', async ({ page }) => {
  await page.context().clearCookies();
  await signInOwner(page);
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto(`/clinic/${C.slug}/staff`);
  const bell = page.getByRole('button', { name: /^Alerts · \d+$/ });
  await expect(bell).toHaveCount(1);
  await bell.click();
  await expect(page.getByRole('heading', { name: 'Alerts' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Each list: the button on a row is on the screen, and nothing is cut off at the side.
  for (const [path, action] of [['staff', 'View Dr QA Owner'], ['staff/roles', 'Edit Reception'], ['setup/forms', /^Edit /], ['setup/services', /^Edit /], ['setup/tax', /^Edit /]]) {
    await page.goto(`/clinic/${C.slug}/${path}`);
    const link = page.getByRole('link', { name: action }).or(page.getByRole('button', { name: action })).first();
    if (path === 'setup/tax') { // rates show once the clinic charges tax
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tax & invoices');
      if (!(await link.count())) continue;
    }
    await expect(link).toBeVisible();
    const box = await link.boundingBox();
    expect(box.x + box.width, `${path}: the button is on the screen`).toBeLessThanOrEqual(390);
    const cut = await page.locator('.table-wrap').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).length);
    expect(cut, `${path}: no list scrolls sideways`).toBe(0);
  }
  const active = page.getByRole('navigation', { name: 'Clinic setup' }).locator('a.on');
  await expect(active, 'the open setup page is in view in its menu').toBeInViewport({ ratio: 0.9 });
});
