// The admin panel's sign-in screens in a real browser: S01 sign-in, S02 two-step verification,
// backup codes, sign-out, idle timeout, forgot / reset password.
import { test as base, expect } from '../support/fixtures.js';
import { ADMIN } from '../support/env.js';
import { clearTwoStep, q, resetAuthState, sessionCount } from '../support/db.js';
import { enrollAdmin, resetLinkIn, watchOutbox } from '../support/flows.js';
import { freshCode, wrongCode } from '../support/totp.js';

// Every test: a fresh API process (fresh rate-limit window), and no unexpected errors in the browser console.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(`Uncaught: ${e.message}`));
    page.on('dialog', (d) => d.accept());
    await use(page);
    // 4xx responses are expected here (wrong passwords, expired sessions); anything else is a bug.
    expect(errors.filter((e) => !/the server responded with a status of 4\d\d/.test(e)), 'browser console errors').toEqual([]);
  },
});

test.beforeEach(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
});

const snap = async (page, name) =>
  test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' });

const alert = (page) => page.locator('.auth-alert').first();

async function typeCode(page, code) {
  await page.getByLabel('Digit 1').click();
  await page.keyboard.type(code, { delay: 30 });
}

/** Email + password on the S01 screen. */
async function enterPassword(page, password = ADMIN.password) {
  await page.goto('/sign-in');
  await page.locator('#email').fill(ADMIN.email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /Continue/ }).click();
}

test.describe('first sign-in', () => {
  test.beforeEach(async () => {
    await clearTwoStep();
  });

  test('deep link → sign-in → set up authenticator → backup codes → back to the deep link', async ({ page }) => {
    let secret;

    await test.step('a protected page sends you to sign-in', async () => {
      await page.goto('/clinics');
      await expect(page).toHaveURL(/\/sign-in$/);
      await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
      await expect(page.getByRole('button', { name: /Continue/ })).toBeDisabled();
      await snap(page, 'sign-in');
    });

    await test.step('a wrong password shows a generic error and clears the field', async () => {
      await page.locator('#email').fill(ADMIN.email);
      await page.locator('#password').fill('definitely-wrong-pw');
      await page.getByRole('button', { name: /Continue/ }).click();
      await expect(alert(page)).toHaveText('Email or password is incorrect. 4 tries left.');
      await expect(page.locator('#password')).toHaveValue('');
    });

    await test.step('the right password opens authenticator setup', async () => {
      await page.locator('#password').fill(ADMIN.password);
      await page.getByRole('button', { name: /Continue/ }).click();
      await expect(page).toHaveURL(/\/sign-in\/verify$/);
      await expect(page.getByRole('heading', { name: 'Set up two-step verification' })).toBeVisible();
      await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
      secret = (await page.locator('.auth-secret').innerText()).replace(/\s/g, '');
      expect(secret).toHaveLength(32);
      await expect(page.getByRole('button', { name: /Turn on and sign in/ })).toBeDisabled();
      await snap(page, '2fa-setup');
    });

    await test.step('a wrong code shows an error and clears the boxes', async () => {
      await typeCode(page, wrongCode(secret));
      await page.getByRole('button', { name: /Turn on and sign in/ }).click();
      await expect(alert(page)).toContainText("didn't work");
      await expect(page.getByLabel('Digit 1')).toHaveValue('');
    });

    await test.step('pasting the right code turns 2FA on and shows 10 backup codes', async () => {
      await page.getByLabel('Digit 1').fill(await freshCode(secret)); // paste: whole code into the first box
      await page.getByRole('button', { name: /Turn on and sign in/ }).click();
      await expect(page.getByRole('heading', { name: 'Two-step verification is on' })).toBeVisible();
      const codes = await page.locator('.backup-codes span').allInnerTexts();
      expect(codes).toHaveLength(10);
      for (const c of codes) expect(c.replace(/^\d\d\s*/, '').trim()).toMatch(/^[0-9a-f]{5}-[0-9a-f]{5}$/);
      await snap(page, 'backup-codes');
    });

    await test.step('codes can be downloaded; continuing needs the "stored safely" tick', async () => {
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Download/ }).click()]);
      expect(download.suggestedFilename()).toBe('caredaydesk-backup-codes.txt');
      const next = page.getByRole('button', { name: /Continue to dashboard/ });
      await expect(next).toBeDisabled();
      await page.getByText("I've stored my backup codes safely").click();
      await next.click();
      await expect(page, 'returns to the page first asked for').toHaveURL(/\/clinics$/);
    });
  });
});

