// Patient accounts (P05 sign-in, P10 profile & family). Patients sign in with their email and a password. A first
// booking, or registering at the clinic's desk, makes the account and emails its password, which the patient can change in Profile (must_change_password only marks that they haven't yet);
// "Forgot password?" emails a one-hour link. An account books for its holder ("self") and the family members it adds.
import crypto from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { query, tx } from '../db.js';
import { dummyPasswordCheck, hashPassword, randomToken, sha256, verifyPassword } from '../lib/crypto.js';
import { HttpError, validationError } from '../lib/http.js';
import { renderEmail } from '../lib/emailTemplate.js';
import { sendEmail } from '../lib/messaging.js';
import { checkPhone } from '../lib/phone.js';
import { clinicsOfPatient, newContact, refusePortalContact } from './contacts.js';
import { PATIENT_SESSION_DAYS } from '../middleware/patientAuth.js';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const RESET_MINUTES = 60;
const MAX_RESETS_PER_HOUR = 3;
export const MIN_PASSWORD = 8;

export const RELATIONS = [
  { key: 'child', label: 'Child' },
  { key: 'spouse', label: 'Spouse' },
  { key: 'parent', label: 'Parent' },
  { key: 'sibling', label: 'Sibling' },
  { key: 'other', label: 'Other' },
];
const RELATION_LABEL = Object.fromEntries(RELATIONS.map((r) => [r.key, r.label]));
export const GENDERS = ['Female', 'Male'];

export const emailOf = (value) => {
  const email = String(value ?? '').trim().toLowerCase();
  if (!email) throw validationError({ email: 'Enter your email address' });
  if (!z.string().email().max(254).safeParse(email).success) throw validationError({ email: 'Enter a valid email address' });
  return email;
};
const passwordProblem = (pw) =>
  typeof pw !== 'string' || pw.length < MIN_PASSWORD ? `Use at least ${MIN_PASSWORD} characters` : pw.length > 200 ? 'Use at most 200 characters' : null;

/** The account an email signs in to: the one with a password first, then any other with that email. */
async function accountByEmail(db, email) {
  return (await db.query(
    `SELECT * FROM patient_accounts WHERE lower(email) = $1 ORDER BY (password_hash IS NOT NULL) DESC, (mobile IS NULL) DESC, created_at LIMIT 1`,
    [email],
  )).rows[0] ?? null;
}

