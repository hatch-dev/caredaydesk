// "Lost your device?": clears an admin's two-step verification so they enroll again at next sign-in.
// Usage: npm run admin:reset-2fa -- --email you@company.com
import { parseArgs } from 'node:util';
import { pool } from '../src/db.js';
import { audit } from '../src/lib/audit.js';

const { values } = parseArgs({ options: { email: { type: 'string' } } });
if (!values.email) {
  console.error('Usage: npm run admin:reset-2fa -- --email you@company.com');
  process.exit(1);
}
const email = values.email.trim().toLowerCase();
const { rows } = await pool.query(
  `UPDATE admins SET totp_secret_enc = NULL, totp_enabled = false, totp_last_counter = NULL WHERE lower(email) = $1 RETURNING id`,
  [email],
);
if (!rows[0]) {
  console.error(`No admin with email ${email}.`);
  process.exit(1);
}
await pool.query('DELETE FROM admin_backup_codes WHERE admin_id = $1', [rows[0].id]);
await pool.query('DELETE FROM admin_sessions WHERE admin_id = $1', [rows[0].id]);
await audit({ actorType: 'system', action: 'auth.mfa_reset', targetType: 'admin', targetId: rows[0].id, meta: { via: 'cli' } });
console.log(`Two-step verification reset for ${email}. They will set it up again at next sign-in.`);
await pool.end();
