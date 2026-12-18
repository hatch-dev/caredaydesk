// "Lost your device?": npm run admin:reset-2fa clears 2FA so the admin enrols again at next sign-in.
import { execFileSync } from 'node:child_process';
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { ADMIN, SERVER_DIR, SERVER_ENV } from '../support/env.js';
import { adminRow, auditCount, one, resetAuthState } from '../support/db.js';
import { enrollAdmin, login, signIn } from '../support/flows.js';
import { freshCode, timeStep, totpAt } from '../support/totp.js';

freshApiServerPerFile();

test('admin:reset-2fa forces re-enrolment, ends sessions and voids old codes', async ({ newClient }) => {
  await resetAuthState();
  const old = await enrollAdmin();
  const live = await signIn(await newClient(), old.secret);
  const since = new Date();

  const out = execFileSync(process.execPath, ['scripts/reset-2fa.js', '--email', ADMIN.email], { cwd: SERVER_DIR, env: SERVER_ENV }).toString();
  expect(out).toContain(`Two-step verification reset for ${ADMIN.email}`);

  const admin = await adminRow();
  expect(admin.totp_enabled).toBe(false);
  expect(admin.totp_secret_enc).toBeNull();
  expect((await one('SELECT count(*)::int AS n FROM admin_backup_codes')).n).toBe(0);
  expect((await live.get('/api/clinics')).status, 'existing session ended').toBe(401);
  expect(await auditCount('auth.mfa_reset', since)).toBe(1);

  const client = await newClient();
  expect((await login(client)).json.next).toBe('mfa_setup');
  const newSecret = (await client.get('/api/auth/mfa/setup')).json.secret.replace(/\s/g, '');
  expect(newSecret).not.toBe(old.secret);
  expect((await client.post('/api/auth/mfa/setup', { code: totpAt(old.secret, timeStep()) })).status, 'old device code').toBe(401);
  const enrolled = await client.post('/api/auth/mfa/setup', { code: await freshCode(newSecret) });
  expect(enrolled.status).toBe(200);
  expect(enrolled.json.backupCodes).toHaveLength(10);

  const other = await newClient();
  await login(other);
  expect((await other.post('/api/auth/mfa/verify', { backupCode: old.backupCodes[1] })).status, 'old backup code').toBe(401);
});