async function startSession(db, accountId, { ip, userAgent } = {}) {
  const token = randomToken();
  await db.query(
    `INSERT INTO patient_sessions (token_hash, account_id, ip, user_agent, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
    [sha256(token), accountId, ip ?? null, userAgent?.slice(0, 300) ?? null, PATIENT_SESSION_DAYS],
  );
  return token;
}

/**
 * From the first sign-in on, an account made at a clinic's desk is the patient's own, like one made by booking online:
 * the clinic can't change its details any more, and it stays if the clinic is deleted.
 */
async function claimAccount(db, account) {
  if (!account.desk_clinic_id) return;
  await db.query('UPDATE patient_accounts SET desk_clinic_id = NULL WHERE id = $1', [account.id]);
  await db.query('UPDATE patients SET clinic_id = NULL WHERE account_id = $1', [account.id]);
}

const portalLink = (path) => `${config.clinicAppUrl}${path}`;

/** POST /auth/login { email, password }: starts a session. Returns { token }. */
export async function login(body, ctx) {
  const email = emailOf(body?.email);
  const password = String(body?.password ?? '');
  if (!password) throw validationError({ password: 'Enter your password' });
  const account = await accountByEmail({ query }, email);
  const wrong = () => new HttpError(401, 'BAD_LOGIN', 'That email and password don’t match. Check them, or use “Forgot password?”.');
  if (!account?.password_hash) {
    await dummyPasswordCheck(password);
    throw wrong();
  }
  if (account.locked_until && new Date(account.locked_until) > new Date()) {
    const mins = Math.max(1, Math.ceil((new Date(account.locked_until) - Date.now()) / 60_000));
    throw new HttpError(429, 'LOCKED', `Too many wrong passwords. Try again in ${mins} ${mins === 1 ? 'minute' : 'minutes'}, or use “Forgot password?”.`);
  }
  if (!(await verifyPassword(password, account.password_hash))) {
    // Five wrong in a row lock the account for 15 minutes; the count starts again after that.
    const n = account.failed_logins + 1;
    if (n >= MAX_FAILED) await query(`UPDATE patient_accounts SET failed_logins = 0, locked_until = now() + make_interval(mins => $2) WHERE id = $1`, [account.id, LOCK_MINUTES]);
    else await query('UPDATE patient_accounts SET failed_logins = $2 WHERE id = $1', [account.id, n]);
    throw wrong();
  }
  await query('UPDATE patient_accounts SET failed_logins = 0, locked_until = NULL WHERE id = $1', [account.id]);
  await claimAccount({ query }, account);
  return { token: await startSession({ query }, account.id, ctx) };
}

/** POST /auth/forgot { email }: emails a one-hour link to choose a new password. Says the same whether or not the email has an account. */
export async function forgotPassword(body, ip) {
  const email = emailOf(body?.email);
  const account = await accountByEmail({ query }, email);
  const out = { ok: true };
  if (!account) return out;
  const recent = (await query(`SELECT count(*)::int AS n FROM patient_password_resets WHERE account_id = $1 AND created_at > now() - interval '1 hour'`, [account.id])).rows[0].n;
  if (recent >= MAX_RESETS_PER_HOUR) throw new HttpError(429, 'TOO_MANY', 'We’ve sent several links already. Check your inbox and spam folder, or try again in an hour.');
  const token = randomToken();
  await query(
    `INSERT INTO patient_password_resets (account_id, token_hash, expires_at, ip) VALUES ($1, $2, now() + make_interval(mins => $3), $4)`,
    [account.id, sha256(token), RESET_MINUTES, ip ?? null],
  );
  const link = portalLink(`/my/reset-password?token=${token}`);
  const subject = 'Choose a new password for CareDayDesk';
  await sendEmail({
    to: email,
    subject,
    ...renderEmail({
      subject,
      preheader: `The link works for ${RESET_MINUTES} minutes, once.`,
      heading: 'Choose a new password',
      greeting: 'Hello,',
      paragraphs: ['Someone (we hope you) asked to choose a new password for your CareDayDesk patient account.'],
      button: { label: 'Choose a new password', url: link },
      details: [['Account', email], ['Link works for', `${RESET_MINUTES} minutes, once`]],
      note: 'If you didn’t ask, ignore this email: your password stays the same.',
      footer: 'You’re getting this because someone asked to reset the password for this email on CareDayDesk.',
    }),
    template: 'patient_password_reset',
  });
  return config.isProd ? out : { ...out, devToken: token };
}

/** POST /auth/reset { token, password }: sets the new password and signs in. Returns { token }. */
export async function resetPassword(body, ctx) {
  const problem = passwordProblem(body?.password);
  if (problem) throw validationError({ password: problem });
  const r = (await query(`SELECT * FROM patient_password_resets WHERE token_hash = $1`, [sha256(String(body?.token ?? ''))])).rows[0];
  if (!r || r.used_at || new Date(r.expires_at) < new Date()) {
    throw new HttpError(400, 'LINK_EXPIRED', 'This link has expired or was already used. Ask for a new one with “Forgot password?”.');
  }
  const hash = await hashPassword(body.password);
  return tx(async (t) => {
    const used = await t.query('UPDATE patient_password_resets SET used_at = now() WHERE id = $1 AND used_at IS NULL', [r.id]);
    if (!used.rowCount) throw new HttpError(400, 'LINK_EXPIRED', 'This link was already used. Ask for a new one with “Forgot password?”.');
    await t.query(
      `UPDATE patient_accounts SET password_hash = $2, must_change_password = false, password_set_at = now(), failed_logins = 0, locked_until = NULL, updated_at = now() WHERE id = $1`,
      [r.account_id, hash],
    );
    await claimAccount(t, (await t.query('SELECT id, desk_clinic_id FROM patient_accounts WHERE id = $1', [r.account_id])).rows[0]);
    // Signed out everywhere else: whoever knew the old password is out.
    await t.query('DELETE FROM patient_sessions WHERE account_id = $1', [r.account_id]);
    return { token: await startSession(t, r.account_id, ctx) };
  });
}

/** PUT /me/password { current, password }. */
export async function changePassword(account, body, ip = null, token = null) {
  const fields = {};
  if (!body?.current) fields.current = 'Enter your current password';
  else if (!account.password_hash || !(await verifyPassword(String(body.current), account.password_hash))) fields.current = 'That isn’t your current password';
  const problem = passwordProblem(body?.password);
  if (problem) fields.password = problem;
  if (Object.keys(fields).length) throw validationError(fields);
  await query(
    `UPDATE patient_accounts SET password_hash = $2, must_change_password = false, password_set_at = now(), updated_at = now() WHERE id = $1`,
    [account.id, await hashPassword(body.password)],
  );
  // Every other device is signed out: whoever knew the old password is out.
  await query('DELETE FROM patient_sessions WHERE account_id = $1 AND token_hash <> $2', [account.id, sha256(String(token ?? ''))]);
  await auditAccount(account, 'portal.password_changed', { ip });
  return { ok: true };
}

/** A first password that is easy to type from an email: 10 letters and digits, without look-alikes. */
function firstPassword() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 10; i++) out += chars[crypto.randomInt(0, chars.length)];
  return out;
}

const accountExists = (email) => new HttpError(409, 'ACCOUNT_EXISTS', 'This email already has an account. Sign in with it to book, or use “Forgot password?”.', { email });
/** For a first booking: 409 ACCOUNT_EXISTS when the email already has an account. */
export async function requireNewEmail(email) {
  if (await accountByEmail({ query }, email)) throw accountExists(email);
}

/** A mobile is on one account only: null when another account already has it. */
const freeMobile = async (t, mobile, accountId = null) =>
  (mobile && !(await t.query('SELECT 1 FROM patient_accounts WHERE mobile = $1 AND id IS DISTINCT FROM $2', [mobile, accountId])).rows.length ? mobile : null);

async function insertAccount(t, { email, mobile, deskClinicId = null }) {
  const tempPassword = firstPassword();
  const account = (await t.query(
    `INSERT INTO patient_accounts (email, mobile, password_hash, must_change_password, password_set_at, desk_clinic_id) VALUES ($1, $2, $3, true, now(), $4) RETURNING *`,
    [email, await freeMobile(t, mobile), await hashPassword(tempPassword), deskClinicId],
  )).rows[0];
  return { account, tempPassword };
}

/**
 * A first booking without signing in makes the account from its email (409 ACCOUNT_EXISTS when the email already has
 * one: the patient signs in instead). Inside the booking's transaction. Returns { account, tempPassword, token }.
 */
export async function createAccountForBooking(t, { email: typed, mobile }, ctx) {
  const email = emailOf(typed);
  if (await accountByEmail(t, email)) throw accountExists(email);
  const { account, tempPassword } = await insertAccount(t, { email, mobile });
  return { account, tempPassword, token: await startSession(t, account.id, ctx) };
}

// ---------------------------------------------------------------- accounts made at the clinic's desk
const deskPrefs = (p) => JSON.stringify({ whatsapp: !!p.whatsapp, sms: !!p.sms, email: !!p.email });

/** What's wrong with an email someone will sign in with, or null. */
export function signInEmailProblem(email) {
  if (!email) return 'Enter the email: their sign-in details are sent to it';
  return z.string().email().max(254).safeParse(email).success ? null : 'Enter a valid email';
}

/**
 * Registering a patient makes their account, inside the registration's transaction. Null when the email already has an
 * account: it may be someone else's, so the new record isn't put on it. Returns { account, tempPassword }.
 */
export async function createAccountAtDesk(t, { email, mobile, prefs, clinicId }) {
  if (await accountByEmail(t, email)) return null;
  const made = await insertAccount(t, { email, mobile, deskClinicId: clinicId });
  await t.query('UPDATE patient_accounts SET prefs = prefs || $2::jsonb WHERE id = $1', [made.account.id, deskPrefs(prefs)]);
  return made;
}

/**
 * The desk corrects an account nobody has signed in to yet. A new email gets a new password, and the one sent to the
 * old address stops working. Returns { account, tempPassword }; tempPassword is null when the email is the same.
 */
export async function updateAccountAtDesk(t, accountId, { email, mobile, prefs, clinicId }) {
  const account = (await t.query('SELECT * FROM patient_accounts WHERE id = $1 AND desk_clinic_id = $2 FOR UPDATE', [accountId, clinicId])).rows[0];
  if (!account) throw new HttpError(409, 'ACCOUNT_IN_USE', 'The patient has just signed in, so their email and mobile are theirs to change now. Reload the page.');
  const moved = email !== String(account.email ?? '').toLowerCase();
  if (moved && await accountByEmail(t, email)) throw validationError({ email: 'Another patient account already uses this email' });
  const tempPassword = moved ? firstPassword() : null;
  const updated = (await t.query(
    `UPDATE patient_accounts SET email = $2, mobile = $3, prefs = prefs || $4::jsonb, password_hash = coalesce($5, password_hash), updated_at = now() WHERE id = $1 RETURNING *`,
    [accountId, email, await freeMobile(t, mobile, accountId), deskPrefs(prefs), moved ? await hashPassword(tempPassword) : null],
  )).rows[0];
  // A "Forgot password?" link sent to the old address would still open the account.
  if (moved) await t.query('DELETE FROM patient_password_resets WHERE account_id = $1', [accountId]);
  return { account: updated, tempPassword };
}

/** Closes an account nobody has signed in to (the patient became someone's family member, or was a duplicate). */
export async function closeAccountAtDesk(t, accountId, clinicId) {
  const closed = await t.query(
    `UPDATE patient_accounts SET email = NULL, mobile = NULL, password_hash = NULL, desk_clinic_id = NULL, closed_at = now(), updated_at = now() WHERE id = $1 AND desk_clinic_id = $2`,
    [accountId, clinicId],
  );
  if (!closed.rowCount) throw new HttpError(409, 'ACCOUNT_IN_USE', 'The patient has just signed in to their account. Reload the page.');
  await t.query('DELETE FROM patient_password_resets WHERE account_id = $1', [accountId]);
  for (const table of ['patients', 'appointments', 'waitlist_entries']) await t.query(`UPDATE ${table} SET account_id = NULL WHERE account_id = $1`, [accountId]);
}

/** The email a new account gets: where to sign in, the email and the password. `desk`: the clinic registered them. */
export async function sendWelcome(account, tempPassword, clinicName, { desk = false } = {}) {
  const clinic = clinicName || 'Your clinic';
  const subject = 'Your CareDayDesk account';
  return sendEmail({
    to: account.email,
    subject,
    ...renderEmail({
      subject,
      preheader: 'Your sign-in details: see, change or cancel your bookings online.',
      eyebrow: clinicName || undefined,
      heading: 'Your patient account is ready',
      greeting: 'Hello,',
      paragraphs: [`${desk ? `${clinic} has registered you as a patient` : `Thank you for booking${clinicName ? ` with ${clinicName}` : ''}`}. We’ve made you a CareDayDesk patient account, where you can see and change your bookings, pay bills, get receipts and book for your family.`],
      highlight: { label: 'Your password', value: tempPassword },
      button: { label: 'Sign in', url: portalLink('/my/sign-in') },
      details: [['Sign-in email', account.email]],
      steps: { title: 'How to sign in', items: ['Open the sign-in page with the button above.', 'Enter your email and the password above.', 'To use a password of your own, open Profile and choose Change password.'] },
      note: desk ? 'If you aren’t a patient of this clinic, please don’t sign in: tell the clinic they have the wrong email.' : 'If you didn’t make this booking, reply to this email or call the clinic.',
      footer: desk ? `You’re getting this because ${clinic} registered you with this email.` : 'You’re getting this because you booked online with this email.',
    }),
    template: 'patient_welcome',
  });
}

export const signOut = (token) => query('DELETE FROM patient_sessions WHERE token_hash = $1', [sha256(token)]);

// ---------------------------------------------------------------- people on the account
const age = (dob) => {
  if (!dob) return null;
  const d = new Date(`${dob}T00:00:00Z`);
  const now = new Date();
  let years = now.getUTCFullYear() - d.getUTCFullYear();
  if (now.getUTCMonth() < d.getUTCMonth() || (now.getUTCMonth() === d.getUTCMonth() && now.getUTCDate() < d.getUTCDate())) years--;
  return years;
};

export const personJson = (p) => ({
  id: p.id,
  patientNo: p.patient_no,
  relation: p.relation,
  relationLabel: p.relation === 'self' ? 'Me' : RELATION_LABEL[p.relation] ?? 'Family',
  name: p.name,
  dateOfBirth: p.date_of_birth,
  age: age(p.date_of_birth),
  gender: p.gender,
  mobile: p.mobile ?? '',
  address: p.address ?? '',
  allergies: p.allergies ?? '',
  conditions: p.conditions ?? '',
});

export async function people(accountId, db = { query }) {
  const { rows } = await db.query(
    `SELECT * FROM patients WHERE account_id = $1 AND removed_at IS NULL ORDER BY relation <> 'self', created_at`,
    [accountId],
  );
  return rows.map(personJson);
}

export async function me(account) {
  const list = await people(account.id);
  return {
    account: { id: account.id, mobile: account.mobile, email: account.email, prefs: account.prefs, closeRequestedAt: account.close_requested_at },
    self: list.find((p) => p.relation === 'self') ?? null,
    family: list.filter((p) => p.relation !== 'self'),
    relations: RELATIONS,
    genders: GENDERS,
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dobSchema = z
  .string()
  .trim()
  .refine((s) => s === '' || (DATE.test(s) && !Number.isNaN(Date.parse(s))), 'Enter the date of birth')
  .refine((s) => s === '' || s <= new Date().toISOString().slice(0, 10), 'The date of birth is in the future')
  .refine((s) => s === '' || s >= '1900-01-01', 'Enter the date of birth');
const text = (max) => z.string().trim().max(max, `Use at most ${max} characters`).default('');

// Name, date of birth and gender are required: the clinic needs them for every patient (profile, family, booking).
export const personSchema = z.object({
  name: z.string({ message: 'Enter the full name' }).trim().min(2, 'Enter the full name').max(100, 'Use at most 100 characters'),
  dateOfBirth: z.string({ message: 'Enter the date of birth' }).trim().min(1, 'Enter the date of birth').pipe(dobSchema),
  gender: z.string({ message: 'Choose the gender' }).trim().min(1, 'Choose the gender').max(30),
  // International format, from the box with the country code ("+91 98450 12345"). Not sent: the saved one is kept.
  mobile: z.string().trim().max(25, 'Enter a valid mobile number').optional(),
  address: text(300),
  allergies: text(300),
  conditions: text(500),
});
const familySchema = personSchema.extend({
  relation: z.enum(RELATIONS.map((r) => r.key), { error: 'Choose how they are related to you' }),
});

/**
 * The account holder's own mobile is required when the form has the box (the clinic sends booking messages to it); a
 * family member's is optional (messages then go to the account holder's). It is checked against its country's rules.
 */
export function parsePerson(body, family = false) {
  const r = (family ? familySchema : personSchema).safeParse(body ?? {});
  const fields = {};
  if (!r.success) for (const i of r.error.issues) fields[i.path[0]] ??= i.message;
  const v = r.success ? r.data : null;
  const typed = typeof body?.mobile === 'string' ? body.mobile.trim() : undefined;
  if (typed === '' && !family) fields.mobile ??= 'Enter your mobile number';
  else if (typed && !fields.mobile) {
    const checked = checkPhone(typed.startsWith('+') ? typed : `+91 ${typed.replace(/^0+/, '')}`, { mobile: true });
    if (checked.error) fields.mobile = checked.error;
    else if (v) v.mobile = checked.phone;
  }
  if (Object.keys(fields).length) throw validationError(fields);
  return v;
}

// An update keeps the saved mobile when the form sent none (an older page still open).
const mobileArgs = (v) => [v.mobile !== undefined, v.mobile || null];

/** Saves the account holder's own details (creating "self" on first use) and their email. */
/**
 * Logs a patient's own change to their account (SY-16) in the audit trail of every clinic they belong to (or once,
 * without a clinic, if they belong to none yet). Never fails the action it records.
 */
async function auditAccount(account, action, { patientId = null, meta = {}, ip = null } = {}) {
  try {
    const clinics = (await query(
      `SELECT DISTINCT cp.clinic_id, cp.patient_id FROM clinic_patients cp JOIN patients p ON p.id = cp.patient_id
        WHERE p.account_id = $1 ${patientId ? 'AND p.id = $2' : ''}`,
      patientId ? [account.id, patientId] : [account.id],
    )).rows;
    const seen = new Set();
    for (const c of clinics) {
      if (seen.has(c.clinic_id)) continue;
      seen.add(c.clinic_id);
      await audit({ actorType: 'patient', actorId: account.id, action, clinicId: c.clinic_id, targetType: 'patient', targetId: patientId ?? c.patient_id, meta, ip });
    }
    if (!seen.size) await audit({ actorType: 'patient', actorId: account.id, action, targetType: 'patient', targetId: patientId, meta, ip });
  } catch (err) {
    console.error('portal audit failed', err);
  }
}

/** The old address hears about the change, so a change the patient didn't make doesn't go unnoticed. */
async function tellEmailChanged(to, email) {
  const subject = 'Your CareDayDesk sign-in email changed';
  await sendEmail({
    to, subject, template: 'patient_email_changed',
    ...renderEmail({
      subject, preheader: 'You sign in with a new email from now on.', heading: 'Your sign-in email changed', greeting: 'Hello,',
      paragraphs: [`You now sign in to your CareDayDesk patient account with ${email}. Your password stays the same.`],
      note: 'If you didn’t change this, call your clinic straight away.',
      footer: 'You’re getting this because this address was the sign-in email of a CareDayDesk patient account.',
    }),
  });
}

export async function saveSelf(account, body, db = { query }, ip = null) {
  const v = parsePerson(body);
  const email = String(body?.email ?? '').trim().toLowerCase();
  if (email && !z.string().email().max(254).safeParse(email).success) throw validationError({ email: 'Enter a valid email address' });
  if (body?.email !== undefined && account.password_hash && email !== (account.email || '')) {
    if (!email) throw validationError({ email: 'Enter your email: you sign in with it' });
    const taken = (await db.query('SELECT 1 FROM patient_accounts WHERE lower(email) = $1 AND id <> $2 AND password_hash IS NOT NULL', [email, account.id])).rows.length;
    if (taken) throw validationError({ email: 'Another account signs in with this email' });
    // The sign-in email changes only with the password, on the Profile page.
    if (!ip) throw validationError({ email: 'To change the email you sign in with, open Profile & family' });
    if (!body?.currentPassword) throw validationError({ currentPassword: 'Enter your password to change your email' });
    if (!(await verifyPassword(String(body.currentPassword), account.password_hash))) throw validationError({ currentPassword: 'That isn’t your password' });
  }
  const values = [v.name, v.dateOfBirth || null, v.gender || null, v.address || null, v.allergies || null, v.conditions || null];
  const existing = (await db.query(`SELECT id, mobile, to_char(date_of_birth, 'YYYY-MM-DD') AS dob FROM patients WHERE account_id = $1 AND relation = 'self'`, [account.id])).rows[0];
  // PP-10: a minor is on their parent's or guardian's account.
  if (age(v.dateOfBirth) < 18 && existing?.dob !== v.dateOfBirth) {
    throw validationError({ dateOfBirth: 'The account holder must be 18 or over. Ask a parent or guardian to book, with you as their family member' });
  }
  // On the Profile page, against the other patients of each clinic they go to; a booking checks its own clinic.
  if (existing && ip) {
    const was = { mobile: existing.mobile ?? account.mobile, email: account.email };
    await refusePortalContact(db, await clinicsOfPatient(existing.id, db), newContact({ mobile: v.mobile ?? was.mobile, email: body?.email !== undefined ? email : was.email }, was), { accountId: account.id, signedIn: true });
  }
  const row = existing
    ? (await db.query(
        `UPDATE patients SET name = $2, date_of_birth = $3, gender = $4, address = $5, allergies = $6, conditions = $7,
                mobile = CASE WHEN $8::boolean THEN $9 ELSE mobile END, updated_at = now() WHERE id = $1 RETURNING *`,
        [existing.id, ...values, ...mobileArgs(v)],
      )).rows[0]
    : (await db.query(
        `INSERT INTO patients (account_id, relation, name, date_of_birth, gender, address, allergies, conditions, mobile) VALUES ($1, 'self', $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [account.id, ...values, v.mobile || null],
      )).rows[0];
  // PP-10: the account holder becomes the guardian of the minors on the account.
  await db.query(
    `UPDATE patients SET guardian_id = $2 WHERE account_id = $1 AND relation <> 'self' AND guardian_id IS NULL AND date_of_birth > (current_date - interval '18 years')`,
    [account.id, row.id],
  );
  if (body?.email !== undefined && (email || null) !== (account.email || null)) {
    await db.query('UPDATE patient_accounts SET email = $2, updated_at = now() WHERE id = $1', [account.id, email || null]);
    if (account.email && account.password_hash) await tellEmailChanged(account.email, email).catch((err) => console.error('email change notice failed', err));
  }
  // Logged for the Profile page (which passes the IP); a booking that fills in details isn't a profile change.
  if (existing && ip) await auditAccount(account, 'portal.profile_updated', { patientId: row.id, ip });
  return personJson(row);
}

