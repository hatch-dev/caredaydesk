// S01 lockout: 5 failed tries lock an email for 30 minutes and alert the security team.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { ADMIN, SECURITY_ALERT_EMAIL } from '../support/env.js';
import { one, q, resetAuthState } from '../support/db.js';
import { login, watchOutbox } from '../support/flows.js';

freshApiServerPerFile();

test.beforeEach(async () => {
  await resetAuthState();
});

const throttleRow = () => one('SELECT * FROM login_throttle WHERE email = $1', [ADMIN.email]);

test('5 wrong passwords lock the account; the right password is refused while locked', async ({ newClient }) => {
  const outbox = watchOutbox();
  const client = await newClient();
  const answers = [];
  for (let i = 0; i < 5; i++) {
    const res = await login(client, { password: `wrong-${i}-aaaaaaa` });
    answers.push(res.status === 401 ? res.error.triesLeft : res.error.code);
  }
  expect(answers, 'tries left count down, then locked').toEqual([4, 3, 2, 1, 'LOCKED']);

  const locked = await login(client);
  expect(locked.status).toBe(423);
  expect(locked.error.lockedUntil).toBeTruthy();
  expect(locked.setCookie).toBeUndefined();

  const minutesLeft = (new Date((await throttleRow()).locked_until) - Date.now()) / 60_000;
  expect(minutesLeft).toBeGreaterThan(29);
  expect(minutesLeft).toBeLessThanOrEqual(30);

  const alerts = outbox.to(SECURITY_ALERT_EMAIL);
  expect(alerts, 'security alert email sent').toHaveLength(1);
  expect(alerts[0]).toContain(ADMIN.email);
});

test('emails that do not exist lock the same way (no enumeration through lockout)', async ({ newClient }) => {
  const client = await newClient();
  let last;
  for (let i = 0; i < 5; i++) last = await login(client, { email: 'ghost-lock@example.test', password: `wrong-${i}-aaaaaaa` });
  expect(last.status).toBe(423);
  expect(last.error.code).toBe('LOCKED');
});

test('once the lock expires the right password works again', async ({ newClient }) => {
  await q(
    "INSERT INTO login_throttle (email, failed_count, locked_until) VALUES ($1, 0, now() - interval '1 second')",
    [ADMIN.email],
  );
  const res = await login(await newClient());
  expect(res.status).toBe(200);
});

test('failed tries are forgotten after 30 quiet minutes', async ({ newClient }) => {
  await q("INSERT INTO login_throttle (email, failed_count, updated_at) VALUES ($1, 4, now() - interval '31 minutes')", [ADMIN.email]);
  const res = await login(await newClient(), { password: 'wrong-zzzzzzzz' });
  expect(res.status).toBe(401);
  expect(res.error.triesLeft, 'counting starts again').toBe(4);
});

test('20 parallel wrong passwords get at most 5 password checks, then the account is locked', async ({ newClient }) => {
  const client = await newClient();
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) => login(client, { password: `parallel-${i}-xxxxx` })),
  );
  const wrongPassword = results.filter((r) => r.status === 401).length;
  const locked = results.filter((r) => r.status === 423).length;
  test.info().annotations.push({ type: 'burst', description: `${wrongPassword} x 401, ${locked} x 423` });
  expect(wrongPassword, 'only tries 1-4 answer "wrong password"; the 5th locks').toBeLessThanOrEqual(4);
  expect(locked).toBe(20 - wrongPassword);
  expect((await throttleRow()).locked_until).not.toBeNull();
});
