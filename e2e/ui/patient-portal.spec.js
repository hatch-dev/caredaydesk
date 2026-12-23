// Patient portal in a phone-sized browser: booking without a deposit (find the clinic, service, any practitioner,
// a time, sign in with the code, details, booked, cancel), then with a deposit through the test checkout (declined,
// then paid), and the profile & family page.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { PATIENT_PASSWORD, makeBookable, patientLogin, publish, removePatients } from '../support/portal.js';

const C = { name: 'QA Portal Smile', slug: 'qa-e2e-portal-ui', ownerEmail: 'qa-portal-ui-owner@example.test' };
const MOBILE = '98450 10003';
let c;
let svc;

freshApiServerPerFile();
test.use({ viewport: { width: 390, height: 844 } });
const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

// eslint-disable-next-line no-unused-vars
test.beforeAll(async ({ apiServer }) => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await removePatients(['+91 98450 10003']);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
  await publish(c);
  // One ready consent form (A02.9); the other starter forms stay drafts.
  await q(`UPDATE clinic_forms SET status = 'ready', kind = 'consent', specialty = NULL, body = 'We keep your details safe.', starter_applied = true
           WHERE clinic_id = $1 AND key = 'privacy_notice'`, [c.clinicId]);
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
  await removePatients(['+91 98450 10003']);
});

/** Step 4: the third day in the strip (clear of today and the 24-hour window), its first free time, then hold it. */
async function holdATime(page) {
  await expect(page.getByRole('heading', { name: 'Available times' })).toBeVisible();
  await page.getByRole('radiogroup', { name: 'Day' }).getByRole('radio').nth(2).click();
  const first = page.locator('.pt-time:not([disabled])').first();
  await first.click();
  const time = (await first.textContent()).trim();
  await expect(page.getByRole('button', { name: new RegExp(`^Hold .*${time} and continue$`) })).toBeEnabled();
  return time;
}

/** On the details step: "Booked with us before? Sign in", with email and password. */
async function signInWithPassword(page) {
  const email = await patientLogin(MOBILE);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PATIENT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('Near me lists clinics nearest first, with the distance', async ({ page, context }) => {
  await q('UPDATE clinics SET latitude = 12.9716, longitude = 77.5946 WHERE id = $1', [c.clinicId]);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 12.98, longitude: 77.6 });
  await page.goto('/book');
  await page.getByRole('button', { name: 'Near me' }).click();
  await expect(page.getByText('Clinics near you, nearest first')).toBeVisible();
  await expect(page.getByRole('button', { name: /QA Portal Smile/ })).toContainText('1.1 km away');
  await shot(page, 'p01-near-me.png');
  await page.getByRole('button', { name: 'Near me is on. Turn off' }).click();
  await expect(page.getByText('Find your clinic')).toBeVisible();
  await expect(page.getByRole('button', { name: /QA Portal Smile/ })).not.toContainText('km away');
});