/**
 * PP-10: a family member under 18 has the account holder as their guardian (the clinic sees them linked). Until the
 * account holder saves their own details, the account (its verified mobile) stands in; saveSelf links them then.
 */
async function guardianOf(db, account, v) {
  const years = age(v.dateOfBirth || null);
  if (years == null || years >= 18) return null;
  return (await db.query(`SELECT id FROM patients WHERE account_id = $1 AND relation = 'self'`, [account.id])).rows[0]?.id ?? null;
}

export async function addFamily(account, body, db = { query }, ip = null) {
  const v = parsePerson(body, true);
  const guardian = await guardianOf(db, account, v);
  const n = (await db.query(`SELECT count(*)::int AS n FROM patients WHERE account_id = $1 AND relation <> 'self' AND removed_at IS NULL`, [account.id])).rows[0].n;
  if (n >= 10) throw validationError({ name: 'You can add up to 10 family members.' });
  const row = (
    await db.query(
      `INSERT INTO patients (account_id, relation, name, date_of_birth, gender, address, allergies, conditions, guardian_id, mobile) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [account.id, v.relation, v.name, v.dateOfBirth || null, v.gender || null, v.address || null, v.allergies || null, v.conditions || null, guardian, v.mobile || null],
    )
  ).rows[0];
  if (ip) await auditAccount(account, 'portal.family_added', { meta: { relation: v.relation }, ip });
  return personJson(row);
}

async function ownFamily(account, id) {
  const p = (await query(`SELECT * FROM patients WHERE id = $1 AND account_id = $2 AND relation <> 'self' AND removed_at IS NULL`, [id, account.id])).rows[0];
  if (!p) throw new HttpError(404, 'NOT_FOUND', 'That family member isn’t on your account.');
  return p;
}

export async function updateFamily(account, id, body, ip = null) {
  const was = await ownFamily(account, id);
  const v = parsePerson(body, true);
  await refusePortalContact({ query }, await clinicsOfPatient(id), newContact({ mobile: v.mobile ?? was.mobile }, { mobile: was.mobile }), { accountId: account.id, signedIn: true });
  const guardian = await guardianOf({ query }, account, v);
  const row = (
    await query(
      `UPDATE patients SET relation = $2, name = $3, date_of_birth = $4, gender = $5, address = $6, allergies = $7, conditions = $8,
              guardian_id = CASE WHEN $9::uuid IS NOT NULL THEN $9::uuid ELSE guardian_id END,
              mobile = CASE WHEN $10::boolean THEN $11 ELSE mobile END, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, v.relation, v.name, v.dateOfBirth || null, v.gender || null, v.address || null, v.allergies || null, v.conditions || null, guardian, ...mobileArgs(v)],
    )
  ).rows[0];
  await auditAccount(account, 'portal.family_updated', { patientId: id, ip });
  return personJson(row);
}

