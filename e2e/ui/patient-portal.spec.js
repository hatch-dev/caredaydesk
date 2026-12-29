// Patient portal in a phone-sized browser: booking without a deposit (find the clinic, service, any practitioner,
// a time, sign in with the code, details, booked, cancel), then with a deposit through the test checkout (declined,
// then paid), and the profile & family page.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn, watchOutbox } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { PATIENT_PASSWORD, makeBookable, patientLogin, publish, removePatients, bookingCodeIn } from '../support/portal.js';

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
  await removePatients(['+91 98450 10003', '+91 98450 10023']);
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
  await removePatients(['+91 98450 10003', '+91 98450 10023']);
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

/** The "Trusted & secure" strip is 75px under the page above it (its content or "Your booking", whichever is longer), on a phone and a computer. */
async function stripGap(page) {
  await expect(page.locator('.pt-skeleton')).toHaveCount(0);
  const phone = page.viewportSize();
  for (const size of [{ width: 1440, height: 900 }, phone]) {
    await page.setViewportSize(size);
    await expect.poll(() => page.evaluate(() => {
      const above = [...document.querySelectorAll('.pt-aside, .pt-content > *, .pt-done-grid')].map((el) => el.getBoundingClientRect().bottom);
      return Math.round(document.querySelector('.pt-trust').getBoundingClientRect().top - Math.max(...above));
    }), { message: `${size.width}px wide` }).toBe(75);
  }
}

/** The band at the top: where its parts are, in pixels. */
const band = (page) => page.evaluate(() => {
  const box = (sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, width: r.width }; };
  const dots = [...document.querySelectorAll('.pt-bar li')].map((el) => el.getBoundingClientRect());
  return {
    width: window.innerWidth, scroll: document.documentElement.scrollWidth,
    off: Math.abs((dots[0].left + dots.at(-1).right) / 2 - window.innerWidth / 2),
    logo: box('.pt-logo img'), link: box('.pt-head-link'), bell: box('.pt-bell'), back: box('.pt-back'), card: box('.pt-aside'), label: box('.pt-step-label'),
    services: [...document.querySelectorAll('.pt-svc-list .pt-pick')].map((el) => { const c = el.getBoundingClientRect(); return { left: c.left, top: c.top, right: c.right, fits: el.querySelector('.pt-choice').scrollWidth <= el.querySelector('.pt-choice').clientWidth + 1 }; }),
    title: box('.pt-titles-text'), gap: Math.abs(box('.pt-top-space').height - box('.pt-top').height),
    linkLines: document.querySelector('.pt-head-link').scrollHeight,
  };
});

