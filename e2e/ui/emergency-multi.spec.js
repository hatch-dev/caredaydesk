// In the browser: the owner turns on emergency booking and "Something else"; a patient books an emergency, then
// starts a booking with two services in one visit, and one under "Others" with the service they want.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable, publish, removePatients, verifyEmailOnPage } from '../support/portal.js';

const C = { name: 'QA Emergency Smile', slug: 'qa-ui-emergency', ownerEmail: 'qa-ui-emergency-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const MOBILE = '98450 70003';
let c;
let svc;

freshApiServerPerFile();
const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await removePatients(['+91 98450 70003']);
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
  await removePatients(['+91 98450 70003']);
});

test('emergency booking, several services in one visit, and "Others"', async ({ page, browser }) => {
  test.setTimeout(120_000); // three bookings in one test
  await test.step('the owner turns them on', async () => {
    expect((await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
    expect((await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(c.secret, c.ownerId) } })).ok()).toBe(true);
    await page.goto(`/clinic/${C.slug}/setup/booking`);
    await expect(page.getByRole('heading', { name: 'Emergency booking' })).toBeVisible();
    await page.getByLabel('Take emergency bookings online').check();
    // A starting time: Monday to Saturday, 13:00 to 14:00. Sunday too, so every test day has one.
    await expect(page.getByLabel('Emergency time 1: from')).toHaveValue('13:00');
    await page.getByRole('group', { name: 'Emergency time 1: days' }).getByLabel('Sun').check();
    await page.locator('#emergency-price').fill('800');
    await page.getByLabel(/Offer “Others”/).check();
    await shot(page, 'setup-emergency.png');
    await page.getByRole('button', { name: 'Save emergency and Others' }).click();
    await expect(page.getByText('Saved: Emergency booking, Others.')).toBeVisible();
  });

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await test.step('a patient books an emergency', async () => {
    await phone.goto(`/book/${C.slug}`);
    await expect(phone.getByRole('heading', { name: 'Choose your appointment type' })).toBeVisible();
    await expect(phone.getByRole('button', { name: /Emergency booking/ })).toContainText('Every day 13:00–14:00');
    await shot(phone, 'p02-kind.png');
    // The heading keeps to one line on every phone.
    const oneLine = async (name) => {
      for (const width of [320, 360, 390, 430]) {
        await phone.setViewportSize({ width, height: 844 });
        const lines = await phone.getByRole('heading', { name, level: 2 }).evaluate((h) => { const r = document.createRange(); r.selectNodeContents(h); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; });
        expect(lines, `"${name}" at ${width}px`).toBe(1);
      }
      await phone.setViewportSize({ width: 390, height: 844 });
    };
    await oneLine('Choose your appointment type');
    await phone.getByRole('button', { name: /Emergency booking/ }).click();
    await expect(phone.locator('.pt-emer-facts')).toContainText('Fee₹800');
    // Continue without an answer names what is missing, and brings it into view.
    await phone.getByRole('button', { name: 'Continue' }).click();
    await expect(phone.getByText('Choose what the problem is')).toBeInViewport();
    await expect(phone.getByText('Choose how bad the pain is')).toBeVisible();
    // Everything fits its box, and every pain number can be tapped.
    for (const width of [320, 360, 390, 700, 1280]) {
      await phone.setViewportSize({ width, height: 844 });
      const form = await phone.evaluate(() => ({
        page: document.documentElement.scrollWidth <= window.innerWidth,
        fits: [...document.querySelectorAll('.pt-emer, .pt-problems .chip, .pt-emer-facts > div, .pt-check')].every((e) => e.scrollWidth <= e.clientWidth + 1),
        pain: Math.min(...[...document.querySelectorAll('.pt-pain button')].map((e) => e.getBoundingClientRect().width)),
      }));
      expect(form.page && form.fits, `the form at ${width}px`).toBe(true);
      expect(form.pain, `pain numbers at ${width}px`).toBeGreaterThanOrEqual(24);
    }
    await phone.setViewportSize({ width: 390, height: 844 });
    // What is wrong; a danger sign shows the number to call first.
    await expect(phone.getByRole('link', { name: 'Call 112 now' })).toBeVisible();
    await phone.getByText('Bleeding', { exact: true }).click();
    await phone.getByLabel(/^Describe it/).fill('Broken tooth');
    await phone.getByRole('radio', { name: '7, Severe' }).click();
    await phone.getByLabel('Heavy bleeding that doesn’t stop').check();
    await phone.getByRole('button', { name: 'Continue' }).click();
    await expect(phone.getByRole('heading', { name: 'Call 112 now' })).toBeVisible();
    await shot(phone, 'p02-danger.png');
    await phone.getByRole('button', { name: /It isn’t life-threatening/ }).click();
    await expect(phone.getByRole('heading', { name: 'Ask the clinic to call you' })).toBeVisible();
    await shot(phone, 'p02-urgent-options.png');
    await phone.getByRole('link', { name: 'Emergency times on other days' }).click();
    await expect(phone.getByRole('heading', { name: 'Available times' })).toBeVisible();
    await phone.getByRole('radiogroup', { name: 'Day' }).getByRole('radio').nth(2).click();
    await expect(phone.locator('.pt-time:not([disabled])')).toHaveText(['13:00', '13:30']);
    await phone.locator('.pt-time:not([disabled])').first().click();
    await phone.getByRole('button', { name: /^Hold .* and continue$/ }).click();
    // A first booking: no sign-in step.
    await phone.getByLabel('Full name').fill('Meena Rao');
    await phone.getByLabel(/^Mobile number/).fill(MOBILE);
    await verifyEmailOnPage(phone, 'qa-emergency-meena@example.test');
    await phone.getByLabel(/^Date of birth/).fill('1988-02-11');
    await phone.getByLabel(/^Gender/).selectOption('Female');
    await phone.getByLabel(/I agree to the clinic's terms/).check();
    // What they answered comes along.
    await expect(phone.getByLabel('What’s the emergency?')).toHaveValue('Danger signs: Heavy bleeding that doesn’t stop · Bleeding · pain 7/10 · Broken tooth');
    await phone.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(phone.getByRole('heading', { name: "You're booked" }).first()).toBeVisible();
    await expect(phone.locator('.pt-ticket-main')).toContainText('13:00');
  });

  await test.step('two services in one visit', async () => {
    const [a, b] = [svc.plain, svc.withDeposit];
    await phone.goto(`/book/${C.slug}`);
    await phone.getByRole('button', { name: /Regular booking/ }).click();
    await phone.getByLabel(`Add ${a.name}`).check();
    await phone.getByLabel(`Add ${b.name}`).check();
    const go = phone.getByRole('button', { name: `Continue with 2 services · ${a.duration_min + b.duration_min} min` });
    await expect(go).toBeVisible();
    await shot(phone, 'p02-two-services.png');
    await go.click();
    await expect(phone.getByText('Step 2 of 6 · Practitioner')).toBeVisible();
    await expect(phone.getByRole('heading', { level: 1 }).locator('..')).toContainText(`${a.name} + ${b.name}`);
  });

  await test.step('Others, last in the list: the patient writes the service they want', async () => {
    await phone.goto(`/book/${C.slug}?type=regular`);
    await expect(phone.locator('.pt-list').last()).toContainText('Others');
    await phone.getByRole('button', { name: /^Others/ }).click();
    const field = phone.getByLabel('Which service do you need?');
    await expect(phone.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    await field.fill('Braces consultation');
    await shot(phone, 'p02-others.png');
    await phone.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(phone.getByRole('heading', { name: 'Available times' })).toBeVisible();
    await phone.getByRole('radiogroup', { name: 'Day' }).getByRole('radio').nth(3).click();
    await phone.locator('.pt-time:not([disabled])').first().click();
    await phone.getByRole('button', { name: /^Hold .* and continue$/ }).click();
    // Signed in already: the details step shows what they wrote.
    await expect(phone.getByLabel('Which service do you need?')).toHaveValue('Braces consultation');
    await phone.getByLabel(/I agree to the clinic's terms/).check();
    await phone.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(phone.getByRole('heading', { name: "You're booked" }).first()).toBeVisible();
  });
  await phone.close();
});
