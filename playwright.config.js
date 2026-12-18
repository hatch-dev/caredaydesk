// End-to-end tests for the admin auth flow (S01 sign-in, S02 two-step verification, password reset).
// They run against their own database (caredaydesk_e2e by default, never the dev one): see e2e/support/env.js.
import { defineConfig, devices } from '@playwright/test';
import { CLIENT_DIR, E2E } from './e2e/support/env.js';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.js',
  // One worker, one test at a time: every test shares the e2e database and resets auth tables.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  outputDir: './e2e/test-results',
  reporter: [['list'], ['html', { outputFolder: './e2e/report', open: 'never' }]],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      // HTTP-level tests against the API (no browser).
      name: 'api',
      testDir: './e2e/api',
    },
    {
      // The React admin panel in a real browser. Uses the installed Google Chrome by default;
      // set E2E_BROWSER_CHANNEL=chromium after `npx playwright install chromium` (e.g. in CI).
      name: 'ui',
      testDir: './e2e/ui',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.E2E_BROWSER_CHANNEL || 'chrome',
        baseURL: E2E.webUrl,
        viewport: { width: 1280, height: 860 },
      },
    },
  ],
  // The Vite dev server for the UI project. It proxies /api to the e2e API server, which the
  // tests start and restart themselves (see e2e/support/fixtures.js). --bypass-lock: Vite 8 refuses a
  // second dev server for the same project, but this one has its own port and runs fine beside `npm run dev`.
  webServer: {
    command: `npx vite --port ${E2E.webPort} --strictPort --host localhost --bypass-lock`,
    cwd: CLIENT_DIR,
    url: E2E.webUrl,
    env: { API_URL: E2E.apiUrl },
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore',
  },
});
