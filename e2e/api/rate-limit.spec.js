// /api/auth/* allows 100 requests per 15 minutes per IP. The clinic app and the patient portal have limits of their own,
// so a clinic's staff sharing one address don't use up the general one. This file starts with a fresh API process.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';

freshApiServerPerFile();

test('the 101st auth request in 15 minutes is refused', async ({ newClient }) => {
  const client = await newClient();
  for (let i = 1; i <= 100; i++) {
    const res = await client.get('/api/auth/session');
    expect(res.status, `request ${i}`).toBe(200);
  }
  const blocked = await client.get('/api/auth/session');
  expect(blocked.status).toBe(429);
  expect(blocked.error.code).toBe('RATE_LIMITED');
  expect(blocked.headers['ratelimit-policy'] ?? blocked.headers.ratelimit, 'RateLimit headers').toBeTruthy();
  expect((await client.get('/api/health')).status, 'other endpoints unaffected').toBe(200);
});

test('a busy clinic behind one address keeps working: its pages and the portal don’t use up the general limit', async ({ newClient }) => {
  const client = await newClient();
  const many = async (n, path) => {
    const seen = new Set();
    for (let i = 0; i < n; i += 50) {
      for (const r of await Promise.all(Array.from({ length: 50 }, () => client.get(path)))) seen.add(r.status);
    }
    return [...seen];
  };
  // More than the general 1000. There is no such clinic, so each answer is a plain 404, not a 429.
  expect(await many(1100, '/api/clinic/qa-no-such-clinic/info')).toEqual([404]);
  expect(await many(1100, '/api/portal/countries')).toEqual([200]);
  expect((await client.get('/api/geo/IN/states')).status, 'the general limit is untouched').toBe(200);
});
