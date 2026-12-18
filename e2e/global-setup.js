// Runs once before all tests: creates the e2e database if needed, applies migrations, ensures the test admin exists.
import { execFileSync } from 'node:child_process';
import { ADMIN, E2E, SERVER_DIR, SERVER_ENV } from './support/env.js';

const runServerScript = (args) => execFileSync(process.execPath, args, { cwd: SERVER_DIR, env: SERVER_ENV, stdio: 'pipe' }).toString();

export default async function globalSetup() {
  console.log(`[e2e] database ${E2E.databaseName}, API ${E2E.apiUrl}, web ${E2E.webUrl}`);
  runServerScript(['src/migrate.js']);
  runServerScript(['scripts/create-admin.js', '--email', ADMIN.email, '--name', ADMIN.name, '--password', ADMIN.password]);
}
