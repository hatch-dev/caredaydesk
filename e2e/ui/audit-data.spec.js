// Audit & data (A05) in the browser: the trail with an area filter and the export, the security and retention
// settings saved, and a patient's request to close their account handled.
import fs from 'node:fs';
import { test, expect } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable, removePatients } from '../support/portal.js';

const C = { name: 'QA Audit UI Dental', slug: 'qa-ui-audit', ownerEmail: 'qa-ui-audit-owner@example.test' };
const PORTAL_MOBILE = '+919845062001';
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let owner;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async ({ page }) => {
  await removeClinics([C.slug]);
  await removePatients([PORTAL_MOBILE]);
  await signInPage(page, adminSecret);
  owner = await clinicWithOwner(page.request, C);
  await makeBookable(owner);
  await page.context().clearCookies();
  expect((await page.request.post(at('/auth/login'), { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(at('/auth/mfa'), { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
  await removePatients([PORTAL_MOBILE]);
});

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

test('trail, export, settings and a data request', async ({ page }) => {
  const r = await page.request.post(at('/patients'), { headers: HEADERS, data: { firstName: 'Meena', lastName: 'Iyer', dateOfBirth: '1979-03-03', gender: 'Female', mobile: '98450 62002', email: 'p9845062002@example.test' } });
  expect(r.status()).toBe(201);
  const acc = await one(`INSERT INTO patient_accounts (mobile, close_requested_at) VALUES ($1, now() - interval '3 days') RETURNING id`, [PORTAL_MOBILE]);
  const pp = await one(`INSERT INTO patients (account_id, name) VALUES ($1, 'Kiran Das') RETURNING id`, [acc.id]);
  await q('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2)', [owner.clinicId, pp.id]);

  await page.goto(`/clinic/${C.slug}`);
  await page.getByRole('link', { name: 'Audit & data' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Audit & data');
  const trail = page.getByRole('region', { name: 'Audit trail' });

  await test.step('the trail, filtered to patients, and exported', async () => {
    await expect(trail.locator('tbody')).toContainText('Signed in');
    await expect(trail.locator('tbody')).toContainText('Patient registered');
    await trail.getByLabel('Area').selectOption({ label: 'Patients' });
    await expect(trail.locator('tbody tr')).toHaveCount(1);
    await expect(trail.locator('tbody tr')).toContainText('Meena Iyer');
    const [download] = await Promise.all([page.waitForEvent('download'), trail.getByRole('button', { name: 'Export audit log' }).click()]);
    expect(download.suggestedFilename()).toMatch(/^audit-log-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);
    const csv = fs.readFileSync(await download.path(), 'utf8').split('\r\n');
    expect(csv[0]).toBe('"When","Who","Area","Action","Record","Change","IP"');
    expect(csv).toHaveLength(2);
    expect(csv[1]).toContain('"Patient registered","Meena Iyer"');
    await trail.getByLabel('Area').selectOption({ label: 'All areas' });
    await expect(trail.locator('tbody')).toContainText('Audit log exported');
  });

  await test.step('security and retention saved', async () => {
    await expect(page.getByText('2-step sign-in required:')).toBeVisible();
    await page.getByLabel('Sign out after inactivity').selectOption('60');
    await page.getByLabel('Keep clinical records for').selectOption('10');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByRole('status')).toHaveText('Settings saved.');
    await expect(page.getByLabel('Sign out after inactivity')).toHaveValue('60');
    await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled();
  });

  await test.step('a request to close an account, handled', async () => {
    const requests = page.getByRole('region', { name: /Patient data requests/ });
    await expect(requests.getByRole('heading')).toHaveText('Patient data requests (1)');
    await expect(requests).toContainText('Kiran Das · close account');
    await shot(page, 'a05-audit.png');
    await requests.getByRole('button', { name: 'Handle' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Mark handled' }).click();
    await expect(dialog.getByText(/^Say what was done/)).toBeVisible();
    await dialog.getByLabel('What was done').fill('Portal closed; records kept for the retention period.');
    await dialog.getByRole('button', { name: 'Mark handled' }).click();
    await expect(page.getByRole('status')).toHaveText('Request marked handled.');
    await expect(requests.getByRole('heading')).toHaveText('Patient data requests');
    await expect(requests).toContainText('handled');
    await expect(requests.getByRole('button', { name: 'Handle' })).toHaveCount(0);
  });
});
