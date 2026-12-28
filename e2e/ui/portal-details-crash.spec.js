// The booking details step opens whatever happened to "who is signed in?" before it: after signing out without
// reloading the page, and when that request fails for a moment (a restart, a dropped connection).
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { PATIENT_PASSWORD, makeBookable, patientLogin, publish, removePatients } from '../support/portal.js';

const C = { name: 'QA Details Smile', slug: 'qa-e2e-details', ownerEmail: 'qa-details-owner@example.test' };
const MOBILE = '98450 10071';
let c;
let svc;

freshApiServerPerFile();

// eslint-disable-next-line no-unused-vars
test.beforeAll(async ({ apiServer }) => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await removePatients([`+91 ${MOBILE}`]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
  await publish(c);
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
  await removePatients([`+91 ${MOBILE}`]);
});

/** From the clinic's booking page to the details step, without reloading. */
async function toDetails(page) {
  await page.getByRole('button', { name: new RegExp(`^${svc.plain.name}`) }).click();
  await page.getByRole('button', { name: /^Continue with 1 service/ }).click();
  await page.getByRole('button', { name: /^Any available/ }).click();
  await page.getByRole('radiogroup', { name: 'Day' }).getByRole('radio').nth(2).click();
  await page.locator('.pt-time:not([disabled])').first().click();
  await page.getByRole('button', { name: /^Hold .* and continue$/ }).click();
  await expect(page).toHaveURL(/\/book\/hold\//);
}
async function signInOn(page) {
  await page.getByLabel('Email').fill(await patientLogin(MOBILE));
  await page.getByLabel('Password', { exact: true }).fill(PATIENT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('Sign in');
}

test('sign out, then book again in the same tab', async ({ page }) => {
  await page.goto(`/book/${C.slug}`); // "Book" goes back to this clinic
  await expect(page.getByRole('button', { name: new RegExp(`^${svc.plain.name}`) })).toBeVisible();
  await page.goto('/my/sign-in?next=/my/profile');
  await signInOn(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('Step 1 of 6 · Service')).toBeVisible();
  await toDetails(page);
  await expect(page.getByText('Booked with us before?')).toBeVisible();
  await expect(page.getByLabel(/^Gender/).getByRole('option')).toHaveText(['Choose', 'Female', 'Male']);
});

test('the account check fails for a moment, then answers: the patient is still signed in', async ({ page }) => {
  await page.goto('/my/sign-in');
  await signInOn(page);
  let down = true;
  await page.route('**/api/portal/me', (route) => (down ? route.fulfill({ status: 502, body: 'Bad gateway' }) : route.continue()));
  await page.goto(`/book/${C.slug}`);
  await expect(page.getByText('Step 1 of 6 · Service')).toBeVisible();
  down = false;
  await toDetails(page);
  await expect(page.getByText('Who is this appointment for?')).toBeVisible();
});

test('the account check keeps failing: the form opens for a new patient', async ({ page }) => {
  await page.route('**/api/portal/me', (route) => route.fulfill({ status: 502, body: 'Bad gateway' }));
  await page.goto(`/book/${C.slug}`);
  await toDetails(page);
  await expect(page.getByText('Booked with us before?')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel(/^Gender/).getByRole('option')).toHaveText(['Choose', 'Female', 'Male']);
});