/** Removes a family member from the account; their past bookings stay with the clinic. */
export async function removeFamily(account, id, ip = null) {
  await ownFamily(account, id);
  const upcoming = (await query(`SELECT count(*)::int AS n FROM appointments WHERE patient_id = $1 AND status = 'confirmed' AND starts_at > now()`, [id])).rows[0].n;
  if (upcoming) throw new HttpError(409, 'HAS_BOOKINGS', 'They have upcoming bookings. Cancel those first.');
  await auditAccount(account, 'portal.family_removed', { patientId: id, ip });
  await query('UPDATE patients SET removed_at = now() WHERE id = $1', [id]);
}

const PREF_KEYS = ['whatsapp', 'sms', 'email', 'followups'];
export async function savePrefs(account, body, ip = null) {
  const prefs = { ...account.prefs };
  for (const k of PREF_KEYS) if (typeof body?.[k] === 'boolean') prefs[k] = body[k];
  await query('UPDATE patient_accounts SET prefs = $2, updated_at = now() WHERE id = $1', [account.id, JSON.stringify(prefs)]);
  await auditAccount(account, 'portal.prefs_updated', { meta: Object.fromEntries(PREF_KEYS.map((k) => [k, !!prefs[k]])), ip });
  return prefs;
}

export async function consents(account) {
  const { rows } = await query(
    `SELECT c.kind, c.detail, c.given_at, k.display_name AS clinic FROM patient_consents c JOIN clinics k ON k.id = c.clinic_id
      WHERE c.account_id = $1 ORDER BY c.given_at DESC LIMIT 100`,
    [account.id],
  );
  return rows.map((r) => ({ kind: r.kind, detail: r.detail, givenAt: r.given_at, clinic: r.clinic }));
}

