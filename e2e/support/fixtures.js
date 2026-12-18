// Playwright fixtures for the e2e suite.
//   apiServer  (worker) the real API process on the e2e database; restartable
//   newClient  (test)   makes AdminClients (separate cookie jars) for the API; disposed after the test
import { test as base, expect } from '@playwright/test';
import { ApiServer } from './api-server.js';
import { AdminClient } from './client.js';
import { cleanTestOutbox } from './flows.js';

export const test = base.extend({
  apiServer: [
    async ({}, use) => {
      const server = new ApiServer();
      await server.start();
      await use(server);
      await server.stop();
      cleanTestOutbox();
    },
    { scope: 'worker' },
  ],

  newClient: async ({ apiServer }, use) => {
    const made = [];
    await use(async (opts) => {
      const client = await AdminClient.create(apiServer.url, opts);
      made.push(client);
      return client;
    });
    await Promise.all(made.map((c) => c.dispose()));
  },
});

export { expect };

/**
 * Call at the top of each spec file. Each file gets a freshly started API process, so the auth
 * rate limit (100 requests / 15 min / IP, kept in memory) never carries over between files.
 */
export function freshApiServerPerFile() {
  test.beforeAll(async ({ apiServer }, testInfo) => {
    await apiServer.ensureFreshFor(testInfo.file);
  });
}
