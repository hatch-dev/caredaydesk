// Staff of several roles in one clinic, each signed in to its own browser window.
import { expect, test } from '@playwright/test';
import { q } from './db.js';
import { acceptInvite, freshClinicCode } from './clinic.js';
import { E2E } from './env.js';

export const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const PASSWORD = 'Portal-Desk-2026';

/** Signs in through the API, in the page's own cookies. */
export async function signInAs(page, slug, { email, password = PASSWORD, secret, id }) {
  const post = (path, data) => page.request.post(`/api/clinic/${slug}${path}`, { headers: HEADERS, data });
  expect((await post('/auth/login', { email, password })).ok(), `sign-in of ${email}`).toBe(true);
  expect((await post('/auth/mfa', { code: await freshClinicCode(secret, id) })).ok(), `2-step of ${email}`).toBe(true);
}

/** Invites one person per role (`ownerPage` is the owner's) and returns { role: page }. */
export async function staffPages(browser, ownerPage, { slug, clinicId }, roles) {
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 20 WHERE clinic_id = $1', [clinicId]);
  const out = {};
  for (const [i, role] of roles.entries()) {
    const email = `${slug}-${role}@example.test`;
    const res = await ownerPage.request.post(`/api/clinic/${slug}/staff`, { headers: HEADERS, data: { name: `QA ${role}`, email, role, mobile: `+91 98450 5200${i}`, mobileCountry: 'IN' } });
    expect(res.status(), await res.text()).toBe(201);
    const { staff } = await res.json();
    const context = await browser.newContext({ baseURL: E2E.webUrl });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const { secret } = await acceptInvite(page.request, staff.id, PASSWORD);
    await context.clearCookies();
    await signInAs(page, slug, { email, secret, id: staff.id });
    out[role] = page;
  }
  return out;
}

/** The words of the side menu, once it is there. */
export async function menu(page) {
  await page.locator('.clinic-nav a').first().waitFor();
  return (await page.locator('.clinic-nav a').allInnerTexts()).map((x) => x.trim());
}

/** Waits for the page's own content: its heading is there and nothing still says "Loading…". */
export async function loaded(page) {
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.locator('.loading-block, .loading-screen')).toHaveCount(0);
}

/** A picture of the whole page, once it has loaded, beside the test's results. */
export async function shot(page, name) {
  await loaded(page);
  await page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });
}

/** Fails when the page itself scrolls sideways at any of these widths. */
export async function fitsAt(page, widths = [1280, 820, 390]) {
  await loaded(page);
  const before = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { message: `${page.url()} at ${width}px` }).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize(before);
}
