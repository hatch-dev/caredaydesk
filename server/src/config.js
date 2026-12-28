import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(SERVER_ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;
const isProd = env.NODE_ENV === 'production';

let appSecret = env.APP_SECRET || '';
if (appSecret.length < 32) {
  if (isProd) throw new Error('APP_SECRET must be set to a random string of at least 32 characters.');
  console.warn('[config] APP_SECRET is missing or short; using an insecure development secret.');
  appSecret = 'dev-only-insecure-secret-change-me-0123456789';
}

if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set. Copy server/.env.example to server/.env.');

// When the app is served under a sub-path of a shared domain (e.g. https://cloud.example.com/caredaydesk), BASE_PATH is
// that path ("/caredaydesk"). Empty means the app is at the root of its domain, as when running locally.
const basePath = (env.BASE_PATH || '').trim().replace(/\/+$/, '').replace(/^(?=[^/])/, '/');

export const config = {
  isProd,
  basePath,
  port: Number(env.PORT || 4000),
  databaseUrl: env.DATABASE_URL,
  appSecret,
  trustProxy: env.TRUST_PROXY === '1',
  adminAppUrl: (env.ADMIN_APP_URL || 'http://localhost:5173').replace(/\/$/, ''),
  clinicAppUrl: (env.CLINIC_APP_URL || 'http://localhost:5173').replace(/\/$/, ''),
  // Each clinic at <slug>.<ROOT_DOMAIN> once a domain is set up. Without one (running locally), clinics are reached at
  // CLINIC_APP_URL/clinic/<slug> and every address shown says so.
  rootDomain: (env.ROOT_DOMAIN || '').trim().replace(/^\.+|\/+$/g, ''),
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    secure: env.SMTP_SECURE === 'true',
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
  },
  mailFrom: env.MAIL_FROM || 'CareDayDesk <no-reply@caredaydesk.app>',
  securityAlertEmail: env.SECURITY_ALERT_EMAIL || '',
  smsProvider: env.SMS_PROVIDER || 'dev-log',
  whatsappProvider: env.WHATSAPP_PROVIDER || 'dev-log',
  // Sends reminders and follow-up messages every minute. MESSAGE_SCHEDULER=off stops it (the e2e tests run it on demand).
  messageScheduler: env.MESSAGE_SCHEDULER !== 'off',
  // How often an open notification stream is checked and kept alive (services/live.js).
  liveBeatMs: Number(env.LIVE_BEAT_MS) || 25_000,
  // QUIET_HOURS=off (the e2e tests, which run at any hour): messages about something that just happened aren't held by
  // the default quiet hours, only by ones a clinic set itself.
  quietHoursDefault: env.QUIET_HOURS !== 'off',
  // Recurring tasks, task reminders and overdue notices (services/taskSchedules.js).
  taskScheduler: env.TASK_SCHEDULER !== 'off',

  // Which specialty packs (src/data/specialty-packs.json) are used: "all", or only those a clinician has checked
  // ("checked", the default in production). The others use the general forms.
  specialtyPacks: env.SPECIALTY_PACKS || (isProd ? 'checked' : 'all'),

  // ADMIN_TWO_STEP=off lets platform admins sign in with their password alone (for a test server only). On by default.
  adminTwoStep: env.ADMIN_TWO_STEP !== 'off',
  // CLINIC_TWO_STEP=off: clinic staff sign in with their password alone, whatever their role says, and invites skip the
  // authenticator step (for a test server only). On by default.
  clinicTwoStep: env.CLINIC_TWO_STEP !== 'off',

  // SEAT_LIMITS=on caps practitioners and staff logins at the clinic's plan. Off for now: a clinic can add as many
  // practitioners and staff as it needs, and the clinic app shows no seat counts.
  seatLimits: env.SEAT_LIMITS === 'on',

  // Where development messages are written when there is no SMTP or SMS provider.
  outboxDir: path.resolve(SERVER_ROOT, env.OUTBOX_DIR || '.outbox'),

  // Patient documents, encrypted, outside the public uploads folder. Back this folder up with the database.
  documentsDir: path.resolve(SERVER_ROOT, env.DOCUMENTS_DIR || 'storage/documents'),
  // Largest document a clinic may upload, in MB.
  documentMaxMb: Number(env.DOCUMENT_MAX_MB || 10),
  // ClamAV daemon that checks every uploaded document. Unset: documents are stored unchecked (System health says so).
  clamd: env.CLAMD_HOST ? { host: env.CLAMD_HOST, port: Number(env.CLAMD_PORT || 3310) } : null,
  // Written by deploy/backup.sh after each backup; System health reads it.
  backupStatusFile: env.BACKUP_STATUS_FILE || '',

  // Admin panel security rules (S01 / S02)
  sessionIdleMinutes: 15,
  sessionMaxHours: 12,
  pendingMfaMinutes: 10,
  maxLoginFailures: 5,
  lockMinutes: 15,
  // PA-03: 5 wrong admin passwords lock the email for 15 minutes (clinic sign-in: lockMinutes).
  adminLockMinutes: 15,
  maxMfaFailures: 5,
  // 5 wrong 2-step codes lock the admin account for this long (S02).
  mfaLockMinutes: 15,
  inviteValidDays: 7,

  // Clinic app security rules (A01). Staff keep the app open at the front desk, so idle time is longer than admins'.
  clinicSessionIdleMinutes: 30,
  clinicSessionMaxHours: 12,
};

/** The browser address of an uploaded file (a logo or photo), stored as a path relative to the uploads folder. */
export const uploadUrl = (rel) => `${config.basePath}/uploads/${rel}`;
/** The path every cookie is scoped to, so the app's cookies stay out of other apps on a shared domain. */
export const cookiePath = config.basePath || '/';

/** Where the clinic app actually runs for this clinic: the clinic app's address plus /clinic/<slug>. Used for links. */
export const clinicAppLink = (slug, path = '') => `${config.clinicAppUrl}/clinic/${slug}${path}`;
const withoutScheme = (url) => url.replace(/^https?:\/\//, '');
/** The clinic's web address: its own subdomain where a root domain is set, else its address in the clinic app. */
export const clinicSignInUrl = (slug) => (config.rootDomain ? `https://${slug}.${config.rootDomain}` : clinicAppLink(slug));
/** The clinic's booking page address, as shown (the booking page itself is not built yet). */
export const clinicBookingUrl = (slug) =>
  config.rootDomain ? `book.${config.rootDomain}/${slug}` : `${withoutScheme(config.clinicAppUrl)}/clinic/${slug}/book`;
/** How a workspace address is written around its name: "<name>.caredaydesk.app", or "localhost:5173/clinic/<name>". */
export const workspaceAddress = () =>
  config.rootDomain ? { before: '', after: `.${config.rootDomain}` } : { before: `${withoutScheme(config.clinicAppUrl)}/clinic/`, after: '' };
