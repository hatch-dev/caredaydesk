// A00: the clinic owner opens the invite link and secures their account. The page says who is invited to what,
// shows each step as done once it is, and says what is still missing while "Create my account" is disabled.
import { test, expect } from '../support/fixtures.js';
import { one, q, resetAuthState, sha256 } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { timeStep, totpAt, wrongCode } from '../support/totp.js';

// Running locally there is no domain: a clinic's address is the clinic app's plus /clinic/<slug>.

const NAME = 'QA Invite UI Clinic';
const SLUG = 'qa-invite-ui';
const OWNER_EMAIL = 'qa-invite-ui-owner@example.test';
const TOKEN = 'qa-invite-ui-token-0123456789abcdef';
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
let secret;

async function cleanUp() {
  await q("DELETE FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]);
  await q('DELETE FROM clinics WHERE slug = $1', [SLUG]);
}
test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret } = await enrollAdmin());
});
test.beforeEach(async ({ apiServer, page }) => {
  await apiServer.restart();
  await resetAuthState();
  await cleanUp();
  await signInPage(page, secret);
  await createClinic(page);
  await page.context().clearCookies();
});
test.afterAll(cleanUp);

/** Creates a clinic through the wizard API and gives the owner's invite a token the test knows (mobile already confirmed). */
async function createClinic(page) {
  const call = async (method, url, data) => {
    const res = await page.request.fetch(url, { method, headers: HEADERS, data });
    expect(res.status(), `${method} ${url}: ${await res.text()}`).toBeLessThan(300);
    return res.json();
  };
  const { draft } = await call('POST', '/api/drafts', {
    displayName: NAME, specialties: ['dental'], primarySpecialty: 'dental', email: 'frontdesk@example.test',
    addressLine: '12, 80 Feet Road', country: 'IN', phone: '+91 80 4123 4510', stateCode: 'KA', city: 'Bengaluru', postalCode: '560038',
  });
  await call('PUT', `/api/drafts/${draft.id}/steps/2`, { slug: SLUG, taxRegistered: false, invoicePrefix: 'QIU-' });
  await call('PUT', `/api/drafts/${draft.id}/steps/3`, { planCode: 'free' });
  await call('PUT', `/api/drafts/${draft.id}/steps/4`, { fullName: 'Dr QA Invitee', email: OWNER_EMAIL, mobile: '+91 98450 12345', practitionerType: 'dental' });
  const { clinic } = await call('POST', `/api/drafts/${draft.id}/create`, {});
  await q(
    `UPDATE clinic_invites SET token_hash = $2, mobile_verified_at = now()
      WHERE revoked_at IS NULL AND clinic_user_id = (SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'owner')`,
    [clinic.id, sha256(TOKEN)],
  );
}

const stepper = (page) => page.getByRole('list', { name: 'Setup progress' });
const panel = (page) => page.locator('.invite-panel:not([hidden])');
const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

