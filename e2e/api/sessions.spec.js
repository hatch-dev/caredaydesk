// Session lifetime: 10 minutes to finish 2FA, 15 minutes idle, 12 hours at most, deactivated admins.
// Time is moved by editing timestamps in the e2e database instead of waiting.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { ADMIN } from '../support/env.js';
import { one, q, resetAuthState, sessionCount } from '../support/db.js';
import { enrollAdmin, login, signIn, watchOutbox } from '../support/flows.js';
import { freshCode } from '../support/totp.js';

freshApiServerPerFile();

let secret;
test.beforeAll(async () => {
  await resetAuthState();
  ({ secret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await resetAuthState();
});
test.afterAll(async () => {
  await q('UPDATE admins SET is_active = true WHERE lower(email) = $1', [ADMIN.email]);
});

test('the 2FA step must be finished within 10 minutes', async ({ newClient }) => {
  const client = await newClient();
  await login(client);
  await q("UPDATE admin_sessions SET expires_at = now() - interval '1 second'");
  const res = await client.post('/api/auth/mfa/verify', { code: await freshCode(secret) });
  expect(res.status).toBe(401);
  expect(res.error.code).toBe('SESSION_EXPIRED');
  expect(await sessionCount(), 'expired row removed').toBe(0);
});

test('15 minutes idle ends an active session', async ({ newClient }) => {
  const client = await signIn(await newClient(), secret);
  await q("UPDATE admin_sessions SET last_seen_at = now() - interval '16 minutes'");
  const res = await client.get('/api/clinics');
  expect(res.status).toBe(401);
  expect(res.error.code).toBe('SESSION_EXPIRED');
  expect((await client.get('/api/auth/session')).json.stage).toBe('none');
});

test('14 minutes idle is fine, and activity restarts the idle timer', async ({ newClient }) => {
  const client = await signIn(await newClient(), secret);
  await q("UPDATE admin_sessions SET last_seen_at = now() - interval '14 minutes'");
  expect((await client.get('/api/clinics')).status).toBe(200);
  const { last_seen_at } = await one('SELECT last_seen_at FROM admin_sessions');
  expect(Date.now() - last_seen_at).toBeLessThan(5_000);
});

test('the session check tells the UI the session expired', async ({ newClient }) => {
  const client = await signIn(await newClient(), secret);
  await q("UPDATE admin_sessions SET last_seen_at = now() - interval '16 minutes'");
  expect((await client.get('/api/auth/session')).json).toEqual({ stage: 'none', expired: true });
});

test('sessions end after 12 hours even when in use', async ({ newClient }) => {
  const client = await signIn(await newClient(), secret);
  await q("UPDATE admin_sessions SET expires_at = now() - interval '1 second'");
  const res = await client.get('/api/dashboard');
  expect(res.status).toBe(401);
  expect(res.error.code).toBe('SESSION_EXPIRED');
});

test('a deactivated admin is signed out, cannot sign in and gets no reset email', async ({ newClient }) => {
  const client = await signIn(await newClient(), secret);
  await q('UPDATE admins SET is_active = false WHERE lower(email) = $1', [ADMIN.email]);
  expect((await client.get('/api/clinics')).status, 'live session ended').toBe(401);

  const res = await login(await newClient());
  expect(res.status).toBe(401);
  expect(res.error.code, 'same generic answer as a wrong password').toBe('INVALID_CREDENTIALS');

  const outbox = watchOutbox();
  expect((await (await newClient()).post('/api/auth/forgot', { email: ADMIN.email })).json).toEqual({ ok: true });
  expect(outbox.to(ADMIN.email)).toHaveLength(0);
});