/** Everything the account holds, for "Download my data". */
export async function exportData(account, ip = null) {
  await auditAccount(account, 'portal.data_downloaded', { ip });
  const [list, bookings, payments, given, forms] = await Promise.all([
    people(account.id),
    query(
      `SELECT a.ref, a.status, a.starts_at, a.ends_at, coalesce(a.service_label, s.name) AS service, k.display_name AS clinic, p.name AS patient, a.reason, a.intake
         FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinics k ON k.id = a.clinic_id LEFT JOIN patients p ON p.id = a.patient_id
        WHERE a.account_id = $1 AND a.status NOT IN ('held', 'released') ORDER BY a.starts_at`,
      [account.id],
    ),
    query(`SELECT kind, amount, currency, status, receipt_no, paid_at, refunded_at FROM patient_payments WHERE account_id = $1 ORDER BY created_at`, [account.id]),
    consents(account),
    query(
      `SELECT r.title, r.version, r.kind, r.body, r.answers, r.signed_name, r.signed_at, k.display_name AS clinic, p.name AS patient
         FROM patient_form_responses r JOIN clinics k ON k.id = r.clinic_id JOIN patients p ON p.id = r.patient_id
        WHERE p.account_id = $1 ORDER BY r.signed_at`,
      [account.id],
    ),
  ]);
  return {
    exportedAt: new Date().toISOString(),
    account: { mobile: account.mobile, email: account.email, prefs: account.prefs },
    people: list,
    bookings: bookings.rows,
    payments: payments.rows,
    consents: given,
    forms: forms.rows,
  };
}

