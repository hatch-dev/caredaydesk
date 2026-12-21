// Every sign-in event is written to audit_log, with the IP and without secrets.
import { execFileSync } from 'node:child_process';
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { ADMIN, SERVER_DIR, SERVER_ENV } from '../support/env.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, login, resetTokenIn, signIn, watchOutbox } from '../support/flows.js';
import { wrongCode } from '../support/totp.js';

freshApiServerPerFile();

test('a full round of auth activity leaves the expected audit trail', async ({ newClient }) => {
  await resetAuthState();
  const since = new Date();
  const client = await newClient();

  await test.step('generate every kind of auth event', async () => {
    const { secret, backupCodes } = await enrollAdmin(); // password_ok, mfa_enrolled, sign_in(totp), sign_out
    await login(client, { password: 'wrong-password-123' }); // failed
    for (let i = 0; i < 5; i++) await login(client, { email: 'ghost-audit@example.test', password: `wrong-${i}-xxxx` }); // locked
    await signIn(client, secret); // sign_in(totp)
    await client.post('/api/auth/logout'); // sign_out
    await login(client);
    await client.post('/api/auth/mfa/verify', { backupCode: backupCodes[0] }); // sign_in(backup_code)
    await client.post('/api/auth/logout');
    await login(client);
    for (let i = 0; i < 5; i++) await client.post('/api/auth/mfa/verify', { code: wrongCode(secret) }); // mfa_too_many_attempts
    const outbox = watchOutbox();
    await client.post('/api/auth/forgot', { email: ADMIN.email }); // password_reset_requested
    await client.post('/api/auth/reset', { token: resetTokenIn(outbox.to(ADMIN.email)[0]), password: ADMIN.password }); // password_reset
    execFileSync(process.execPath, ['scripts/reset-2fa.js', '--email', ADMIN.email], { cwd: SERVER_DIR, env: SERVER_ENV }); // mfa_reset
  });

  const rows = await q('SELECT action, actor_type, meta, ip FROM audit_log WHERE created_at >= $1', [since]);
  const actions = new Set(rows.map((r) => r.action));
  for (const action of [
    'auth.failed', 'auth.locked', 'auth.password_ok', 'auth.mfa_enrolled', 'auth.sign_in', 'auth.sign_out',
    'auth.mfa_too_many_attempts', 'auth.mfa_failed', 'auth.password_reset_requested', 'auth.password_reset', 'auth.mfa_reset',
  ]) {
    expect(actions.has(action), action).toBe(true);
  }
  const methods = [...new Set(rows.filter((r) => r.action === 'auth.sign_in').map((r) => r.meta.method))].sort();
  expect(methods).toEqual(['backup_code', 'totp']);
  expect(rows.find((r) => r.action === 'auth.failed').ip, 'IP recorded').toBeTruthy();
  const everything = JSON.stringify(rows);
  expect(everything).not.toContain(ADMIN.password);
  expect(everything).not.toContain('wrong-password-123');
});

test('the audit trail is append-only: entries cannot be changed or removed', async () => {
  const [{ id }] = await q(`INSERT INTO audit_log (actor_type, action, meta) VALUES ('system', 'test.append_only', '{}') RETURNING id`);
  const refused = async (sql, params = []) => {
    const err = await q(sql, params).then(() => null, (e) => e);
    expect(err?.message ?? 'not refused', sql).toMatch(/append-only/);
  };
  await refused(`UPDATE audit_log SET action = 'test.changed' WHERE id = $1`, [id]);
  await refused('DELETE FROM audit_log WHERE id = $1', [id]);
  await refused('TRUNCATE audit_log');
});
