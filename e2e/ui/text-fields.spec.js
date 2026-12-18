// Text fields never start with a space: typed, pasted or left behind by deleting the first word.
// Password fields are the exception and keep exactly what was typed.
import { test, expect } from '../support/fixtures.js';
import { ADMIN } from '../support/env.js';
import { resetAuthState } from '../support/db.js';
import { enrollAdmin } from '../support/flows.js';
import { freshCode } from '../support/totp.js';

let secret;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret } = await enrollAdmin());
});

test.beforeEach(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
});

test('sign-in: the email field drops leading spaces, the password field keeps them', async ({ page }) => {
  await page.goto('/sign-in');
  const email = page.locator('#email');
  await email.pressSequentially('   ');
  await expect(email, 'spaces alone are not entered').toHaveValue('');
  await email.pressSequentially('  qa@example.test');
  await expect(email).toHaveValue('qa@example.test');

  const password = page.locator('#password');
  await password.pressSequentially(' secret pass');
  await expect(password, 'passwords are kept exactly as typed').toHaveValue(' secret pass');
});

test('create clinic: text fields drop leading spaces but keep spaces between words', async ({ page }) => {
  // Sign in through the page's own request context, so the browser gets the session cookie.
  const headers = { 'X-Requested-With': 'caredaydesk' };
  expect((await page.request.post('/api/auth/login', { headers, data: { email: ADMIN.email, password: ADMIN.password } })).ok()).toBe(true);
  expect((await page.request.post('/api/auth/mfa/verify', { headers, data: { code: await freshCode(secret) } })).ok()).toBe(true);

  await page.goto('/clinics/new');
  const name = page.locator('#displayName');
  await expect(name).toBeVisible();

  await test.step('typing a space first does nothing', async () => {
    await name.pressSequentially(' ');
    await expect(name).toHaveValue('');
  });

  await test.step('leading spaces are dropped, inner spaces kept', async () => {
    await name.pressSequentially('   Smile Dental Care');
    await expect(name).toHaveValue('Smile Dental Care');
  });

  await test.step('pasted text with leading spaces is cleaned', async () => {
    await name.fill('    Pasted Clinic Name');
    await expect(name).toHaveValue('Pasted Clinic Name');
  });

  await test.step('deleting the first word does not leave a leading space', async () => {
    await name.fill('Smile Dental');
    await name.press('Home');
    for (let i = 0; i < 'Smile'.length; i++) await name.press('Delete');
    await expect(name).toHaveValue('Dental');
  });

  await test.step('other text fields on the step behave the same', async () => {
    for (const id of ['legalName', 'addressLine', 'addressLine2', 'postalCode', 'email']) {
      const field = page.locator(`#${id}`);
      await field.pressSequentially('  x');
      await expect(field, id).toHaveValue('x');
    }
  });
});
