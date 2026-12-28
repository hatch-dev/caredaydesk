// Where the e2e tests run: their own PostgreSQL database and their own ports, so a dev setup is never touched.
//
//   E2E_DATABASE_URL   database to use. Default: DATABASE_URL from server/.env with the name swapped to caredaydesk_e2e.
//                      The name must end in _e2e or _test, because the tests wipe the auth tables.
//   E2E_API_PORT       API server port (default 4101)
//   E2E_WEB_PORT       Vite dev server port (default 5180)
//   E2E_CLAMD_PORT     port of the stand-in virus scanner the documents tests start (default: API port + 1000)
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SERVER_DIR = path.join(ROOT, 'server');
export const CLIENT_DIR = path.join(ROOT, 'client');

function devDatabaseUrl() {
  const file = path.join(SERVER_DIR, '.env');
  if (!fs.existsSync(file)) return null;
  return parseEnv(fs.readFileSync(file, 'utf8')).DATABASE_URL || null;
}

function resolveDatabaseUrl() {
  if (process.env.E2E_DATABASE_URL) return process.env.E2E_DATABASE_URL;
  const dev = devDatabaseUrl();
  if (!dev) throw new Error('Set E2E_DATABASE_URL, or DATABASE_URL in server/.env, so the e2e tests know which PostgreSQL server to use.');
  const url = new URL(dev);
  url.pathname = '/caredaydesk_e2e';
  return url.toString();
}

const databaseUrl = resolveDatabaseUrl();
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/(_e2e|_test)$/.test(databaseName)) {
  throw new Error(`Refusing to run e2e tests against "${databaseName}": the name must end in _e2e or _test, because the tests wipe auth tables.`);
}

const apiPort = Number(process.env.E2E_API_PORT || 4101);
const webPort = Number(process.env.E2E_WEB_PORT || 5180);
const clamdPort = Number(process.env.E2E_CLAMD_PORT || apiPort + 1000);
// Test emails, apart from a dev setup's and from another run at the same time (each run has its own database).
export const OUTBOX_DIR = path.join(SERVER_DIR, '.outbox', databaseName);

export const E2E = {
  databaseUrl,
  databaseName,
  apiPort,
  webPort,
  clamdPort,
  // Patient documents and the backup status the tests write, apart from a dev setup's.
  documentsDir: path.join(SERVER_DIR, 'storage', `documents-${databaseName}`),
  backupStatusFile: path.join(ROOT, 'e2e', 'test-results', `backup-${apiPort}`, 'status.json'),
  apiUrl: `http://127.0.0.1:${apiPort}`,
  webUrl: `http://localhost:${webPort}`,
};

/** The platform admin every test signs in as. Created by global setup; password and 2FA are reset by the tests. */
export const ADMIN = { email: 'qa.admin@example.test', name: 'QA Admin', password: 'Correct-Horse-Battery-9' };
export const SECURITY_ALERT_EMAIL = 'security@example.test';

/** Environment for the API server and the server CLI scripts. Overrides whatever server/.env says. */
export const SERVER_ENV = {
  ...process.env,
  NODE_ENV: 'development',
  DATABASE_URL: E2E.databaseUrl,
  PORT: String(E2E.apiPort),
  ADMIN_APP_URL: E2E.webUrl,
  CLINIC_APP_URL: E2E.webUrl,
  ROOT_DOMAIN: '', // as when running locally: clinics are at CLINIC_APP_URL/clinic/<slug>
  SECURITY_ALERT_EMAIL,
  SMTP_HOST: '', // emails go to OUTBOX_DIR, where the tests read reset links
  OUTBOX_DIR,
  SMS_PROVIDER: 'dev-log',
  WHATSAPP_PROVIDER: 'dev-log',
  MESSAGE_SCHEDULER: 'off', // the tests send due reminders on demand (POST messages/run-due)
  LIVE_BEAT_MS: '2000',
  QUIET_HOURS: 'off', // the default quiet hours don't hold messages back (the tests run at any hour)
  TASK_SCHEDULER: 'off', // the tests run task reminders and recurring tasks on demand (POST tasks/run-due)
  SEAT_LIMITS: 'on', // the staff tests check the plan's seat limits; seat-limits-off.spec.js turns them off
  DOCUMENTS_DIR: E2E.documentsDir,
  DOCUMENT_MAX_MB: '2',
  CLAMD_HOST: '127.0.0.1', // the documents tests start a stand-in clamd here; elsewhere uploads aren't tried
  CLAMD_PORT: String(E2E.clamdPort),
  BACKUP_STATUS_FILE: E2E.backupStatusFile,
};
