// A01 clinic staff sign-in and A02 setup checklist, in the browser: the owner signs in to their clinic's own
// workspace (/clinic/<slug>), then works through the checklist page by page.
import { test, expect } from '../support/fixtures.js';
import { resetAuthState } from '../support/db.js';
import { enrollAdmin, resetLinkIn, signInPage, watchOutbox } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { E2E } from '../support/env.js';

const C = { name: 'QA Smile Dental', slug: 'qa-ui-clinic-app', ownerEmail: 'qa-ui-app-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
let adminSecret;
let owner;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async ({ apiServer, page }) => {
  await apiServer.restart();
  await resetAuthState();
  await removeClinics([C.slug]);
  await signInPage(page, adminSecret);
  owner = await clinicWithOwner(page.request, C);
  await page.context().clearCookies();
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

/** Signs the owner in through the API, so the page's browser holds the clinic session. */
async function signInOwner(page) {
  const login = await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } });
  expect(login.ok()).toBe(true);
  const mfa = await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } });
  expect(mfa.ok()).toBe(true);
}

test('the owner signs in to their clinic and works through the setup checklist', async ({ page }) => {
  await test.step('sign-in: the clinic’s own page, then the code', async () => {
    await page.goto(`/clinic/${C.slug}`);
    await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/sign-in$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome back');
    await expect(page.locator('.clinic-auth-name b')).toHaveText(C.name);
    await expect(page.locator('.invite-kicker')).toHaveText('Staff sign-in');
    await expect(page.locator('.clinic-aside h2'), 'the side panel names the clinic').toHaveText(C.name);
    await expect(page.getByRole('link', { name: 'Book or manage an appointment' })).toHaveAttribute('href', `/clinic/${C.slug}/book`);
    await expect(page.locator('.invite-mark')).toHaveText('QS');
    await shot(page, 'clinic-sign-in.png');

    await page.getByLabel('Work email').fill(C.ownerEmail);
    await page.getByLabel('Password', { exact: true }).fill('Wrong-Password-1');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect. 4 tries left.');
    await page.getByLabel('Password', { exact: true }).fill(OWNER_PASSWORD);
    await page.getByRole('button', { name: 'Continue' }).click();

    await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/sign-in/verify$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Enter your code');
    await expect(page.locator('.clinic-auth-lead')).toContainText(C.ownerEmail);
    await page.getByLabel('Digit 1').fill(await freshClinicCode(owner.secret, owner.ownerId));
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
  });

  const setupLink = (name) => page.getByRole('link', { name });
  const item = (label) => page.locator('.setup-item', { has: page.getByRole('heading', { name: new RegExp(`^${label}`) }) });

  await test.step('dashboard: a greeting and the checklist, one item done', async () => {
    await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/dashboard$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Good (morning|afternoon|evening), QA$/);
    await expect(page.locator('.page-head .sub')).toHaveText(`${C.name} · Owner`);
    await expect(page.locator('.setup-progress')).toHaveAccessibleName('1 of 7 done');
    await expect(page.locator('.setup-item h3')).toHaveText([
      'Invite accepted, 2FA set (done)', 'Clinic profile and hours (to do)', 'Rooms & equipment (to do)', 'Service prices (to do)',
      'Practitioner schedules (to do)', 'Staff invited (to do)', 'Booking page published (to do)',
    ]);
    await expect(item('Staff invited')).toContainText('Invite managers, reception, practitioners and nurses.');
    await expect(page.locator('.setup-item .btn.primary'), 'one primary button: the next step').toHaveCount(1);
    await expect(item('Clinic profile and hours')).toHaveClass(/\bnext\b/);
    await expect(page.locator('.clinic-nav-section')).toHaveText(['Front desk', 'Clinical', 'Billing', 'Manage']);
    await expect(page.locator('.clinic-nav a').first()).toHaveText('Dashboard');
    await expect(page.locator('.clinic-nav a.active')).toHaveText('Dashboard');
    await expect(page.getByRole('button', { name: /^Alerts · \d+$/ })).toBeVisible();
    await expect(page.locator('.sidebar .clinic-brand-name')).toHaveText(C.name);
    await expect(page.locator('.sidebar-who')).toContainText('Dr QA Owner');
    await shot(page, 'clinic-home-start.png');
  });

  const backHome = () => page.getByRole('link', { name: 'Dashboard', exact: true }).click();

  await test.step('hours: suggested hours, checked before saving', async () => {
    await setupLink('Set up clinic profile and hours').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hours & holidays');
    await expect(page.locator('.page-head .sub')).toHaveText('When the clinic is open. Time zone: Asia/Kolkata (from country).');
    await expect(page.getByRole('navigation', { name: 'Clinic setup' }).locator('a.on')).toHaveText('Hours & holidays');
    await expect(page.getByText('These are suggested hours.')).toBeVisible();
    const monday = page.getByRole('group', { name: 'Monday' });
    await monday.getByLabel('Monday session 1 end').selectOption('08:00');
    await page.getByRole('button', { name: 'Save opening hours' }).click();
    await expect(monday).toContainText('Monday: 09:00–08:00 ends before it starts');
    await monday.getByLabel('Monday session 1 end').selectOption('13:00');
    await page.getByRole('group', { name: 'Saturday' }).getByLabel('Saturday', { exact: true }).uncheck();
    await page.getByRole('button', { name: 'Save opening hours' }).click();
    await expect(page.getByText('Saved: Monday, Tuesday, Wednesday and 4 more.')).toBeVisible();
    await shot(page, 'clinic-profile-hours.png');
    await backHome();
    await expect(item('Clinic profile and hours')).toContainText('Open 5 days a week.');
  });

  await test.step('rooms: suggestions for the specialty or your own; out of service until a date', async () => {
    await setupLink('Set up rooms & equipment').click();
    await expect(page.locator('.page-head .sub')).toHaveText('A booking is offered only when its room and equipment are free.');
    await expect(page.getByText('Nothing added yet.')).toBeVisible();
    const suggest = page.getByRole('group', { name: 'Suggested for your specialties:' });
    await expect(suggest.locator('.rooms-chip')).toContainText(['+ Consultation room 1', '+ Dental chair 1', '+ Dental X-ray (RVG)']);
    await suggest.getByRole('button', { name: 'Add Dental chair 1' }).click();
    await expect(page.locator('.rooms-message')).toHaveText('Dental chair 1 added.');
    await suggest.getByRole('button', { name: 'Add Dental X-ray (RVG)' }).click();
    await expect(page.locator('.rooms-message')).toHaveText('Dental X-ray (RVG) added.');
    await expect(suggest.locator('.rooms-chip'), 'added ones are not suggested again').not.toContainText(['+ Dental chair 1']);

    await page.locator('#add-name').fill('dental chair 1');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.locator('.rooms-add .field .error')).toHaveText(['There is already a room or equipment with this name']);
    await page.locator('#add-name').fill('Exercise gym');
    await page.locator('#add-type').selectOption('Shared area');
    await expect(page.locator('#add-capacity')).toHaveValue('4');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.locator('.rooms-message')).toHaveText('Exercise gym added.');
    await expect(page.locator('#add-name')).toHaveValue('');
    const rows = page.locator('.rooms-table tbody tr');
    await expect(rows).toHaveText([/^Dental chair 1RoomAvailable/, /^Exercise gymShared area · 4 at onceAvailable/, /^Dental X-ray \(RVG\)EquipmentAvailable/]);

    const back = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 5 * 86_400_000));
    const backLabel = new Date(`${back}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    await page.getByRole('button', { name: 'Take Exercise gym out of service' }).click();
    const out = page.getByRole('dialog', { name: 'Take Exercise gym out of service?' });
    await out.getByRole('button', { name: 'Out of service' }).click();
    await expect(out.getByText('Choose the date it is back')).toBeVisible();
    await out.locator('#out-until').fill(back);
    await out.getByRole('button', { name: 'Out of service' }).click();
    await expect(page.locator('.rooms-message')).toHaveText(`Exercise gym is out of service until ${backLabel}.`);
    await expect(rows.nth(1), 'the row stays where it was').toContainText(`Out of service until ${backLabel}`);
    await expect(rows.nth(1).getByRole('button', { name: 'Put Exercise gym back in service' })).toBeVisible();

    await page.getByRole('button', { name: 'Edit Dental chair 1' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Dental chair 1' });
    await edit.locator('#edit-name').fill('Dental chair A');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.rooms-message')).toHaveText('Dental chair A saved.');
    await expect(rows.first()).toContainText('Dental chair A');
    await shot(page, 'clinic-rooms.png');
    await backHome();
  });

  await test.step('services: every bookable service gets a price', async () => {
    await setupLink('Set up service prices').click();
    await expect(page.getByText('6 services need a price')).toBeVisible();
    await expect(page.locator('.svc-tag', { hasText: 'Needs a price' })).toHaveCount(6);
    await page.getByRole('button', { name: 'Add prices' }).click();
    const prices = page.getByRole('spinbutton', { name: /price$/ });
    await expect(prices).toHaveCount(6);
    for (let i = 0; i < 6; i++) await prices.nth(i).fill(String(300 + i * 100));
    await expect(page.getByText('6 unsaved changes')).toBeVisible();
    await page.getByRole('button', { name: 'Save prices' }).click();
    await expect(page.locator('.svc-saved')).toHaveText(/Saved: Dental check-up, Extraction, Filling and 3 more\./);
    await expect(page.getByText('6 services, all priced')).toBeVisible();
    await expect(page.getByRole('spinbutton', { name: /price$/ })).toHaveCount(0);
    await expect(page.getByRole('cell', { name: '₹300' })).toBeVisible();
    await shot(page, 'clinic-services.png');
    await backHome();
  });

  await test.step('schedules: the owner’s hours, in Staff & roles, filled in from the clinic’s', async () => {
    // Done already: until saved, practitioners work the clinic's opening hours.
    await expect(page.locator('.setup-item.done', { hasText: 'Working hours set for 1 practitioner.' })).toBeVisible();
    await page.goto(`/clinic/${C.slug}/staff`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Staff & roles');
    await page.locator('.staff-table tbody tr').filter({ hasText: 'Dr QA Owner' }).getByRole('link', { name: 'Dr QA Owner', exact: true }).click();
    await page.getByRole('link', { name: 'Working hours and leave' }).click();
    await expect(page.getByText('Working the clinic’s opening hours.')).toBeVisible();
    await page.getByRole('button', { name: 'Save hours' }).click();
    await expect(page.locator('.staff-bar')).toContainText(/Saved: Monday/);
    await shot(page, 'clinic-schedules.png');
    await backHome();
  });

  await test.step('home: the setup is done; inviting staff is next', async () => {
    await expect(page.getByRole('heading', { name: 'Set up your clinic' })).toBeVisible();
    await expect(item('Staff invited')).toHaveClass(/todo/);
    await expect(setupLink('Set up staff invited')).toHaveAttribute('href', `/clinic/${C.slug}/staff/invite`);
    await expect(page.locator('.setup-progress')).toHaveAccessibleName('5 of 7 done');
    await expect(page.locator('.setup-item.done')).toHaveCount(5);
    await shot(page, 'clinic-home-done.png');
  });

  await test.step('signing out returns to the clinic’s sign-in page', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/sign-in$`));
    await page.goto(`/clinic/${C.slug}/setup/rooms`);
    await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/sign-in$`));
  });
});

test('an unknown clinic address says so', async ({ page }) => {
  await page.goto('/clinic/qa-no-such-clinic');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("This clinic workspace doesn't exist");
  await expect(page.getByText('It looks like')).toContainText(`${new URL(E2E.webUrl).host}/clinic/clinic-name`);
  await expect(page.getByText('starts working once CareDayDesk finishes creating it')).toBeVisible();
});

test("the booking page address opens the patient booking, which says to call while online booking is off", async ({ page }) => {
  await page.goto(`/clinic/${C.slug}/book`);
  await expect(page).toHaveURL(new RegExp(`/book/${C.slug}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(C.name);
  await expect(page.getByText('doesn’t take online bookings yet')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Call +91 80 4123 4510' })).toHaveAttribute('href', 'tel:+918041234510');
  const file = test.info().outputPath('clinic-booking-soon.png');
  await page.screenshot({ path: file, animations: 'disabled' });
  await test.info().attach('booking page', { path: file, contentType: 'image/png' });
});

