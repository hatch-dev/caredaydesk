// A clinic's sign-in limit (100 attempts per 15 minutes per IP) counts attempts only: every page load asks whether the
// person is signed in, and a whole clinic shares one address, so those checks must not use the attempts up.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';

freshApiServerPerFile();

const C = { name: 'QA Limits Dental', slug: 'qa-e2e-limits', ownerEmail: 'qa-limits-owner@example.test' };
test.afterAll(() => removeClinics([C.slug]));

test('150 session checks leave sign-in working; the 101st sign-in attempt is refused', async ({ newClient }) => {
  await resetAuthState();
  await removeClinics([C.slug]);
  const { secret } = await enrollAdmin();
  const admin = await signIn(await newClient(), secret);
  await clinicWithOwner(admin.ctx, C);

  const client = await newClient();
  const at = `/api/clinic/${C.slug}/auth`;
  for (let i = 0; i < 150; i += 1) expect((await client.get(`${at}/session`)).status, `check ${i + 1}`).toBe(200);
  // Different emails, so the lockout of one account doesn't come first. An unknown email is refused, not limited.
  const attempt = (i) => client.post(`${at}/login`, { email: `qa-nobody-${i}@example.test`, password: 'Not-The-Password-1' });
  expect((await attempt(0)).status).not.toBe(429);
  for (let i = 1; i < 100; i += 10) await Promise.all(Array.from({ length: Math.min(10, 100 - i) }, (_, k) => attempt(i + k)));
  const blocked = await attempt(100);
  expect(blocked.status).toBe(429);
  expect(blocked.error.code).toBe('RATE_LIMITED');
  expect((await client.get(`${at}/session`)).status, 'people already signed in keep working').toBe(200);
});