/** "Close my account": each clinic with records answers first; with no clinic it closes at once. Returns { closed }. */
export async function requestClose(account, ip = null) {
  const { rowCount } = await query('UPDATE patient_accounts SET close_requested_at = now() WHERE id = $1 AND close_requested_at IS NULL', [account.id]);
  if (rowCount) await auditAccount(account, 'portal.close_requested', { ip });
  return { ok: true, closed: await closeIfHandled(account.id) };
}

/**
 * Closes an account whose closure was asked for, once every clinic that has records of its people has handled the
 * request: signed out everywhere, no sign-in and no contact details left on it. The clinics keep their records, with the
 * contact details on the patients. Returns true when it closed.
 */
export async function closeIfHandled(accountId) {
  const closed = await tx(async (t) => {
    const acc = (await t.query('SELECT * FROM patient_accounts WHERE id = $1 AND close_requested_at IS NOT NULL AND closed_at IS NULL FOR UPDATE', [accountId])).rows[0];
    if (!acc) return null;
    const open = (await t.query(
      `SELECT 1 FROM clinic_patients cp JOIN patients p ON p.id = cp.patient_id
        WHERE p.account_id = $1 AND NOT EXISTS (SELECT 1 FROM clinic_data_requests d WHERE d.account_id = $1 AND d.clinic_id = cp.clinic_id AND d.kind = 'close') LIMIT 1`,
      [acc.id],
    )).rowCount;
    if (open) return null;
    await t.query('UPDATE patients SET mobile = coalesce(mobile, $2), email = coalesce(email, $3), updated_at = now() WHERE account_id = $1', [acc.id, acc.mobile, acc.email]);
    await t.query(`UPDATE waitlist_entries SET status = 'left', updated_at = now() WHERE account_id = $1 AND status = 'waiting'`, [acc.id]);
    await t.query('DELETE FROM patient_sessions WHERE account_id = $1', [acc.id]);
    await t.query('DELETE FROM patient_password_resets WHERE account_id = $1', [acc.id]);
    await t.query('UPDATE patient_accounts SET email = NULL, mobile = NULL, password_hash = NULL, closed_at = now(), updated_at = now() WHERE id = $1', [acc.id]);
    await audit({ actorType: 'system', action: 'portal.account_closed', targetType: 'patient_account', targetId: acc.id }, t);
    return acc;
  });
  if (closed?.email) {
    const subject = 'Your CareDayDesk account is closed';
    await sendEmail({
      to: closed.email, subject, template: 'patient_account_closed',
      ...renderEmail({
        subject, preheader: 'You’re signed out everywhere and can’t sign in with it any more.', heading: 'Your account is closed', greeting: 'Hello,',
        paragraphs: ['As you asked, we’ve closed your CareDayDesk patient account and removed your sign-in details.', 'Clinics you visited keep the medical and billing records the law asks them to keep. Contact the clinic with questions about those.'],
        footer: 'You’re getting this because you asked to close your account.',
      }),
    }).catch((err) => console.error('account closed email failed', err));
  }
  return !!closed;
}