test('forgot password: a link by email, a new password, then the code as usual', async ({ page }) => {
  const NEW = 'Fresh-Start-2027';
  await page.goto(`/clinic/${C.slug}/sign-in`);
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/forgot-password$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forgot your password?');
  await expect(page.locator('.invite-kicker')).toHaveText('Password reset');
  await shot(page, 'clinic-forgot.png');

  await page.getByLabel('Work email').fill('nobody@example.test');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText(`There's no account with this email at ${C.name}.`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toHaveCount(0);
  await shot(page, 'clinic-forgot-unknown.png');

  const outbox = watchOutbox();
  await page.getByLabel('Work email').fill(C.ownerEmail);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(page.getByText(`We've sent a link to ${C.ownerEmail}`)).toBeVisible();
  await expect.poll(() => outbox.to(C.ownerEmail).length).toBe(1);
  const link = resetLinkIn(outbox.to(C.ownerEmail)[0]);

  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Choose a new password');
  await page.getByLabel('New password', { exact: true }).fill('fresh-start-now');
  await page.getByLabel('Repeat new password').fill('fresh-start-now');
  await expect(page.getByRole('button', { name: /Save new password/ }), 'the rules must pass first').toBeDisabled();
  await expect(page.locator('.auth-rules li.ok')).toHaveText([/At least 12 characters/, /A special character/, /Both passwords match/]);
  await page.getByLabel('New password', { exact: true }).fill(NEW);
  await page.getByLabel('Repeat new password').fill(NEW);
  await expect(page.locator('.auth-rules li:not(.ok)')).toHaveCount(0);
  await shot(page, 'clinic-reset.png');
  await page.getByRole('button', { name: /Save new password/ }).click();

  await test.step('back on the sign-in page, the email filled in; the code is still asked for', async () => {
    await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/sign-in$`));
    await expect(page.getByText('Your password was changed')).toBeVisible();
    await expect(page.getByLabel('Work email')).toHaveValue(C.ownerEmail);
    await page.getByLabel('Password', { exact: true }).fill(NEW);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/sign-in/verify$`));
  });

  await test.step('the link works once', async () => {
    await page.goto(link);
    await page.getByLabel('New password', { exact: true }).fill(NEW);
    await page.getByLabel('Repeat new password').fill(NEW);
    await page.getByRole('button', { name: /Save new password/ }).click();
    await expect(page.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Send a new link/ })).toHaveAttribute('href', `/clinic/${C.slug}/forgot-password`);
  });
});

test.describe('phone screen', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('sign-in, home and opening hours fit without sideways scrolling', async ({ page }) => {
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    await page.goto(`/clinic/${C.slug}/sign-in`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome back');
    expect(await overflow()).toBe(false);
    await signInOwner(page);
    await page.goto(`/clinic/${C.slug}`);
    await expect(page.locator('.setup-progress')).toBeVisible();
    expect(await overflow()).toBe(false);
    await shot(page, 'clinic-phone-home.png');
    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('link', { name: 'Staff & roles', exact: true })).toBeVisible();
    await shot(page, 'clinic-phone-menu.png');
    await page.getByRole('link', { name: 'Clinic setup', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Setup checklist' })).toBeVisible();
    expect(await overflow()).toBe(false);
    await shot(page, 'clinic-phone-hours.png');
  });
});
