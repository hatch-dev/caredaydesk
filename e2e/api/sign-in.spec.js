// S01 admin sign-in: email + password step, before two-step verification.
import crypto from 'node:crypto';
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { ADMIN, E2E } from '../support/env.js';
import { clearTwoStep, hashPassword, one, q, resetAuthState, sha256 } from '../support/db.js';
import { login } from '../support/flows.js';

freshApiServerPerFile();

test.beforeEach(async () => {
  await resetAuthState();
  await clearTwoStep();
});

test('health endpoint answers and sends security headers', async ({ newClient }) => {
  const res = await (await newClient()).get('/api/health');
  expect(res.status).toBe(200);
  expect(res.json).toEqual({ ok: true });
  expect(res.headers['x-powered-by'], 'X-Powered-By hidden').toBeUndefined();
  expect(res.headers['x-content-type-options']).toBe('nosniff');
  expect(res.headers['content-security-policy'], 'helmet CSP').toBeTruthy();
});

test('without a cookie there is no session', async ({ newClient }) => {
  const res = await (await newClient()).get('/api/auth/session');
  expect(res.json).toEqual({ stage: 'none', expired: false });
});

test('admin API refuses requests without a session', async ({ newClient }) => {
  const client = await newClient();
  for (const path of ['/api/clinics', '/api/dashboard', '/api/plans']) {
    const res = await client.get(path);
    expect(res.status, path).toBe(401);
    expect(res.error.code, path).toBe('UNAUTHENTICATED');
  }
});

test('state-changing requests without the CSRF header are blocked', async ({ newClient }) => {
  const client = await newClient();
  const res = await client.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password }, { csrf: false });
  expect(res.status).toBe(403);
  expect(res.error.code).toBe('CSRF');
  expect(res.setCookie, 'no session cookie issued').toBeUndefined();
  expect((await client.post('/api/auth/logout', {}, { csrf: false })).status, 'logout too').toBe(403);
});

test('malformed input is rejected with field errors', async ({ newClient }) => {
  const client = await newClient();
  const broken = await client.req('POST', '/api/auth/login', { raw: '{"email":' });
  expect(broken.status).toBe(400);
  expect(broken.error.code).toBe('BAD_JSON');

  const badEmail = await client.post('/api/auth/login', { email: 'not-an-email', password: 'x' });
  expect(badEmail.status).toBe(422);
  expect(badEmail.error.fields.email).toBeTruthy();

  const noPassword = await client.post('/api/auth/login', { email: ADMIN.email });
  expect(noPassword.status).toBe(422);
  expect(noPassword.error.fields.password).toBeTruthy();

  const huge = await client.post('/api/auth/login', { email: ADMIN.email, password: 'x'.repeat(5000) });
  expect(huge.status, 'over-long password rejected before hashing').toBe(422);
});

test('wrong password: generic 401 with tries left and no cookie', async ({ newClient }) => {
  const res = await login(await newClient(), { password: 'wrong-password-123' });
  expect(res.status).toBe(401);
  expect(res.error.code).toBe('INVALID_CREDENTIALS');
  expect(res.error.triesLeft).toBe(4);
  expect(res.error.message).toBe('Email or password is incorrect. 4 tries left.');
  expect(res.setCookie).toBeUndefined();
});

test('unknown email gets exactly the same answer (no account enumeration)', async ({ newClient }) => {
  const client = await newClient();
  const known = await login(client, { password: 'wrong-password-123' });
  const unknown = await login(client, { email: 'nobody@example.test', password: 'wrong-password-123' });
  expect(unknown.status).toBe(known.status);
  expect(unknown.error).toEqual(known.error);
  const throttle = await one("SELECT failed_count FROM login_throttle WHERE email = 'nobody@example.test'");
  expect(throttle?.failed_count, 'failures counted for emails that do not exist too').toBe(1);
});

test('unknown and known emails take about the same time', async ({ newClient }) => {
  const client = await newClient();
  const known = [];
  const unknown = [];
  for (let i = 0; i < 3; i++) {
    known.push((await login(client, { password: `nope-${i}-xxxxxx` })).ms);
    unknown.push((await login(client, { email: `ghost${i}@example.test`, password: `nope-${i}-xxxxxx` })).ms);
  }
  const median = (a) => a.sort((x, y) => x - y)[1];
  const ratio = median(known) / median(unknown);
  test.info().annotations.push({ type: 'timing', description: `median known ${median(known).toFixed(0)} ms, unknown ${median(unknown).toFixed(0)} ms` });
  expect(ratio).toBeGreaterThan(0.5);
  expect(ratio).toBeLessThan(2);
});

