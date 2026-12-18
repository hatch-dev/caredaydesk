// S12: after "Create clinic workspace", the ready page shows the result, the clinic's details and the owner's next steps.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { E2E } from '../support/env.js';

// Running locally there is no domain: a clinic's address is the clinic app's plus /clinic/<slug>.
const LOCAL = new URL(E2E.webUrl).host;

const NAME = 'QA Ready Clinic';
const SLUG = 'qa-ready-clinic';
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
let secret;

async function cleanUp() {
  await q("DELETE FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]);
  await q('DELETE FROM clinics WHERE slug = $1', [SLUG]);
}

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret } = await enrollAdmin());
});
test.beforeEach(async ({ apiServer, page }) => {
  await apiServer.restart();
  await resetAuthState();
  await cleanUp();
  await signInPage(page, secret);
});
test.afterAll(cleanUp);

/** A draft with steps 1 to 4 saved, ready for review. */
async function prepareDraft(page) {
  const call = async (method, url, data) => {
    const res = await page.request.fetch(url, { method, headers: HEADERS, data });
    expect(res.status(), `${method} ${url}: ${await res.text()}`).toBeLessThan(300);
    return res.json();
  };
  const { draft } = await call('POST', '/api/drafts', {
    displayName: NAME, specialties: ['dental'], primarySpecialty: 'dental', email: 'frontdesk@example.test', addressLine: '1 Test Road',
    country: 'IN', phone: '+91 80 4123 4510', stateCode: 'KA', city: 'Bengaluru', postalCode: '560038',
  });
  await call('PUT', `/api/drafts/${draft.id}/steps/2`, { slug: SLUG, taxRegistered: false });
  await call('PUT', `/api/drafts/${draft.id}/steps/3`, { planCode: 'free' });
  await call('PUT', `/api/drafts/${draft.id}/steps/4`, { fullName: 'Dr. QA Ready', email: 'qa-ready-owner@example.test', mobile: '+91 98450 12345' });
  return { draft, call };
}

test('the ready page leads with the result and shows what happens next', async ({ page }) => {
  const { draft } = await prepareDraft(page);
  await page.goto(`/clinics/new/${draft.id}/5`);
  await page.getByRole('button', { name: 'Create clinic workspace' }).click();
  await expect(page).toHaveURL(/\/clinics\/[0-9a-f-]+\/ready$/);

  const hero = page.locator('.ready-hero');
  await expect(hero.getByRole('heading', { level: 1 })).toHaveText(`${NAME} is ready`);
  await expect(hero).toContainText('Dr. QA Ready has been invited to finish setting it up.');
  await expect(hero.getByRole('link', { name: 'Open clinic' })).toBeVisible();
  await expect(hero.getByRole('button', { name: 'Copy invite link' })).toBeVisible();
  await expect(hero.getByRole('link', { name: 'Create another clinic' })).toHaveAttribute('href', '/clinics/new');

  const details = page.locator('.ready-details');
  await expect(details).toContainText(`${LOCAL}/clinic/${SLUG}`);
  await expect(details).toContainText('Off until the owner publishes');
  await expect(details).toContainText('qa-ready-owner@example.test');
  await expect(details).toContainText(/Link expires \d{1,2} \w{3} \d{4}/);
  // The tests' server writes messages to the outbox, so both channels say so, with the note explaining it.
  await expect(details.locator('.badge')).toContainText(['Active', 'Email: Written to outbox (dev)', 'SMS: Written to outbox (dev)']);
  await expect(page.getByText('Development mode: messages marked "outbox"')).toBeVisible();

  await expect(page.locator('.ready-checklist, .ready-tick'), 'no set-up card').toHaveCount(0);
  await expect(page.locator('.journey li')).toHaveCount(5);
  await expect(page.locator('.journey li').first()).toContainText(`"Set up ${NAME} on CareDayDesk"`);
  await page.screenshot({ path: test.info().outputPath('ready.png'), fullPage: true });

  // Reloaded (no creation result to hand), the page still works from the clinic's details.
  await page.reload();
  await expect(page.locator('.ready-hero h1')).toHaveText(`${NAME} is ready`);
  await expect(page.locator('.ready-details')).toContainText('qa-ready-owner@example.test');
  await page.getByRole('link', { name: 'Open clinic' }).click();
  await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();
});

test('the ready page fits a phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { draft, call } = await prepareDraft(page);
  const { id } = (await call('POST', `/api/drafts/${draft.id}/create`, {})).clinic;
  await page.goto(`/clinics/${id}/ready`);
  await expect(page.locator('.ready-hero h1')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no horizontal scrolling').toBeLessThanOrEqual(0);
  await page.screenshot({ path: test.info().outputPath('ready-phone.png'), fullPage: true });
});
