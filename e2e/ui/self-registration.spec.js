// FD-23 in the browser: the desk sends a self-registration link, the patient fills it in on their phone.
import { test, expect } from '../support/fixtures.js';
import { one, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';

const C = { name: 'QA Self Register UI', slug: 'qa-ui-selfreg', ownerEmail: 'qa-ui-selfreg-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
let owner;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
});
test.beforeEach(async ({ page }) => {
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await signInPage(page, secret);
  owner = await clinicWithOwner(page.request, C);
  await page.context().clearCookies();
  expect((await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

test('the desk sends a link and the patient registers on their phone (FD-23)', async ({ page, browser }) => {
  let token;
  await test.step('the desk sends the link', async () => {
    await page.goto(`/clinic/${C.slug}/patients/new`);
    await expect(page.getByRole('heading', { name: 'Or send a link' })).toBeVisible();
    await page.getByLabel('Patient’s mobile or email').fill('ravi.self@example.test');
    const sent = page.waitForResponse((r) => r.url().endsWith('/self-registrations'));
    await page.getByRole('button', { name: 'Send link' }).click();
    token = (await (await sent).json()).link.split('/register/')[1];
    await expect(page.getByRole('status')).toHaveText('Link sent to ravi.self@example.test.');
  });

  await test.step('the patient fills it in', async () => {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await phone.goto(`/register/${token}`);
    await expect(phone.getByRole('heading', { level: 1 })).toHaveText('Your details');
    await expect(phone.getByLabel(/^Email/)).toHaveValue('ravi.self@example.test');
    await phone.getByRole('button', { name: 'Send my details' }).click();
    await expect(phone.getByText('Enter your first name')).toBeVisible();
    await phone.getByLabel('First name').fill('Ravi');
    await phone.getByLabel('Last name').fill('Self');
    await phone.getByLabel('Date of birth').fill('1985-02-03');
    await phone.getByLabel('Mobile number').fill('98450 62002');
    await phone.getByLabel(/^Allergies/).fill('Latex');
    await phone.getByLabel(/privacy notice/).check();
    await phone.screenshot({ path: test.info().outputPath('self-register.png'), fullPage: true, animations: 'disabled' });
    await phone.getByRole('button', { name: 'Send my details' }).click();
    await expect(phone.getByRole('heading', { level: 1 })).toHaveText('Thank you');
    await expect(phone.getByText(`${C.name} has your details.`)).toBeVisible();
    await phone.reload();
    await expect(phone.getByText(/already sent your details/)).toBeVisible();
    await phone.close();
  });

  await test.step('the desk finds the patient', async () => {
    expect(await one(`SELECT p.name FROM patients p JOIN clinic_patients cp ON cp.patient_id = p.id WHERE cp.clinic_id = $1`, [owner.clinicId])).toEqual({ name: 'Ravi Self' });
  });
});
