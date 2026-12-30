// Forgot / reset password. Reset emails land in server/.outbox (no SMTP in the e2e environment).
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { ADMIN, E2E } from '../support/env.js';
import { one, q, resetAuthState, sha256 } from '../support/db.js';
import { enrollAdmin, login, resetLinkIn, resetTokenIn, signIn, watchOutbox } from '../support/flows.js';

freshApiServerPerFile();

let secret;
test.beforeAll(async () => {
  await resetAuthState();
  ({ secret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await resetAuthState();
});

/** Asks for a reset email and returns the token from the link. */
async function requestReset(client, email = ADMIN.email) {
  const outbox = watchOutbox();
  expect((await client.post('/api/auth/forgot', { email })).json).toEqual({ ok: true });
  const mail = outbox.to(ADMIN.email);
  expect(mail, 'one reset email').toHaveLength(1);
  return { token: resetTokenIn(mail[0]), link: resetLinkIn(mail[0]) };
}

test('unknown email: says so, nothing sent; CSRF header required', async ({ newClient }) => {
  const client = await newClient();
  const outbox = watchOutbox();
  const unknown = await client.post('/api/auth/forgot', { email: 'nobody@example.test' });
  expect(unknown.status).toBe(422);
  expect(unknown.json.error.fields).toEqual({ email: "There's no admin account with this email." });
  expect(outbox.to('nobody@example.test')).toHaveLength(0);
  expect((await client.post('/api/auth/forgot', { email: ADMIN.email }, { csrf: false })).status).toBe(403);
});

test('reset email has a 1-hour link to the admin app; only a hash of the token is stored', async ({ newClient }) => {
  const { token, link } = await requestReset(await newClient(), ADMIN.email.toUpperCase());
  expect(link).toBe(`${E2E.webUrl}/reset-password/${token}`);
  const row = await one('SELECT * FROM admin_password_resets');
  expect(row.token_hash).toBe(sha256(token));
  expect((row.expires_at - row.created_at) / 60_000).toBeCloseTo(60, 0);
});

test('reset input is validated', async ({ newClient }) => {
  const client = await newClient();
  const { token } = await requestReset(client);
  const short = await client.post('/api/auth/reset', { token, password: 'short' });
  expect(short.status).toBe(422);
  expect(short.error.fields.password).toBeTruthy();
  // Same rule as clinic accounts: 10+ characters with a capital letter, a number and a special character.
  for (const [password, message] of [
    ['all-lowercase-words-1', 'Add a capital letter'],
    ['No-Numbers-In-Here', 'Add a number'],
    ['NoSpecialCharacters1', 'Add a special character, such as ! @ # or -'],
  ]) {
    const weak = await client.post('/api/auth/reset', { token, password });
    expect(weak.status, password).toBe(422);
    expect(weak.error.fields.password).toBe(message);
  }
  const unknown = await client.post('/api/auth/reset', { token: 'x'.repeat(43), password: 'A-long-enough-password-1' });
  expect(unknown.status).toBe(410);
  expect(unknown.error.code).toBe('RESET_INVALID');
  expect((await client.post('/api/auth/reset', { password: 'A-long-enough-password-1' })).status).toBe(422);
});

test('a reset changes the password, signs out every session, and the link works once', async ({ newClient }) => {
  const live = await signIn(await newClient(), secret);
  await q('INSERT INTO login_throttle (email, failed_count) VALUES ($1, 3)', [ADMIN.email]);
  const client = await newClient();
  const { token } = await requestReset(client);
  const newPassword = 'Brand-New-Passphrase-42';

  expect((await client.post('/api/auth/reset', { token, password: newPassword })).status).toBe(200);
  expect((await live.get('/api/clinics')).status, 'other sessions signed out').toBe(401);
  expect(await one('SELECT * FROM login_throttle WHERE email = $1', [ADMIN.email]), 'failed tries cleared').toBeUndefined();
  expect((await client.post('/api/auth/reset', { token, password: 'Another-password-123' })).status, 'link used up').toBe(410);
  expect((await login(client)).status, 'old password refused').toBe(401);
  const res = await login(client, { password: newPassword });
  expect(res.status).toBe(200);
  expect(res.json.next, 'two-step verification still required').toBe('mfa');
});

test('older reset links stop working once the password has been reset', async ({ newClient }) => {
  const client = await newClient();
  const first = await requestReset(client);
  const second = await requestReset(client);
  expect(second.token).not.toBe(first.token);
  expect((await client.post('/api/auth/reset', { token: first.token, password: 'Brand-New-Passphrase-42' })).status).toBe(200);
  const res = await client.post('/api/auth/reset', { token: second.token, password: 'Third-Password-abc-123' });
  expect(res.status).toBe(410);
});

test('an expired reset link is refused', async ({ newClient }) => {
  const client = await newClient();
  const { token } = await requestReset(client);
  await q("UPDATE admin_password_resets SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [sha256(token)]);
  expect((await client.post('/api/auth/reset', { token, password: 'Expired-link-password-1' })).status).toBe(410);
});
