// /api/auth/* allows 100 requests per 15 minutes per IP. This file starts with a fresh API process.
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