test('first the mobile is confirmed with a code by SMS (ST-06)', async ({ page }) => {
  await q(`UPDATE clinic_invites SET mobile_verified_at = NULL WHERE token_hash = $1`, [sha256(TOKEN)]);
  await page.goto(`/invite/${TOKEN}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Confirm your mobile');
  await expect(page.getByText(/We'll text a code to .*345/)).toBeVisible();
  const sent = page.waitForResponse((r) => r.url().endsWith('/mobile-code'));
  await page.getByRole('button', { name: 'Send code' }).click();
  const { devCode } = await (await sent).json();
  await page.getByLabel('Digit 1').fill(devCode === '000000' ? '111111' : '000000');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.locator('.auth-field-error')).toContainText("didn't match");
  await page.getByLabel('Digit 1').fill(devCode);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Set up your account');
});

test('the invite is set up one step at a time: password, QR code, then the code', async ({ page }) => {
  await page.goto(`/invite/${TOKEN}`);
  const next = page.getByRole('button', { name: 'Continue' });
  const back = page.getByRole('button', { name: 'Back', exact: true });
  const hint = page.locator('.invite-submit-hint');

  await test.step('the header: the clinic, the role and the account', async () => {
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Set up your account');
    await expect(page.locator('.clinic-auth-name b')).toHaveText(NAME);
    await expect(page.locator('.invite-kicker')).toHaveText('Owner invite');
    await expect(page.locator('.invite-mark'), 'initials when the clinic has no logo').toHaveText('QI');
    await expect(page.locator('.invite-lead')).toContainText("Hi Dr QA Invitee, you're the owner of this workspace.");
    await expect(page.locator('.invite-facts dt')).toHaveText(["You'll sign in as", 'Link expires']);
    await expect(page.locator('.invite-facts dd').nth(0)).toHaveText(OWNER_EMAIL);
    await expect(page.locator('.invite-facts dd').nth(1)).toContainText('works once');
  });

  await test.step('the side panel shows where this page sits in getting the clinic going', async () => {
    const journey = page.locator('.invite-journey');
    await expect(journey.getByRole('heading')).toHaveText(`${NAME} is ready for you`);
    await expect(journey.locator('li b')).toHaveText(['Secure your account', 'Set up the clinic', 'Invite your team']);
    await expect(journey.locator('li[aria-current="step"] b')).toHaveText('Secure your account');
  });

  await test.step('step 1 of 3: the password, and only the password', async () => {
    await expect(stepper(page).getByRole('listitem')).toHaveText(['1Password', '2Scan QR', '3Enter code']);
    await expect(stepper(page).locator('[aria-current="step"]')).toHaveText('1Password');
    await expect(panel(page)).toHaveCount(1);
    await expect(panel(page).locator('.invite-step-count')).toHaveText('Step 1 of 3');
    await expect(panel(page).getByRole('heading')).toHaveText('Choose a password');
    await expect(page.locator('.auth-qr'), 'the QR code waits for step 2').toBeHidden();
    await expect(back, 'nothing to go back to').toHaveCount(0);
    await expect(next).toBeDisabled();
    await expect(hint).toHaveText('To continue, choose a password that meets every rule.');
    await shot(page, 'invite-step1.png');

    // Each rule turns green as soon as it passes; Continue waits for all of them.
    const rules = page.getByRole('list', { name: 'Password rules' }).getByRole('listitem');
    const passed = page.getByRole('list', { name: 'Password rules' }).locator('li.ok');
    await expect(rules).toHaveText([
      'At least 12 characters: not yet', 'A capital letter: not yet', 'A number: not yet', 'A special character: not yet', 'Both passwords match: not yet',
    ]);
    for (const [password, ok] of [
      ['smileclinics', ['At least 12 characters']],
      ['Smileclinics', ['At least 12 characters', 'A capital letter']],
      ['Smileclinic2026', ['At least 12 characters', 'A capital letter', 'A number']],
      ['Sm-1', ['A capital letter', 'A number', 'A special character']],
      ['Smile-Clinic-2026', ['At least 12 characters', 'A capital letter', 'A number', 'A special character']],
    ]) {
      await page.locator('#pw').fill(password);
      await expect(passed, password).toHaveText(ok.map((label) => `${label}: done`));
      await expect(next, password).toBeDisabled();
    }
    await shot(page, 'invite-rules.png');
    await page.locator('#pw').fill('Correct-Horse-Battery-9');
    await page.locator('#pw2').fill('Correct-Horse-Battery-');
    await expect(next, 'not while the passwords differ').toBeDisabled();
    await page.locator('#pw2').fill('Correct-Horse-Battery-9');
    await expect(hint).toHaveText('To continue, agree to keep patient information confidential.');
    await expect(next, 'not before agreeing to confidentiality').toBeDisabled();
    await expect(page.getByRole('radio'), 'the owner has no choice: 2-step sign-in is required').toHaveCount(0);
    await page.getByRole('checkbox', { name: 'I agree to keep patient information confidential.' }).check();
    await expect(hint).toHaveText('Next: link your authenticator app.');
    await page.locator('#pw2').focus();
    await page.locator('#pw2').press('Enter');
  });

  await test.step('step 2 of 3: scan the QR code', async () => {
    await expect(panel(page).locator('.invite-step-count')).toHaveText('Step 2 of 3');
    await expect(panel(page).getByRole('heading')).toHaveText('Scan the QR code');
    await expect(panel(page).getByRole('heading'), 'focus moves to the new step').toBeFocused();
    await expect(page.locator('.invite-lead'), 'the welcome is only on the first step').toHaveCount(0);
    await expect(page.locator('#pw')).toBeHidden();
    const title = await page.getByRole('heading', { level: 1 }).boundingBox();
    const bar = await stepper(page).boundingBox();
    expect(bar.y - (title.y + title.height), 'space between the title and the progress bar').toBeGreaterThanOrEqual(16);
    await expect(page.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
    await expect(stepper(page).getByRole('button', { name: /Password/ }), 'step 1 is done and can be reopened').toBeVisible();
    await expect(stepper(page).locator('[aria-current="step"]')).toHaveText('2Scan QR');
    await shot(page, 'invite-step2.png');

    await back.click();
    await expect(page.locator('#pw'), 'Back keeps what was typed').toHaveValue('Correct-Horse-Battery-9');
    await expect(page.locator('#pw')).toBeFocused();
    await next.click();
    await next.click();
  });

  await test.step('step 3 of 3: the code from the app creates the account', async () => {
    const create = page.getByRole('button', { name: 'Create my account' });
    await expect(panel(page).getByRole('heading')).toHaveText('Enter the 6-digit code');
    await expect(panel(page), 'the app lists the account under the clinic name').toContainText(`CareDayDesk ${NAME}`);
    await expect(page.getByLabel('Digit 1')).toBeFocused();
    await expect(create).toBeDisabled();
    await expect(hint).toHaveText('To finish, enter the 6-digit code from the app.');
    await stepper(page).getByRole('button', { name: /Scan QR/ }).click();
    const key = (await page.locator('.auth-secret').textContent()).replace(/\s/g, '');
    await next.click();
    await page.getByLabel('Digit 1').fill(totpAt(key, timeStep()));
    await expect(hint).toHaveText("Next you'll save backup codes for a lost phone.");
    await shot(page, 'invite-step3.png');
    await create.click();
    await expect(page.getByRole('heading', { name: 'Two-step verification is on' })).toBeVisible();
    expect((await one('SELECT status FROM clinic_users WHERE email = $1', [OWNER_EMAIL])).status).toBe('active');
    await expect(page.locator('.clinic-auth-name b'), 'the clinic stays named on the backup codes').toHaveText(NAME);
    await shot(page, 'invite-backup-codes.png');
    await page.getByLabel("I've stored my backup codes safely").check();
    await page.getByRole('button', { name: 'Finish' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText("You're all set");
    await expect(page.locator('.invite-journey li[aria-current="step"] b'), 'next: set up the clinic').toHaveText('Set up the clinic');
    await expect(page.getByRole('link', { name: /Open sign-in page/ })).toBeVisible();
    await shot(page, 'invite-done.png');
  });
});

test('the server refuses passwords that break the rules, whatever the page does', async ({ page }) => {
  for (const [password, message] of [
    ['Sm-1abcde', 'Use at least 12 characters'],
    ['smile-clinic-2026', 'Add a capital letter'],
    ['Smile-Clinic-Pass', 'Add a number'],
    ['SmileClinic2026', 'Add a special character, such as ! @ # or -'],
  ]) {
    const res = await page.request.post(`/api/invites/${TOKEN}/accept`, { headers: HEADERS, data: { password, agree: true, code: '000000' } });
    expect(res.status(), password).toBe(422);
    expect((await res.json()).error.fields.password, password).toBe(message);
  }
  expect((await one('SELECT status FROM clinic_users WHERE email = $1', [OWNER_EMAIL])).status).not.toBe('active');
});

test('a wrong code keeps you on step 3 with the error', async ({ page }) => {
  await page.goto(`/invite/${TOKEN}`);
  await page.locator('#pw').fill('Correct-Horse-Battery-9');
  await page.locator('#pw2').fill('Correct-Horse-Battery-9');
  await page.getByRole('checkbox', { name: 'I agree to keep patient information confidential.' }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  const key = (await page.locator('.auth-secret').textContent()).replace(/\s/g, '');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Digit 1').fill(wrongCode(key));
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(panel(page).locator('.auth-field-error')).toBeVisible();
  await expect(panel(page).locator('.invite-step-count')).toHaveText('Step 3 of 3');
  await expect(page.getByLabel('Digit 1'), 'the code is cleared for another try').toHaveValue('');
});

test('the clinic logo replaces the initials', async ({ page }) => {
  const { id } = await one('SELECT id FROM clinics WHERE slug = $1', [SLUG]);
  await q('UPDATE clinics SET logo_path = $2 WHERE id = $1', [id, 'missing-on-purpose.png']);
  await page.goto(`/invite/${TOKEN}`);
  await expect(page.locator('.invite-mark img')).toHaveAttribute('src', '/uploads/missing-on-purpose.png');
});

test.describe('phone screen', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('the invite steps fit without sideways scrolling', async ({ page }) => {
    await page.goto(`/invite/${TOKEN}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Set up your account');
    await expect(page.locator('.invite-journey'), 'the side panel is hidden on phones').toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    await shot(page, 'invite-phone.png');
    await page.locator('#pw').fill('Correct-Horse-Battery-9');
    await page.locator('#pw2').fill('Correct-Horse-Battery-9');
    await page.getByRole('checkbox', { name: 'I agree to keep patient information confidential.' }).check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('.invite-stepper-label').nth(1), 'the step names fit').toHaveJSProperty('scrollWidth', await page.locator('.invite-stepper-label').nth(1).evaluate((el) => el.clientWidth));
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    await shot(page, 'invite-phone-step2.png');
  });
});
