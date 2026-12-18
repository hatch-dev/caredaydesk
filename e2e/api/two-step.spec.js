// S02 two-step verification: first-time enrolment, authenticator codes, backup codes, sign-out.
// Serial: the first test enrols the authenticator whose key the later tests use.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { ADMIN } from '../support/env.js';
import { adminRow, clearTwoStep, one, q, resetAuthState, sessionCount, sha256 } from '../support/db.js';
import { login, signIn } from '../support/flows.js';
import { freshCode, timeStep, totpAt, wrongCode } from '../support/totp.js';

test.describe.configure({ mode: 'serial' });
freshApiServerPerFile();

let secret;
let backupCodes;

test.beforeAll(async () => {
  await resetAuthState();
  await clearTwoStep();
});

test.beforeEach(async () => {
  await resetAuthState();
});

test('first sign-in: enrol an authenticator app and receive 10 backup codes', async ({ newClient }) => {
  const client = await newClient();
  expect((await login(client)).json.next).toBe('mfa_setup');

  await test.step('QR code and manual key, stable across reloads and encrypted at rest', async () => {
    const setup = await client.get('/api/auth/mfa/setup');
    expect(setup.status).toBe(200);
    expect(setup.json.qr).toMatch(/^data:image\/png;base64,/);
    expect(setup.json.secret, 'key shown in groups of 4').toMatch(/^([A-Z2-7]{4} )*[A-Z2-7]{1,4}$/);
    secret = setup.json.secret.replace(/\s/g, '');
    expect(secret, '160-bit secret').toHaveLength(32);
    expect((await client.get('/api/auth/mfa/setup')).json.secret.replace(/\s/g, ''), 'same key after reload').toBe(secret);
    const { pending_totp_secret_enc: stored } = await one('SELECT pending_totp_secret_enc FROM admin_sessions');
    expect(stored).toBeTruthy();
    expect(stored).not.toContain(secret);
  });

  await test.step('bad codes are refused and counted', async () => {
    expect((await client.post('/api/auth/mfa/setup', { code: '12345' })).status, '5 digits').toBe(422);
    const wrong = await client.post('/api/auth/mfa/setup', { code: wrongCode(secret) });
    expect(wrong.status).toBe(401);
    expect(wrong.error.code).toBe('INVALID_CODE');
    expect((await one('SELECT mfa_failures FROM admin_sessions')).mfa_failures).toBe(1);
  });

  await test.step('the right code turns 2FA on and signs in', async () => {
    const done = await client.post('/api/auth/mfa/setup', { code: await freshCode(secret) });
    expect(done.status).toBe(200);
    expect(done.json.admin.email).toBe(ADMIN.email);
    backupCodes = done.json.backupCodes;
    expect(backupCodes).toHaveLength(10);
    expect(new Set(backupCodes).size, 'unique').toBe(10);
    for (const c of backupCodes) expect(c).toMatch(/^[0-9a-f]{5}-[0-9a-f]{5}$/);
  });

  await test.step('stored safely: secret encrypted, backup codes hashed, step counter kept', async () => {
    const admin = await adminRow();
    expect(admin.totp_enabled).toBe(true);
    expect(admin.totp_secret_enc).not.toContain(secret);
    expect(admin.totp_last_counter, 'used time step remembered (replay protection)').not.toBeNull();
    expect(admin.last_login_at).not.toBeNull();
    const hashes = await q('SELECT code_hash FROM admin_backup_codes WHERE admin_id = $1', [admin.id]);
    expect(hashes).toHaveLength(10);
    for (const { code_hash } of hashes) for (const c of backupCodes) expect(code_hash).not.toContain(c.replace('-', ''));
  });

  await test.step('session is now active for 12 hours', async () => {
    const s = await one('SELECT * FROM admin_sessions');
    expect(s.stage).toBe('active');
    expect(s.pending_totp_secret_enc).toBeNull();
    expect(s.mfa_failures).toBe(0);
    expect((s.expires_at - Date.now()) / 3_600_000).toBeCloseTo(12, 1);
  });
});

