// Direct database access for arranging state (and checking what the API stored). Only ever the e2e database.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';
import { ADMIN, E2E } from './env.js';

const pool = new pg.Pool({ connectionString: E2E.databaseUrl, max: 4, idleTimeoutMillis: 1000, allowExitOnIdle: true });

export const q = async (sql, params) => (await pool.query(sql, params)).rows;
export const one = async (sql, params) => (await q(sql, params))[0];

export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

const scrypt = promisify(crypto.scrypt);
/** Same format as server/src/lib/crypto.js hashPassword. */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

export const adminRow = () => one('SELECT * FROM admins WHERE lower(email) = $1', [ADMIN.email]);

/**
 * Signed out everywhere, no failed tries, no reset links, known password, active. Keeps 2FA enrolled, but forgets
 * which authenticator time step was used last: the server accepts each 30-second step once, so without this a
 * test that signs in a few times would have to wait for the clock. Replay tests create their own used code.
 */
export async function resetAuthState() {
  await q('DELETE FROM admin_sessions');
  await q('DELETE FROM login_throttle');
  await q('DELETE FROM admin_password_resets');
  await q('UPDATE admins SET password_hash = $2, is_active = true, totp_last_counter = NULL WHERE lower(email) = $1', [
    ADMIN.email,
    await hashPassword(ADMIN.password),
  ]);
}

/** Two-step verification not set up yet (the state right after admin:create). */
export async function clearTwoStep() {
  const { id } = await adminRow();
  await q('UPDATE admins SET totp_enabled = false, totp_secret_enc = NULL, totp_last_counter = NULL WHERE id = $1', [id]);
  await q('DELETE FROM admin_backup_codes WHERE admin_id = $1', [id]);
}

export const sessionCount = async () => (await one('SELECT count(*)::int AS n FROM admin_sessions')).n;

export const auditCount = async (action, since = new Date(0)) =>
  (await one('SELECT count(*)::int AS n FROM audit_log WHERE action = $1 AND created_at >= $2', [action, since])).n;