test.describe('returning admin', () => {
  let secret;
  let backupCodes;

  test.beforeAll(async ({ apiServer }) => {
    await apiServer.restart();
    await resetAuthState();
    ({ secret, backupCodes } = await enrollAdmin());
  });

  /** Password + authenticator code through the UI; ends on the dashboard. */
  async function signInWithCode(page) {
    await enterPassword(page);
    await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
    await typeCode(page, await freshCode(secret));
    await page.getByRole('button', { name: /Verify and sign in/ }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('QA');
  }

  test('sign in with an authenticator code, stay signed in on reload, sign out', async ({ page }) => {
    await signInWithCode(page);
    await snap(page, 'dashboard');

    await page.goto('/clinics');
    await page.reload();
    await expect(page, 'still signed in after reload').toHaveURL(/\/clinics$/);
    await page.goto('/sign-in');
    await expect(page, 'sign-in page sends signed-in admins home').toHaveURL(/\/$/);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    expect(await sessionCount(), 'session removed on the server').toBe(0);
    await page.goto('/');
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test('sign in with a backup code; the same code is refused next time', async ({ page }) => {
    await enterPassword(page);
    await page.getByRole('button', { name: 'Use a backup code' }).click();
    await page.locator('#backup').fill(backupCodes[0]);
    await snap(page, 'backup-code');
    await page.getByRole('button', { name: /Verify and sign in/ }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/sign-in$/);

    await enterPassword(page);
    await page.getByRole('button', { name: 'Use a backup code' }).click();
    await page.locator('#backup').fill(backupCodes[0]);
    await page.getByRole('button', { name: /Verify and sign in/ }).click();
    await expect(alert(page)).toContainText('already used');
  });

  test('"Back to sign-in" on the 2FA step ends the pending sign-in', async ({ page }) => {
    await enterPassword(page);
    await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
    await page.getByRole('button', { name: /Back to sign-in/ }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    expect(await sessionCount()).toBe(0);
    await page.goto('/sign-in/verify');
    await expect(page, 'the 2FA page needs a pending sign-in').toHaveURL(/\/sign-in$/);
  });

  test('five wrong codes send you back to sign-in with a notice', async ({ page }) => {
    await enterPassword(page);
    await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
    for (let i = 1; i <= 4; i++) {
      await typeCode(page, wrongCode(secret));
      await page.getByRole('button', { name: /Verify and sign in/ }).click();
      await expect(alert(page)).toContainText("didn't work");
    }
    await typeCode(page, wrongCode(secret));
    await page.getByRole('button', { name: /Verify and sign in/ }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(alert(page)).toContainText('Too many wrong codes');
  });

  test('after 15 minutes idle the next action lands on sign-in with the idle notice', async ({ page }) => {
    await signInWithCode(page);
    await page.waitForLoadState('networkidle'); // let the dashboard's own requests finish first
    await q("UPDATE admin_sessions SET last_seen_at = now() - interval '16 minutes'");
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Clinics' }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(alert(page)).toHaveText('Your session ended after 15 minutes idle. Sign in again.');
    await snap(page, 'idle-notice');
  });

  test('forgot password → email → choose a new password → sign in with it', async ({ page }) => {
    const newPassword = 'Fresh-Reset-Pass-77';
    await page.goto('/sign-in');
    await page.getByRole('link', { name: 'Forgot password?' }).click();
    await expect(page).toHaveURL(/\/forgot-password$/);

    const outbox = watchOutbox();
    await page.locator('#email').fill('nobody@example.test');
    await page.getByRole('button', { name: /Send reset link/ }).click();
    await expect(page.getByText("There's no admin account with this email.")).toBeVisible();
    await page.locator('#email').fill(ADMIN.email);
    await page.getByRole('button', { name: /Send reset link/ }).click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await expect.poll(() => outbox.to(ADMIN.email).length).toBe(1);
    const link = resetLinkIn(outbox.to(ADMIN.email)[0]);

    await page.goto(link);
    const save = page.getByRole('button', { name: /Save new password/ });
    // Same rules as clinic accounts: 10+ characters, a capital letter, a number and a special character.
    const rules = page.getByRole('list', { name: 'Password rules' });
    await expect(rules.getByRole('listitem')).toHaveText([
      /At least 12 characters/, /A capital letter/, /A number/, /A special character/, /Both passwords match/,
    ]);
    await page.locator('#pw').fill('fresh-reset-pass-77');
    await page.locator('#pw2').fill('fresh-reset-pass-77');
    await expect(rules.locator('li:not(.ok)')).toHaveText([/A capital letter/]);
    await expect(save, 'no capital letter').toBeDisabled();
    await snap(page, 'reset-rules');
    await page.locator('#pw').fill(newPassword);
    await page.locator('#pw2').fill(`${newPassword}x`);
    await expect(save, 'passwords differ').toBeDisabled();
    await page.locator('#pw2').fill(newPassword);
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.getByRole('heading', { name: 'Password changed' })).toBeVisible();

    await page.goto(link);
    await page.locator('#pw').fill('Another-Pass-1234');
    await page.locator('#pw2').fill('Another-Pass-1234');
    await page.getByRole('button', { name: /Save new password/ }).click();
    await expect(alert(page)).toContainText('expired or was already used');

    await enterPassword(page, newPassword);
    await expect(page.getByRole('heading', { name: 'Two-step verification' }), '2FA still required').toBeVisible();
  });

  test('five wrong passwords show the lockout message', async ({ page }) => {
    await page.goto('/sign-in');
    for (let i = 1; i <= 5; i++) {
      await page.locator('#email').fill(ADMIN.email);
      await page.locator('#password').fill(`bad-password-${i}`);
      await page.getByRole('button', { name: /Continue/ }).click();
      await expect(alert(page)).toContainText(i < 5 ? `${5 - i} ${i === 4 ? 'try' : 'tries'} left` : 'Account locked for 15 minutes');
    }
    await snap(page, 'locked');
  });
});

test.describe('phone screen', () => {
  test.use({ viewport: { width: 375, height: 760 }, isMobile: true, hasTouch: true });

  test('sign-in fits without horizontal scrolling', async ({ page }) => {
    await page.goto('/sign-in');
    await expect(page.locator('#email')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await snap(page, 'sign-in-phone');
  });
});