test('the top of a booking step on a phone: only the numbered steps, in the middle, then the services two in a row', async ({ page }) => {
  // Signed in, so the bell is there too and the top bar is at its fullest.
  await page.goto('/my/sign-in');
  await page.getByLabel('Email', { exact: true }).fill(await patientLogin('98450 10023'));
  await page.getByLabel('Password', { exact: true }).fill(PATIENT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('.pt-bell')).toBeVisible();
  await page.goto(`/book/${C.slug}`);
  await expect(page.locator('.pt-svc-list .pt-pick').nth(1)).toBeVisible();
  for (const width of [320, 360, 393, 430, 700, 768, 1440]) {
    await page.setViewportSize({ width, height: 852 });
    // The page fades in: measure it once it is still.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
    await expect.poll(async () => (await band(page)).gap, { message: `gap at ${width}px` }).toBeLessThanOrEqual(1);
    const b = await band(page);
    expect(b.off, `steps centred at ${width}px`).toBeLessThanOrEqual(1);
    expect(b.scroll, `no sideways scroll at ${width}px`).toBeLessThanOrEqual(width);
    expect(b.linkLines, `"My bookings" on one line at ${width}px`).toBeLessThanOrEqual(40);
    expect(b.link.left, `logo and button apart at ${width}px`).toBeGreaterThanOrEqual(b.logo.right + 4);
    expect(b.bell.left, `button and bell apart at ${width}px`).toBeGreaterThanOrEqual(b.link.right);
    expect(b.bell.right).toBeLessThanOrEqual(width);
    // A phone leaves out the clinic's name, "Step 1 of 6" and the booking card, and has two services in a row.
    const phone = width < 760;
    expect(b.title.width > 1, `the clinic block at ${width}px`).toBe(!phone);
    expect(b.card.height > 0, `the booking card at ${width}px`).toBe(!phone);
    if (phone) {
      expect(b.label.width, `"Step 1 of 6" at ${width}px`).toBeLessThanOrEqual(1);
      const [one, two] = b.services;
      expect(two.top, `two in a row at ${width}px`).toBeCloseTo(one.top, 0);
      expect(two.left).toBeGreaterThan(one.right);
      expect(b.services.every((x) => x.fits && x.right <= width), `services fit at ${width}px`).toBe(true);
    }
    await page.screenshot({ path: test.info().outputPath(`band-${width}.png`), animations: 'disabled' });
  }

  // Shrunk on a computer, then a phone's width, then back at the top: the space under the band is the band's height.
  await page.mouse.move(700, 500);
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect(page.locator('.pt-top')).toHaveClass(/compact/);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator('.pt-top')).not.toHaveClass(/compact/);
  await expect.poll(async () => (await band(page)).gap).toBeLessThanOrEqual(1);

  // Step 2: no back button in the band and no booking card.
  await page.getByRole('button', { name: new RegExp(`^${svc.plain.name}`) }).click();
  await page.screenshot({ path: test.info().outputPath('picked.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: /^Continue with 1 service/ }).click();
  await expect(page.getByText('Step 2 of 6 · Practitioner')).toBeVisible();
  for (const width of [320, 393]) {
    await page.setViewportSize({ width, height: 852 });
    const b = await band(page);
    expect(b.off).toBeLessThanOrEqual(1);
    expect(b.back.width).toBe(0);
    // The practitioners stay one in a row, with everything inside their card.
    await expect(page.getByRole('button', { name: /Dr\. QA Owner/ })).toContainText('Next:');
    const cards = await page.locator('.pt-svc-list .pt-choice').evaluateAll((els) => els.map((el) => ({ width: el.getBoundingClientRect().width, fits: el.scrollWidth <= el.clientWidth + 1 })));
    expect(cards.length).toBeGreaterThan(1);
    for (const x of cards) expect(x).toEqual({ width: width - 32, fits: true });
    expect(b.card.height).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`band-back-${width}.png`), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 393, height: 500 });
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect(page.locator('.pt-top')).toHaveClass(/compact/);
  await page.waitForTimeout(300);
  await page.screenshot({ path: test.info().outputPath('band-back-compact.png') });
  // The phone's own back button is the way back. From the details, the time they hold is still theirs to pick.
  await page.setViewportSize({ width: 393, height: 852 });
  await page.getByRole('button', { name: /^Any available/ }).click();
  await expect(page.getByText('Step 3 of 6 · Time')).toBeVisible();
  const time = await holdATime(page);
  expect((await band(page)).card.height).toBe(0);
  await page.getByRole('button', { name: /^Hold .* and continue$/ }).click();
  await expect(page.getByText('Step 4 of 6 · Details')).toBeVisible();
  await expect(page.getByRole('timer')).toBeVisible();
  expect((await band(page)).card.height).toBe(0);
  await page.screenshot({ path: test.info().outputPath('step-4.png'), animations: 'disabled' });
  // The descriptions are small on a phone and as before on a computer.
  const sizes = () => page.evaluate(() => ['.pt-intro > p:not(.pt-eyebrow)', '.pt-content .small'].map((s) => getComputedStyle(document.querySelector(s)).fontSize));
  expect(await sizes()).toEqual(['13px', '12.5px']);
  await page.setViewportSize({ width: 1280, height: 852 });
  expect(await sizes()).toEqual(['15px', '13.5px']);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goBack();
  await expect(page.getByText('Step 3 of 6 · Time')).toBeVisible();
  expect(await holdATime(page)).toBe(time);
  await page.screenshot({ path: test.info().outputPath('step-3-again.png'), animations: 'disabled' });
  await page.getByRole('button', { name: /^Hold .* and continue$/ }).click();
  await expect(page.getByText('Step 4 of 6 · Details')).toBeVisible();
  await page.goBack();
  await expect(page.getByText('Step 3 of 6 · Time')).toBeVisible();
  await page.goBack();
  await expect(page.getByText('Step 2 of 6 · Practitioner')).toBeVisible();
  await page.goBack();
  await expect(page.getByText('Step 1 of 6 · Service')).toBeVisible();
});

