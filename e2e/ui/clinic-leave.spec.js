// Leave in the browser: a nurse applies for sick leave from the Leave page; the owner sees it waiting with what to check,
// approves it and changes who approves nurses; the nurse sees it approved.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';

const C = { name: 'QA Leave Care', slug: 'qa-ui-leave', ownerEmail: 'qa-ui-leave-owner@example.test' };
const NURSE = { name: 'Kavya Nair', email: 'qa-ui-leave-kavya@example.test', password: 'Ward-Round-2026!' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
let owner;
let nurse;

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
  await makeBookable(owner);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 4 WHERE clinic_id = $1', [owner.clinicId]);
  await page.context().clearCookies();
  await signIn(page, C.ownerEmail, OWNER_PASSWORD, owner.ownerId, owner.secret);
  const invited = await page.request.post(`/api/clinic/${C.slug}/staff`, { headers: HEADERS, data: { name: NURSE.name, email: NURSE.email, role: 'nurse', mobile: '+91 98450 12345', mobileCountry: 'IN' } });
  expect(invited.status()).toBe(201);
  const id = (await invited.json()).staff.id;
  nurse = { id, ...(await acceptInvite(page.request, id, NURSE.password)) };
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

async function signIn(page, email, password, userId, secret) {
  const login = await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email, password } });
  expect(login.ok()).toBe(true);
  const mfa = await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(secret, userId) } });
  expect(mfa.ok()).toBe(true);
}

test('a nurse applies for leave; the owner checks and approves it, and changes who approves nurses', async ({ page }) => {
  const today = (await (await page.request.get(`/api/clinic/${C.slug}/leave`, { headers: HEADERS })).json()).today;
  const from = new Date(Date.parse(`${today}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
  const to = new Date(Date.parse(`${today}T00:00:00Z`) + 4 * 86_400_000).toISOString().slice(0, 10);

  await test.step('the nurse applies from the Leave page', async () => {
    await page.context().clearCookies();
    await signIn(page, NURSE.email, NURSE.password, nurse.id, nurse.secret);
    await page.goto(`/clinic/${C.slug}/today`);
    await page.getByRole('link', { name: 'Leave', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Leave');
    await expect(page.locator('.leave-balance')).toHaveText([/Annual leave\s*12 of 12 days left/, /Sick leave\s*6 of 6 days left/, /Unpaid leave\s*0 taken · no limit/]);
    await page.getByRole('button', { name: 'Apply for leave' }).click();
    const dialog = page.getByRole('dialog', { name: 'Apply for leave' });
    await dialog.getByLabel('Type').selectOption({ label: 'Sick leave · 6 days left' });
    await dialog.getByLabel(/^From/).fill(from);
    await dialog.getByLabel(/^To/).fill(to);
    await dialog.getByLabel(/^Note/).fill('Fever');
    await dialog.getByRole('button', { name: 'Send request' }).click();
    await expect(page.getByRole('status')).toHaveText('Leave requested. It’s waiting for a manager.');
    const row = page.locator('table tbody tr').first();
    await expect(row).toContainText('Sick leave');
    await expect(row).toContainText('Waiting · A manager');
    // Leave counts in the year it starts: near New Year that's next year's allowance, listed last.
    await expect(page.locator('.leave-balances').last().locator('.leave-balance').nth(1)).toHaveText(/4 of 6 days left · 2 waiting/);
    await shot(page, 'leave-applied.png');
  });

  await test.step('the owner sees it waiting, with what to check, and approves it', async () => {
    await page.context().clearCookies();
    await signIn(page, C.ownerEmail, OWNER_PASSWORD, owner.ownerId, owner.secret);
    await page.goto(`/clinic/${C.slug}/leave`);
    await expect(page.locator('.page-head .sub')).toContainText('1 request waiting for you');
    const req = page.locator('.leave-req');
    await expect(req).toContainText('Kavya Nair · Sick leave');
    await expect(req).toContainText('2 working days');
    await expect(req).toContainText('“Fever”');
    await expect(req).toContainText('Nobody else is off on these days');
    await expect(req).toContainText(/Sick leave( \d{4})?: 0 taken, 2 waiting \(this one included\), 4 days left of 6/);
    await shot(page, 'leave-to-approve.png');
    await req.getByRole('button', { name: 'Approve Kavya Nair\'s leave' }).click();
    const dialog = page.getByRole('dialog', { name: 'Approve leave' });
    await dialog.getByLabel(/^Note/).fill('Get well soon');
    await dialog.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('status')).toHaveText('Approved Kavya Nair\'s leave.');
    await expect(page.locator('.leave-req')).toHaveCount(0);
    await expect(page.locator('.leave-off li')).toContainText(['Kavya Nair']);
  });

  await test.step('the owner sets nurses to ask the practitioner they assist first', async () => {
    await page.getByRole('button', { name: 'Leave settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Leave settings' });
    await expect(dialog.getByLabel('Type 1 name')).toHaveValue('Annual leave');
    await dialog.getByLabel('Who approves Nurse / assistant').selectOption({ label: 'The practitioner they assist, then a manager' });
    await shot(page, 'leave-settings.png');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toHaveText('Leave settings saved.');
  });

  await test.step('the nurse sees it approved, with the note', async () => {
    await page.context().clearCookies();
    await signIn(page, NURSE.email, NURSE.password, nurse.id, nurse.secret);
    await page.goto(`/clinic/${C.slug}/leave`);
    const row = page.locator('table tbody tr').first();
    await expect(row).toContainText('Approved');
    await expect(row).toContainText('Dr QA Owner: Get well soon');
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'leave-phone.png');
  });
});
