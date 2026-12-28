// Clinic pages and dashboard: delete (super-admins only, after typing the workspace name), the section tabs and the summary cards.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { ADMIN } from '../support/env.js';
import { enrollAdmin, signInPage } from '../support/flows.js';

const NAME = 'QA Delete Clinic';
const SLUG = 'qa-delete-clinic';
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
let secret;

async function cleanUp() {
  await q("DELETE FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]);
  await q('DELETE FROM clinics WHERE slug = $1', [SLUG]);
  await q("UPDATE admins SET role = 'super_admin' WHERE lower(email) = $1", [ADMIN.email]);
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

/** Create a clinic through the wizard API, signed in as the page's admin. */
async function createClinic(page) {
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
  await call('PUT', `/api/drafts/${draft.id}/steps/4`, { fullName: 'QA Delete Owner', email: 'qa-delete-owner@example.test', mobile: '+91 98450 12345' });
  return (await call('POST', `/api/drafts/${draft.id}/create`, {})).clinic.id;
}

test('a super-admin deletes a clinic after typing its workspace name', async ({ page }) => {
  const id = await createClinic(page);
  await page.goto(`/clinics/${id}`);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`Delete ${NAME}?`);
  await expect(dialog).toContainText("This can't be undone");
  const confirm = dialog.getByRole('button', { name: 'Delete clinic permanently' });
  await expect(confirm, 'nothing typed yet').toBeDisabled();
  await dialog.getByLabel(`Type ${SLUG} to confirm`).fill('qa-delete');
  await expect(confirm, 'not the full name').toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('delete-dialog.png') });

  // Cancel keeps the clinic.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();

  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog').getByLabel(`Type ${SLUG} to confirm`).fill(SLUG);
  await page.getByRole('dialog').getByRole('button', { name: 'Delete clinic permanently' }).click();

  await expect(page).toHaveURL(/\/clinics$/);
  await expect(page.locator('.alert.success[role="status"]')).toHaveText(`${NAME} was deleted.`);
  await expect(page.getByText(NAME, { exact: true })).toHaveCount(0);
  expect(await q('SELECT id FROM clinics WHERE id = $1', [id])).toEqual([]);
  await page.goto(`/clinics/${id}`);
  await expect(page.getByText(/not found|no longer exists|doesn't exist/i).first()).toBeVisible();
});

test('support staff do not see the Delete button', async ({ page }) => {
  const id = await createClinic(page);
  await q("UPDATE admins SET role = 'support' WHERE lower(email) = $1", [ADMIN.email]);
  await page.goto(`/clinics/${id}`);
  await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Suspend' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
});

test('the clinic page has only Overview and Activity log tabs; old tab links open Overview', async ({ page }) => {
  const id = await createClinic(page);
  await page.goto(`/clinics/${id}?tab=health`);
  const tabs = page.getByRole('navigation', { name: 'Clinic sections' }).getByRole('link');
  await expect(tabs).toHaveText(['Overview', 'Activity log']);
  await expect(tabs.filter({ hasText: 'Overview' })).toHaveClass(/on/);
  await expect(page.getByText('Platform messages')).toHaveCount(0);
  for (const old of ['subscription', 'admins', 'modules']) {
    await page.goto(`/clinics/${id}?tab=${old}`);
    await expect(tabs.filter({ hasText: 'Overview' }), old).toHaveClass(/on/);
    await expect(page.getByRole('heading', { name: 'Clinic details' })).toBeVisible();
  }
  const res = await page.request.get(`/api/clinics/${id}/messages`, { headers: HEADERS });
  expect(res.status(), 'messages endpoint removed').toBe(404);
  const put = await page.request.put(`/api/clinics/${id}/modules`, { headers: HEADERS, data: { enabled: [], limits: {} } });
  expect(put.status(), 'modules endpoint removed').toBe(404);
});

test('the clinics list has On trial and Past due cards and filters only while a clinic is in them', async ({ page }) => {
  const id = await createClinic(page);
  await page.goto('/clinics');
  const cards = page.locator('.stats.kpis > *');
  const filters = page.getByRole('tablist', { name: 'Filter by status' }).getByRole('tab');
  await expect(filters).toHaveText([/^All/, /^Active/, /^Invite pending/, /^Needs attention/, /^Suspended/]);
  await expect(cards, 'the Free plan has no trial and no bill').toHaveCount(0);
  await q(`UPDATE clinics SET status = 'past_due' WHERE id = $1`, [id]);
  await q(`UPDATE clinic_users SET status = 'active' WHERE clinic_id = $1`, [id]);
  await page.reload();
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText('On trial');
  await expect(cards.nth(1)).toContainText('Past due');
  await expect(filters).toHaveText([/^All/, /^Active/, /^Invite pending/, /^Needs attention/, /^Past due1$/, /^Suspended/]);
  await expect(page.getByText('Message failures')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('clinics-cards.png') });
});

test('the dashboard: tiles that open the list, no platform-alerts card, no Needs attention list and no sidebar Create clinic button', async ({ page }) => {
  await createClinic(page);
  await page.goto('/');
  await expect(page.locator('.hero')).toContainText('Set up a clinic workspace in 5 steps.');
  const cards = page.locator('.stats.kpis > *');
  // Clinic counts, then platform totals: patients on every clinic's list and bookings made this month (counts only).
  // Suspended, On trial and Past due show only while a clinic is in them.
  const labels = ['Active clinics', 'Needs attention', 'Invite pending', 'Setups in draft', 'Patients, all clinics', 'Bookings this month'];
  await expect(cards).toHaveCount(labels.length);
  for (const [i, label] of labels.entries()) await expect(cards.nth(i)).toContainText(label);
  await expect(page.locator('.stats.kpis > a'), 'every tile opens a list').toHaveCount(labels.length);
  await expect(page.getByText('Platform alerts')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Needs attention' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Continue a setup' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Main menu' }).getByRole('link', { name: 'Create clinic' }), 'no Create clinic button in the sidebar').toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Start clinic setup' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Main menu' }).getByText('Menu', { exact: true }), 'no Menu label').toHaveCount(0);
  const body = await (await page.request.get('/api/dashboard', { headers: HEADERS })).json();
  expect(Object.keys(body).sort()).toEqual(['charts', 'drafts', 'recentClinics', 'stats']);
  // The overview charts: clinic counts only, no patient or clinical figures.
  expect(Object.keys(body.charts).sort()).toEqual(['liveCount', 'months', 'onboarding', 'plans', 'seats', 'statuses', 'total']);
  expect(body.charts.months).toHaveLength(12);
  await expect(page.getByRole('heading', { level: 3 })).toHaveText(['Clinics added, last 12 months', 'Owner onboarding']);
  expect(body.stats).not.toHaveProperty('failures24h');
  await page.screenshot({ path: test.info().outputPath('dashboard.png') });
});