test('book without a deposit, see it in My bookings and cancel it', async ({ page }) => {
  await page.goto(`/clinic/${C.slug}/book`);
  await expect(page).toHaveURL(new RegExp(`/book/${C.slug}$`));

  // The clinic's own link starts at the service: there is no clinic step, and no "Change" for the clinic.
  await expect(page.getByText('Step 1 of 6 · Service')).toBeVisible();
  await expect(page.locator('.pt-summary')).toContainText(C.name);
  await expect(page.locator('.pt-summary').getByRole('link', { name: 'Change clinic' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: new RegExp(svc.withDeposit.name.replace(/[()]/g, '.')) })).toContainText('₹300 deposit');
  await stripGap(page);
  await shot(page, 'p02-service.png');
  // A click anywhere on the card ticks it (and again unticks it); Continue goes on.
  const plainCard = page.getByRole('button', { name: new RegExp(`^${svc.plain.name}`) });
  await plainCard.click();
  await expect(plainCard).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel(`Add ${svc.plain.name}`)).toBeChecked();
  await expect(page.getByText('Step 1 of 6 · Service')).toBeVisible();
  await page.getByRole('button', { name: /^Continue with 1 service/ }).click();

  await expect(page.getByText('Step 2 of 6 · Practitioner')).toBeVisible();
  await expect(page.getByRole('button', { name: /Dr\. QA Owner/ })).toContainText('Next:');
  await stripGap(page);
  await shot(page, 'p03-practitioner.png');
  await page.getByRole('button', { name: /^Any available/ }).click();

  await expect(page.getByText('Step 3 of 6 · Time')).toBeVisible();
  const time = await holdATime(page);
  await stripGap(page);
  await shot(page, 'p04-time.png');
  await page.getByRole('button', { name: /^Hold .* and continue$/ }).click();

  await expect(page.getByText('Step 4 of 6 · Details')).toBeVisible();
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
  // The email isn't verified yet: booking goes back to it. A wrong code is refused, the one emailed is taken.
  await page.getByRole('button', { name: 'Confirm booking' }).click();
  await expect(page.getByText('Verify your email: press Verify')).toBeVisible();
  await expect(page.getByLabel(/^Email \*/)).toBeFocused();
  const codes = watchOutbox();
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  const box = page.getByRole('group', { name: 'Email code' });
  await expect(box).toContainText('Enter the 6-digit code we sent to qa-portal-ui-priya@example.test');
  await expect(box).toContainText(/New code in \d+ s/);
  const code = bookingCodeIn(codes, 'qa-portal-ui-priya@example.test');
  await page.getByLabel('Digit 1').fill(code === '000000' ? '111111' : '000000');
  await expect(box.getByText('That code doesn’t match.')).toBeVisible();
  await expect(page.getByLabel('Digit 1')).toBeFocused();
  // The wait for a new code goes on; it doesn't start again with each try.
  await expect(box).toContainText(/New code in [12]\d s/);
  await expect(box).not.toContainText('New code in 30 s');
  await shot(page, 'p05-code.png');
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'p05-code-wide.png');
  await page.setViewportSize({ width: 390, height: 844 });
  // Typed digit by digit.
  await page.keyboard.type(code);
  await expect(page.locator('.pt-verified')).toHaveText('Verified');
  await stripGap(page);
  await shot(page, 'p05-details.png');
  await page.getByRole('button', { name: 'Confirm booking' }).click();

  await expect(page.getByRole('heading', { name: "You're booked" }).first()).toBeVisible();
  await expect(page.locator('.pt-ticket-main')).toContainText(time);
  await expect(page.locator('.pt-facts')).toContainText('Dr. QA Owner');
  await expect(page.getByRole('status').filter({ hasText: 'Your patient account is ready' })).toContainText('qa-portal-ui-priya@example.test');
  await stripGap(page);
  await shot(page, 'p07-booked.png');
  await page.getByRole('link', { name: 'View my bookings' }).click();
  // Still signed in from the booking: her bookings open straight away, with no new password asked for.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('My bookings');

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

  await expect(page.getByText('Step 5 of 6 · Deposit')).toBeVisible();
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
  // Change password opens inside the Privacy card: Cancel closes it; a wrong current password is refused; then it saves.
  const privacy = page.getByRole('region', { name: 'Privacy' });
  await privacy.getByRole('button', { name: 'Change password' }).click();
  const change = privacy.getByRole('group', { name: 'Change password' });
  await expect(change.getByLabel('Current password')).toBeFocused();
  await change.getByRole('button', { name: 'Cancel' }).click();
  await expect(change).toHaveCount(0);
  await privacy.getByRole('button', { name: 'Change password' }).click();
  await change.getByLabel('Current password').fill('not-my-password');
  await change.getByLabel('New password', { exact: true }).fill('Priya#Fresh2026');
  await change.getByLabel('Type it again').fill('Priya#Fresh2026');
  await change.getByRole('button', { name: 'Save password' }).click();
  await expect(change.getByText('That isn’t your current password')).toBeVisible();
  await shot(page, 'p10-change-password.png');
  await change.getByLabel('Current password').fill(PATIENT_PASSWORD);
  await change.getByRole('button', { name: 'Save password' }).click();
  await expect(privacy.getByRole('status')).toHaveText('Password saved');
});