test('an active session reaches the admin API and exposes no secrets', async ({ newClient }) => {
  const client = await signIn(await newClient(), secret);
  const session = await client.get('/api/auth/session');
  expect(session.json.stage).toBe('active');
  expect(Object.keys(session.json.admin).sort()).toEqual(['email', 'id', 'name', 'role']);
  expect((await client.get('/api/clinics')).status).toBe(200);
  expect((await client.get('/api/auth/mfa/setup')).status, 'enrolment endpoint closed once active').toBe(401);
});

test('sign-out ends the session on the server and clears the cookie', async ({ newClient }) => {
  const client = await signIn(await newClient(), secret);
  const oldCookie = await client.cookie();
  const res = await client.post('/api/auth/logout');
  expect(res.json).toEqual({ ok: true });
  expect(res.setCookie).toMatch(/^cdd_admin=;/);
  expect(res.setCookie).toMatch(/expires=Thu, 01 Jan 1970/i);
  expect(await sessionCount()).toBe(0);
  const replay = await newClient({ cookie: oldCookie });
  expect((await replay.get('/api/clinics')).status, 'old cookie value is dead').toBe(401);
});

test('returning sign-in asks for a code and refuses a reused one', async ({ newClient }) => {
  const client = await newClient();
  expect((await login(client)).json.next).toBe('mfa');
  expect((await client.get('/api/auth/session')).json.mfaEnrolled).toBe(true);

  // Use a code, sign out, and try the very same code again while it is still inside the drift window.
  const used = await freshCode(secret);
  expect((await client.post('/api/auth/mfa/verify', { code: used })).status).toBe(200);
  const usedStep = Number((await adminRow()).totp_last_counter);
  expect(usedStep, 'still inside the drift window, so only replay protection can refuse it').toBeGreaterThanOrEqual(timeStep() - 1);
  expect(totpAt(secret, usedStep)).toBe(used);
  await client.post('/api/auth/logout');
  await login(client);
  const replay = await client.post('/api/auth/mfa/verify', { code: used });
  expect(replay.status, 'reused code').toBe(401);
  expect(replay.error.code).toBe('INVALID_CODE');

  const ok = await client.post('/api/auth/mfa/verify', { code: await freshCode(secret) });
  expect(ok.status).toBe(200);
  expect(ok.json.admin.email).toBe(ADMIN.email);
  expect(ok.json.backupCodesLeft).toBeUndefined();
  expect((await client.get('/api/dashboard')).status).toBe(200);
});

test('signing in again from the same browser replaces the old session', async ({ newClient }) => {
  const client = await signIn(await newClient(), secret);
  const before = await client.cookie();
  expect((await login(client)).status).toBe(200);
  const after = await client.cookie();
  expect(after).not.toBe(before);
  const rows = await q('SELECT token_hash FROM admin_sessions');
  expect(rows.map((r) => r.token_hash)).toEqual([sha256(after)]);
});

test('a backup code signs in once', async ({ newClient }) => {
  const client = await newClient();
  await login(client);
  const ok = await client.post('/api/auth/mfa/verify', { backupCode: backupCodes[0].toUpperCase().replace('-', ' ') });
  expect(ok.status, 'case and separator do not matter').toBe(200);
  expect(ok.json.backupCodesLeft).toBe(9);
  await client.post('/api/auth/logout');

  await login(client);
  const reuse = await client.post('/api/auth/mfa/verify', { backupCode: backupCodes[0] });
  expect(reuse.status).toBe(401);
  expect(reuse.error.message).toMatch(/already used/);
  expect((await client.post('/api/auth/mfa/verify', { backupCode: 'zzzzz-zzzzz' })).status).toBe(401);
  expect((await client.post('/api/auth/mfa/verify', {})).status).toBe(422);
});

test('five wrong codes end the pending sign-in', async ({ newClient }) => {
  const client = await newClient();
  await login(client);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await client.post('/api/auth/mfa/verify', { code: wrongCode(secret) })).error.code);
  expect(codes).toEqual(['INVALID_CODE', 'INVALID_CODE', 'INVALID_CODE', 'INVALID_CODE', 'TOO_MANY_ATTEMPTS']);
  expect(await sessionCount()).toBe(0);
  const after = await client.post('/api/auth/mfa/verify', { code: await freshCode(secret) });
  expect(after.status, 'even the right code is refused now').toBe(401);
  expect(after.error.code).toBe('UNAUTHENTICATED');
});
