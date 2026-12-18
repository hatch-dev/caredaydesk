// Create (or reset the password of) a platform super-admin.
// Usage: npm run admin:create -- --email you@company.com --name "Rahul M." [--password "..."]
// Without --password a strong one is generated and printed once.
import { parseArgs } from 'node:util';
import crypto from 'node:crypto';
import { pool } from '../src/db.js';
import { hashPassword } from '../src/lib/crypto.js';
import { strongPassword } from '../src/lib/passwords.js';

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string' },
    password: { type: 'string' },
    role: { type: 'string', default: 'super_admin' },
  },
});

if (!values.email || !values.name) {
  console.error('Usage: npm run admin:create -- --email you@company.com --name "Your Name" [--password "..."]');
  process.exit(1);
}
if (values.password) {
  const check = strongPassword.safeParse(values.password);
  if (!check.success) {
    console.error(`Password too weak: ${check.error.issues.map((i) => i.message).join('; ')}.`);
    console.error('Use at least 10 characters with a capital letter, a number and a special character.');
    process.exit(1);
  }
}

// A generated password must meet the same rule; random ones that miss a character type are drawn again.
const generate = () => {
  for (;;) {
    const p = `${crypto.randomBytes(12).toString('base64url')}-`;
    if (strongPassword.safeParse(p).success) return p;
  }
};
const password = values.password || generate();
const hash = await hashPassword(password);
const email = values.email.trim().toLowerCase();

const existing = (await pool.query('SELECT id FROM admins WHERE lower(email) = $1', [email])).rows[0];
if (existing) {
  await pool.query('UPDATE admins SET password_hash = $1, name = $2, is_active = true WHERE id = $3', [hash, values.name, existing.id]);
  await pool.query('DELETE FROM admin_sessions WHERE admin_id = $1', [existing.id]);
  console.log(`Updated admin ${email} (password reset, existing 2FA kept).`);
} else {
  await pool.query('INSERT INTO admins (email, name, role, password_hash) VALUES ($1, $2, $3, $4)', [email, values.name, values.role, hash]);
  console.log(`Created admin ${email}.`);
}
if (!values.password) console.log(`Password: ${password}\nStore it in your password manager; it is not shown again.`);
console.log('Two-step verification is set up at first sign-in.');
await pool.end();
