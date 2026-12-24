// A clinic owner who lost their authenticator and backup codes (staff ask the owner; nobody in the clinic can help the
// owner). Check who is asking first. Clears their 2-step sign-in: they set it up again at the next sign-in.
// Usage: npm run owner:reset-2fa -- --clinic smile-dental --email owner@clinic.com
import { parseArgs } from 'node:util';
import { pool, tx } from '../src/db.js';
import { audit } from '../src/lib/audit.js';

const { values } = parseArgs({ options: { clinic: { type: 'string' }, email: { type: 'string' } } });
if (!values.clinic || !values.email) {
  console.error('Usage: npm run owner:reset-2fa -- --clinic smile-dental --email owner@clinic.com');
  process.exit(1);
}
const { rows } = await pool.query(
  `SELECT u.id, u.name, c.id AS clinic_id FROM clinic_users u JOIN clinics c ON c.id = u.clinic_id WHERE c.slug = $1 AND lower(u.email) = $2 AND u.role = 'owner' AND u.status = 'active'`,
  [values.clinic.trim().toLowerCase(), values.email.trim().toLowerCase()],
);
if (!rows[0]) {
  console.error(`No active owner with that email at ${values.clinic}.`);
  process.exit(1);
}
const u = rows[0];
await tx(async (t) => {
  await t.query('UPDATE clinic_users SET totp_secret_enc = NULL, totp_enabled = false, totp_last_counter = NULL WHERE id = $1', [u.id]);
  for (const table of ['clinic_user_backup_codes', 'clinic_sessions', 'clinic_trusted_devices']) await t.query(`DELETE FROM ${table} WHERE clinic_user_id = $1`, [u.id]);
  await audit({ actorType: 'system', action: 'clinic_auth.two_step_reset', clinicId: u.clinic_id, targetType: 'staff', targetId: u.id, meta: { via: 'CareDayDesk support' } }, t);
});
console.log(`2-step sign-in reset for ${u.name}. They set it up again at the next sign-in.`);
await pool.end();
