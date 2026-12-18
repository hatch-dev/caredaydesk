// Two-step verification under parallel requests: the attempt limit and one-time codes must hold
// even when many requests for the same sign-in arrive at the same moment.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { auditCount, q, resetAuthState, sessionCount } from '../support/db.js';
import { enrollAdmin, login } from '../support/flows.js';
import { freshCode, wrongCode } from '../support/totp.js';

freshApiServerPerFile();

let secret;
let backupCodes;
test.beforeAll(async () => {
  await resetAuthState();
  ({ secret, backupCodes } = await enrollAdmin());
});
test.beforeEach(async () => {
  await resetAuthState();
});

const tally = (results) => results.map((r) => r.error?.code ?? 'OK').reduce((m, c) => ((m[c] = (m[c] || 0) + 1), m), {});

test('20 parallel wrong codes: at most 4 "wrong code" answers, then the sign-in ends', async ({ newClient }) => {
  const since = new Date();
  const client = await newClient();
  await login(client);
  const results = await Promise.all(Array.from({ length: 20 }, () => client.post('/api/auth/mfa/verify', { code: wrongCode(secret) })));
  const counts = tally(results);
  test.info().annotations.push({ type: 'burst', description: JSON.stringify(counts) });
  expect(counts.OK ?? 0).toBe(0);
  expect(counts.INVALID_CODE ?? 0).toBeLessThanOrEqual(4);
  expect(await sessionCount()).toBe(0);
  expect(await auditCount('auth.mfa_too_many_attempts', since), 'logged once').toBe(1);
});

test('once the 5 tries are used, not even the right code is checked', async ({ newClient }) => {
  const client = await newClient();
  await login(client);
  await q('UPDATE admin_sessions SET mfa_failures = 5'); // tries used up, row not yet cleaned up
  const code = await freshCode(secret);
  const results = await Promise.all(Array.from({ length: 10 }, () => client.post('/api/auth/mfa/verify', { code })));
  expect(tally(results).OK ?? 0).toBe(0);
});

test('10 parallel right codes on the last try: at most one sign-in, and it is not undone', async ({ newClient }) => {
  const client = await newClient();
  await login(client);
  await q('UPDATE admin_sessions SET mfa_failures = 4');
  const code = await freshCode(secret);
  const results = await Promise.all(Array.from({ length: 10 }, () => client.post('/api/auth/mfa/verify', { code })));
  const ok = tally(results).OK ?? 0;
  test.info().annotations.push({ type: 'burst', description: JSON.stringify(tally(results)) });
  expect(ok).toBeLessThanOrEqual(1);
  if (ok === 1) expect((await client.get('/api/clinics')).status, 'the winning session survives').toBe(200);
});

test('one authenticator code used on two sign-ins at the same moment works once', async ({ newClient }) => {
  const [a, b] = [await newClient(), await newClient()];
  await login(a);
  await login(b);
  const code = await freshCode(secret);
  const results = await Promise.all([a, b].map((c) => c.post('/api/auth/mfa/verify', { code })));
  expect(results.filter((r) => r.status === 200)).toHaveLength(1);
});

test('one backup code used on two sign-ins at the same moment works once', async ({ newClient }) => {
  const [a, b] = [await newClient(), await newClient()];
  await login(a);
  await login(b);
  const results = await Promise.all([a, b].map((c) => c.post('/api/auth/mfa/verify', { backupCode: backupCodes[0] })));
  expect(results.filter((r) => r.status === 200)).toHaveLength(1);
});