test('book without a deposit, see it in My bookings and cancel it', async ({ page }) => {
  await page.goto(`/clinic/${C.slug}/book`);
  await expect(page).toHaveURL(new RegExp(`/book/${C.slug}$`));

  await page.goto('/book');
  await page.getByLabel('Search by area, clinic or doctor').fill('QA Portal Smile');
  const card = page.getByRole('button', { name: /QA Portal Smile/ });
  await expect(card).toContainText('Next:');
  await shot(page, 'p01-clinic.png');
  await card.click();

  await expect(page.getByText('Step 2 of 7 · Service')).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(svc.withDeposit.name.replace(/[()]/g, '.')) })).toContainText('₹300 deposit');
  await shot(page, 'p02-service.png');
  await page.getByRole('button', { name: new RegExp(`^${svc.plain.name}`) }).click();

  await expect(page.getByText('Step 3 of 7 · Practitioner')).toBeVisible();
  await expect(page.getByRole('button', { name: /Dr\. QA Owner/ })).toContainText('Next:');
  await shot(page, 'p03-practitioner.png');
  await page.getByRole('button', { name: /^Any available/ }).click();

  await expect(page.getByText('Step 4 of 7 · Time')).toBeVisible();
  const time = await holdATime(page);
  await shot(page, 'p04-time.png');
  await page.getByRole('button', { name: /^Hold .* and continue$/ }).click();

  await expect(page.getByText('Step 5 of 7 · Details')).toBeVisible();
  await expect(page.getByRole('timer')).toContainText(/Time held for \d+:\d{2}/);
  // A first booking: no sign-in, the email makes the account.
  await expect(page.getByText('Booked with us before?')).toBeVisible();
  await expect(page.getByText('Who is this appointment for?')).toHaveCount(0);
  await page.getByLabel('Full name').fill('Priya Sharma');
  await page.getByLabel(/^Mobile number/).fill(MOBILE);
  await page.getByLabel(/^Email/).fill('qa-portal-ui-priya@example.test');
  await page.getByLabel(/^Allergies/).fill('Penicillin');
  await page.getByRole('button', { name: 'Confirm booking' }).click();
  // Date of birth and gender are required, as is agreeing to the terms: all reported at once.
  await expect(page.getByText('Enter the date of birth')).toBeVisible();
  await expect(page.getByText('Choose the gender')).toBeVisible();
  await expect(page.getByText('Agree to the clinic’s terms to book')).toBeVisible();
  // Typed but not entered: it became a chip when the box lost focus.
  await expect(page.locator('.multipick-chip')).toHaveText(['Penicillin×']);
  await page.getByLabel(/^Date of birth/).fill('1990-05-14');
  await page.getByLabel(/^Gender/).selectOption('Female');
  await page.getByLabel(/I agree to the clinic's terms/).check();
  await shot(page, 'p05-details.png');
  await page.getByRole('button', { name: 'Confirm booking' }).click();

  await expect(page.getByRole('heading', { name: "You're booked" }).first()).toBeVisible();
  await expect(page.locator('.pt-ticket-main')).toContainText(time);
  await expect(page.locator('.pt-facts')).toContainText('Dr. QA Owner');
  await expect(page.getByRole('status').filter({ hasText: 'Your patient account is ready' })).toContainText('qa-portal-ui-priya@example.test');
  await shot(page, 'p07-booked.png');
  await page.getByRole('link', { name: 'View my bookings' }).click();
  // The account was made with a temporary password: she chooses her own first.
  await expect(page.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
  await page.getByLabel('New password').fill('short');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByText('Use at least 8 characters')).toBeVisible();
  await page.getByLabel('New password').fill('Priya#Own2026');
  await page.getByLabel('Type it again').fill('Priya#Own2026');
  await shot(page, 'p09-new-password.png');
  await page.getByRole('button', { name: 'Save password' }).click();

  const booking = page.locator('.pt-booking').first();
  await expect(booking).toContainText(svc.plain.name);
  await expect(booking).toContainText('for you');
  await expect(booking.locator('.pt-forms')).toHaveText('Forms to fill: Privacy notice');
  await booking.getByRole('link', { name: 'Privacy notice' }).click();
  await expect(page.getByRole('heading', { name: 'Privacy notice' })).toBeVisible();
  await expect(page.locator('.pt-consent')).toHaveText('We keep your details safe.');
  await page.getByRole('button', { name: 'Sign' }).click();
  await expect(page.getByText('Tick to agree')).toBeVisible();
  await page.getByLabel('I have read this and I agree.').check();
  await page.getByLabel('Type your full name to sign').fill('Priya Sharma');
  await shot(page, 'form-consent.png');
  await page.getByRole('button', { name: 'Sign' }).click();
  await expect(page.getByText('Privacy notice: done. Thank you.')).toBeVisible();
  await expect(booking.locator('.pt-forms')).toHaveCount(0);
  await shot(page, 'p08-bookings.png');
  // Home: the next visit, and no form left in the to-do list.
  await page.getByRole('navigation', { name: 'My account' }).getByRole('link', { name: 'Home' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home');
  await expect(page.getByRole('region', { name: 'Your next visit' })).toContainText(svc.plain.name);
  await expect(page.getByRole('region', { name: 'Your next visit' }).getByRole('link', { name: 'View booking' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'To do' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'To do' }).getByRole('link', { name: 'Fill in' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Your visits, last 12 months' })).toBeVisible();
  await page.getByRole('navigation', { name: 'My account' }).getByRole('link', { name: 'Bookings' }).click();
  await booking.getByRole('button', { name: 'Cancel' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancel this booking?' });
  await expect(dialog).toContainText('There is no charge for cancelling.');
  await dialog.getByLabel('Reason').selectOption('Feeling better');
  await dialog.getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByText('Booking cancelled.')).toBeVisible();
  await page.getByRole('tab', { name: /^Past/ }).click();
  await expect(page.locator('.pt-booking').first()).toContainText('Cancelled');
});

test('book with a deposit: declined, then paid; then add a family member', async ({ page }) => {
  await page.goto(`/book/${C.slug}/${svc.withDeposit.id}`);
  await page.getByRole('button', { name: /^Dr\. QA Owner/ }).click();
  await holdATime(page);
  await page.getByRole('button', { name: /^Hold .* and continue$/ }).click();
  await signInWithPassword(page);
  await expect(page.getByLabel('Full name')).toHaveValue('Priya Sharma');
  await page.getByLabel(/I agree to the clinic's terms/).check();
  await page.getByRole('button', { name: 'Continue to deposit' }).click();

  await expect(page.getByText('Step 6 of 7 · Deposit')).toBeVisible();
  await expect(page.locator('.pt-facts')).toContainText('₹4,500');
  await expect(page.locator('.pt-facts')).toContainText('₹4,200');
  await shot(page, 'p06-deposit.png');
  await page.getByRole('button', { name: 'Pay ₹300 securely' }).click();

  await expect(page.getByRole('heading', { name: 'Test payment' })).toBeVisible();
  await page.getByRole('button', { name: 'Decline payment' }).click();
  await expect(page.getByRole('heading', { name: "Payment didn't go through" })).toBeVisible();
  await expect(page.getByRole('timer')).toBeVisible();
  await shot(page, 'p06a-failed.png');
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('button', { name: 'Pay successfully' }).click();

  await expect(page.getByRole('heading', { name: "You're booked" }).first()).toBeVisible();
  await expect(page.locator('.pt-facts')).toContainText('Deposit paid');
  await page.getByRole('link', { name: 'Receipt' }).click();
  await expect(page.getByRole('heading', { name: /^Receipt RCP-/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download PDF' })).toBeVisible();

  await page.goto('/my/profile');
  await expect(page.getByRole('heading', { name: 'Priya Sharma' })).toBeVisible();
  await page.getByRole('button', { name: /^(Add family member|Add someone you book for)/ }).click();
  await page.getByLabel('Full name').fill('Aarav Sharma');
  await page.getByLabel('Date of birth').fill('2016-03-02');
  await page.getByLabel(/^Gender/).selectOption('Male');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.pt-people')).toContainText('Aarav Sharma');
  await expect(page.locator('.pt-people')).toContainText('Child');
  // The consents given when booking are listed.
  await page.getByText('Consents I’ve given').click();
  await expect(page.locator('details')).toContainText('Privacy notice');
  await shot(page, 'p10-profile.png');
});
