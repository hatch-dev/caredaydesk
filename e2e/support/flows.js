// Multi-step helpers shared by the specs: password step, 2FA enrolment, full sign-in, dev outbox.
import fs from 'node:fs';
import path from 'node:path';
import { ADMIN, E2E, OUTBOX_DIR } from './env.js';
import { AdminClient } from './client.js';
import { clearTwoStep } from './db.js';
import { freshCode } from './totp.js';

export const login = (client, { email = ADMIN.email, password = ADMIN.password } = {}) =>
  client.post('/api/auth/login', { email, password });

function expectStatus(res, status, step) {
  if (res.status !== status) throw new Error(`${step}: expected ${status}, got ${res.status} ${JSON.stringify(res.json)}`);
}

/**
 * Sets up two-step verification for the test admin from scratch, through the API, and signs out again.
 * Uses its own client, so it also works in beforeAll hooks (which cannot use the newClient fixture).
 * @returns {Promise<{ secret: string, backupCodes: string[] }>}
 */
export async function enrollAdmin() {
  await clearTwoStep();
  const client = await AdminClient.create(E2E.apiUrl);
  try {
    expectStatus(await login(client), 200, 'login');
    const setup = await client.get('/api/auth/mfa/setup');
    expectStatus(setup, 200, 'GET /mfa/setup');
    const secret = setup.json.secret.replace(/\s/g, '');
    const done = await client.post('/api/auth/mfa/setup', { code: await freshCode(secret) });
    expectStatus(done, 200, 'POST /mfa/setup');
    await client.post('/api/auth/logout');
    return { secret, backupCodes: done.json.backupCodes };
  } finally {
    await client.dispose();
  }
}

/** Password + authenticator code. Returns the client, now holding an active session. */
export async function signIn(client, secret, { password = ADMIN.password } = {}) {
  expectStatus(await login(client, { password }), 200, 'login');
  expectStatus(await client.post('/api/auth/mfa/verify', { code: await freshCode(secret) }), 200, 'mfa/verify');
  return client;
}

/** Signs the test admin in through a browser page's own request context, so the page gets the session cookie. */
export async function signInPage(page, secret) {
  const headers = { 'X-Requested-With': 'caredaydesk' };
  const loginRes = await page.request.post('/api/auth/login', { headers, data: { email: ADMIN.email, password: ADMIN.password } });
  if (!loginRes.ok()) throw new Error(`login: ${loginRes.status()} ${await loginRes.text()}`);
  const verifyRes = await page.request.post('/api/auth/mfa/verify', { headers, data: { code: await freshCode(secret) } });
  if (!verifyRes.ok()) throw new Error(`mfa/verify: ${verifyRes.status()} ${await verifyRes.text()}`);
}

// ---------------------------------------------------------------- dev outbox (server/.outbox)
const outboxFiles = () => (fs.existsSync(OUTBOX_DIR) ? fs.readdirSync(OUTBOX_DIR) : []);
const fileTag = (to) => to.replace(/[^a-z0-9@.+-]/gi, '_');

/** Remembers what is in the outbox now, so a test can find only the messages it caused. */
export function watchOutbox() {
  const before = new Set(outboxFiles());
  return {
    /** Messages written since watchOutbox() to this address, oldest first. */
    to(address) {
      return outboxFiles()
        .filter((f) => !before.has(f) && f.includes(fileTag(address)))
        .sort()
        .map((f) => fs.readFileSync(path.join(OUTBOX_DIR, f), 'utf8'));
    },
  };
}

export const resetLinkIn = (message) => message.match(/https?:\/\/\S+\/reset-password\/[A-Za-z0-9_-]+/)?.[0] ?? null;
export const resetTokenIn = (message) => resetLinkIn(message)?.split('/').pop() ?? null;

/** Deletes outbox files addressed to *@example.test (only test traffic uses that domain). */
export function cleanTestOutbox() {
  for (const f of outboxFiles()) if (f.includes('example.test')) fs.rmSync(path.join(OUTBOX_DIR, f), { force: true });
}
