// The app's own calendar on date fields (components/DatePicker.jsx): a date of birth by year, month and day, typing
// with it open, the keyboard, a dialog behind it, the calendar page's date button, and a phone.
import { test, expect } from '../support/fixtures.js';
import { resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';

const C = { name: 'QA Date Picker', slug: 'qa-ui-dates', ownerEmail: 'qa-ui-dates-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
test.describe.configure({ timeout: 120_000 });
test.use({ actionTimeout: 10_000 });

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
});
test.beforeEach(async ({ page }) => {
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await signInPage(page, secret);
  const owner = await clinicWithOwner(page.request, C);
  await makeBookable(owner);
  await page.context().clearCookies();
  expect((await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), animations: 'disabled' });

test('the calendar opens on date fields and sets them', async ({ page, browser }) => {
  const cal = page.getByRole('dialog', { name: 'Choose a date' });

  await test.step('a date of birth: the year, the month, the day', async () => {
    await page.goto(`/clinic/${C.slug}/patients/new`);
    const dob = page.getByLabel(/^Date of birth/);
    await expect(dob).toBeVisible({ timeout: 45_000 }); // the first page of a run is slow to build
    await dob.click();
    await expect(cal).toBeVisible();
    await shot(page, 'years.png');
    await cal.getByRole('button', { name: '1990', exact: true }).click();
    await cal.getByRole('button', { name: 'May', exact: true }).click();
    await shot(page, 'days.png');
    await cal.getByRole('button', { name: 'Monday 14 May 1990' }).click();
    await expect(cal).toHaveCount(0);
    await expect(dob).toHaveValue('1990-05-14');
    await expect(page.getByText(/^3\d years/)).toBeVisible(); // the form saw the change
    // Typing goes on working with the calendar open, and shows in it.
    await dob.click();
    await expect(cal.getByRole('gridcell', { selected: true })).toHaveText('14');
    await dob.fill('1984-02-29');
    await expect(cal.getByRole('grid')).toHaveAccessibleName('February 1984');
    // No birthday after today.
    await dob.fill(new Date().toLocaleDateString('en-CA'));
    await expect(cal.getByRole('button', { name: 'Next month' })).toBeDisabled();
    await page.getByRole('heading', { level: 1 }).click();
    await expect(cal).toHaveCount(0);
  });

  await test.step('the keyboard', async () => {
    const dob = page.getByLabel(/^Date of birth/);
    await dob.fill('1990-05-14');
    await dob.press('Alt+ArrowDown');
    await expect(cal.getByRole('button', { name: 'Monday 14 May 1990' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('PageDown');
    await expect(cal.getByRole('button', { name: 'Friday 22 June 1990' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dob).toHaveValue('1990-06-22');
    await expect(dob).toBeFocused();
  });

  await test.step('the calendar page’s date button', async () => {
    await page.goto(`/clinic/${C.slug}/calendar?date=2027-01-04`);
    const button = page.getByRole('button', { name: /^Choose a date/ });
    await button.click();
    await expect(cal).toBeVisible();
    await shot(page, 'calendar-page.png');
    await button.click();
    await expect(cal).toHaveCount(0);
    await button.click();
    await cal.getByRole('button', { name: 'Next month' }).click();
    await cal.getByRole('button', { name: 'Tuesday 9 February 2027' }).click();
    await expect(page).toHaveURL(/date=2027-02-09/);
  });

  await test.step('in a dialog, Escape closes the calendar and not the dialog', async () => {
    await page.goto(`/clinic/${C.slug}/setup/hours`);
    await page.getByRole('button', { name: /holiday|closure/i }).first().click();
    const box = page.getByRole('dialog').first();
    await box.getByLabel(/^Date/).click();
    await expect(cal).toBeVisible();
    await shot(page, 'dialog.png');
    await page.keyboard.press('Escape');
    await expect(cal).toHaveCount(0);
    await expect(box).toBeVisible();
    await box.getByLabel(/^Date/).click();
    await cal.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(box.getByLabel(/^Date/)).not.toHaveValue('');
    await expect(box).toBeVisible();
  });

  await test.step('on a phone, by touch', async () => {
    const sent = await page.request.post(`/api/clinic/${C.slug}/self-registrations`, { headers: HEADERS, data: { to: 'dates@example.test' } });
    const token = (await sent.json()).link.split('/register/')[1];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const phone = await context.newPage();
    await phone.goto(new URL(`/register/${token}`, page.url()).href);
    const dob = phone.getByLabel('Date of birth');
    const box = phone.getByRole('dialog', { name: 'Choose a date' });
    await dob.tap();
    await expect(box).toBeVisible();
    await expect(dob).not.toBeFocused(); // a focused date field brings up the phone's own picker
    await shot(phone, 'phone.png');
    await box.getByRole('button', { name: '1985', exact: true }).tap();
    await box.getByRole('button', { name: 'February', exact: true }).tap();
    await shot(phone, 'phone-days.png');
    await box.getByRole('button', { name: 'Sunday 3 February 1985' }).tap();
    await expect(dob).toHaveValue('1985-02-03');
    await expect(box).toHaveCount(0);
    await context.close();
  });
});