test('correct password starts two-step setup with a hardened session cookie', async ({ newClient }) => {
  await q('INSERT INTO login_throttle (email, failed_count) VALUES ($1, 2)', [ADMIN.email]);
  const res = await login(await newClient(), { email: '  QA.Admin@Example.TEST ' });
  expect(res.status).toBe(200);
  expect(res.json).toEqual({ next: 'mfa_setup', email: ADMIN.email });

  const cookie = (res.setCookie ?? '').toLowerCase();
  expect(cookie).toContain('httponly');
  expect(cookie).toContain('samesite=strict');
  expect(cookie).toContain('path=/');
  expect(cookie, 'browser-session cookie').not.toMatch(/max-age|expires/);

  expect(await one('SELECT * FROM login_throttle WHERE email = $1', [ADMIN.email]), 'failed tries cleared').toBeUndefined();
});

test('password-only session is stored hashed, lasts 10 minutes and cannot reach the admin API', async ({ newClient }) => {
  const client = await newClient();
  await login(client);
  const token = await client.cookie();
  const rows = await q('SELECT * FROM admin_sessions');
  expect(rows).toHaveLength(1);
  expect(rows[0].token_hash, 'only a hash of the token is stored').toBe(sha256(token));
  expect(rows[0].stage).toBe('mfa_pending');
  const minutes = (rows[0].expires_at - rows[0].created_at) / 60_000;
  expect(minutes).toBeCloseTo(10, 0);

  const session = await client.get('/api/auth/session');
  expect(session.json).toEqual({ stage: 'mfa_pending', email: ADMIN.email, mfaEnrolled: false });
  expect((await client.get('/api/clinics')).status).toBe(401);
  const verify = await client.post('/api/auth/mfa/verify', { code: '123456' });
  expect(verify.status).toBe(409);
  expect(verify.error.code).toBe('NOT_ENROLLED');
});

test('clinic staff with valid credentials are pointed to their clinic sign-in', async ({ newClient }) => {
  const password = 'Clinic-Owner-Pass-123';
  await q("DELETE FROM clinics WHERE slug = 'qa-test-clinic'");
  const clinic = await one(
    `INSERT INTO clinics (slug, display_name, practice_type, phone, email, address_line, city, postal_code,
                          country, currency, timezone, language, date_format, data_region, status)
     VALUES ('qa-test-clinic', 'QA Clinic', 'clinic', '+10000000000', 'clinic@example.test', '1 Test St', 'Testville',
             '00000', 'IN', 'INR', 'Asia/Kolkata', 'en', 'DD/MM/YYYY', 'in', 'trial')
     RETURNING id`,
  );
  try {
    await q(
      `INSERT INTO clinic_users (clinic_id, name, email, role, password_hash, status)
       VALUES ($1, 'QA Owner', 'owner@example.test', 'owner', $2, 'active')`,
      [clinic.id, await hashPassword(password)],
    );
    const client = await newClient();
    const ok = await login(client, { email: 'owner@example.test', password });
    expect(ok.status).toBe(403);
    expect(ok.error.code).toBe('NOT_PLATFORM_STAFF');
    expect(ok.error.signInUrl).toBe(`${E2E.webUrl}/clinic/qa-test-clinic/sign-in`);
    expect(ok.setCookie, 'no admin session').toBeUndefined();
    const throttle = await one("SELECT failed_count FROM login_throttle WHERE email = 'owner@example.test'");
    expect(throttle?.failed_count ?? 0, 'correct clinic credentials do not use up a try').toBe(0);

    const wrong = await login(client, { email: 'owner@example.test', password: crypto.randomUUID() });
    expect(wrong.status).toBe(401);
    expect(wrong.error.code).toBe('INVALID_CREDENTIALS');
  } finally {
    await q('DELETE FROM clinics WHERE id = $1', [clinic.id]);
  }
});
