// Patient accounts (P05 sign-in, P10 profile & family). Patients sign in with a 6-digit code sent to their mobile
// (or email). An account books for its holder ("self") and the family members it adds.
import crypto from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { query, tx } from '../db.js';
import { hmac, randomToken, sha256 } from '../lib/crypto.js';
import { HttpError, validationError } from '../lib/http.js';
import { sendEmail, sendSms } from '../lib/messaging.js';
import { checkPhone } from '../lib/phone.js';
import { PATIENT_SESSION_DAYS } from '../middleware/patientAuth.js';

const CODE_MINUTES = 10;
const RESEND_SECONDS = 30;
const MAX_CODES_PER_HOUR = 5;
const MAX_ATTEMPTS = 5;

const codeHash = (destination, code) => hmac(`patient-otp:${destination}:${code}`);

export const RELATIONS = [
  { key: 'child', label: 'Child' },
  { key: 'spouse', label: 'Spouse' },
  { key: 'parent', label: 'Parent' },
  { key: 'sibling', label: 'Sibling' },
  { key: 'other', label: 'Other' },
];
const RELATION_LABEL = Object.fromEntries(RELATIONS.map((r) => [r.key, r.label]));
export const GENDERS = ['Female', 'Male'];

/** Where a code goes: { channel, destination } from { mobile } or { email }. */
function destinationOf(body) {
  if (body?.email !== undefined) {
    const email = String(body.email).trim().toLowerCase();
    if (!z.string().email().max(254).safeParse(email).success) throw validationError({ email: 'Enter your email address' });
    return { channel: 'email', destination: email };
  }
  const typed = String(body?.mobile ?? '').trim();
  if (!typed) throw validationError({ mobile: 'Enter your mobile number' });
  // The form has a country code beside the number (+91 unless changed); a number typed with its own + keeps it.
  const dial = /^\+\d{1,4}$/.test(String(body?.dialCode ?? '')) ? body.dialCode : '+91';
  const raw = typed.startsWith('+') ? typed : `${dial} ${typed.replace(/^0+/, '')}`;
  const checked = checkPhone(raw, { mobile: true });
  if (checked.error) throw validationError({ mobile: checked.error });
  return { channel: 'sms', destination: checked.phone };
}

/** Sends a sign-in code. Returns { destination, resendAfter } (and the code itself outside production, for testing). */
export async function sendCode(body, ip) {
  const { channel, destination } = destinationOf(body);
  const recent = (
    await query(
      `SELECT count(*)::int AS n, max(created_at) AS last FROM patient_otps WHERE destination = $1 AND created_at > now() - interval '1 hour'`,
      [destination],
    )
  ).rows[0];
  if (recent.last && Date.now() - new Date(recent.last).getTime() < RESEND_SECONDS * 1000) {
    const wait = RESEND_SECONDS - Math.floor((Date.now() - new Date(recent.last).getTime()) / 1000);
    throw new HttpError(429, 'TOO_SOON', `Wait ${wait} seconds before asking for another code.`, { resendAfter: wait });
  }
  if (recent.n >= MAX_CODES_PER_HOUR) throw new HttpError(429, 'TOO_MANY', 'Too many codes asked for. Try again in an hour.');
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await query(
    `INSERT INTO patient_otps (channel, destination, code_hash, expires_at, ip) VALUES ($1, $2, $3, now() + make_interval(mins => $4), $5)`,
    [channel, destination, codeHash(destination, code), CODE_MINUTES, ip],
  );
  const text = `${code} is your CareDayDesk code. It works for ${CODE_MINUTES} minutes. Don't share it with anyone.`;
  const sent = channel === 'sms'
    ? await sendSms({ to: destination, body: text, template: 'patient_otp' })
    : await sendEmail({ to: destination, subject: `${code} is your CareDayDesk code`, text, template: 'patient_otp' });
  if (sent.status === 'failed') throw new HttpError(502, 'NOT_SENT', `We couldn't send the code. Check the ${channel === 'sms' ? 'number' : 'address'} and try again.`);
  return { channel, destination, resendAfter: RESEND_SECONDS, ...(config.isProd ? {} : { devCode: code }) };
}

/** Checks a code; on success finds or creates the account and starts a session. Returns { token, accountId, isNew }. */
export async function verifyCode(body, { ip, userAgent }) {
  const { channel, destination } = destinationOf(body);
  const code = String(body?.code ?? '').replace(/\D/g, '');
  if (code.length !== 6) throw validationError({ code: 'Enter the 6-digit code' });
  const otp = (
    await query(`SELECT * FROM patient_otps WHERE destination = $1 AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1`, [destination])
  ).rows[0];
  if (!otp || new Date(otp.expires_at) < new Date()) throw validationError({ code: 'This code has expired. Ask for a new one.' });
  if (otp.attempts >= MAX_ATTEMPTS) throw validationError({ code: 'Too many wrong codes. Ask for a new one.' });
  if (otp.code_hash !== codeHash(destination, code)) {
    await query('UPDATE patient_otps SET attempts = attempts + 1 WHERE id = $1', [otp.id]);
    const left = MAX_ATTEMPTS - otp.attempts - 1;
    throw validationError({ code: left > 0 ? `That code isn't right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Ask for a new one.' });
  }
  return tx(async (t) => {
    const used = await t.query('UPDATE patient_otps SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL', [otp.id]);
    if (!used.rowCount) throw validationError({ code: 'This code was already used. Ask for a new one.' });
    let account = channel === 'sms'
      ? (await t.query('SELECT * FROM patient_accounts WHERE mobile = $1', [destination])).rows[0]
      : (await t.query('SELECT * FROM patient_accounts WHERE lower(email) = $1 ORDER BY mobile NULLS LAST LIMIT 1', [destination])).rows[0];
    const isNew = !account;
    if (!account) {
      account = (
        await t.query('INSERT INTO patient_accounts (mobile, email) VALUES ($1, $2) RETURNING *', channel === 'sms' ? [destination, null] : [null, destination])
      ).rows[0];
    }
    const token = randomToken();
    await t.query(
      `INSERT INTO patient_sessions (token_hash, account_id, ip, user_agent, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
      [sha256(token), account.id, ip, userAgent?.slice(0, 300) ?? null, PATIENT_SESSION_DAYS],
    );
    return { token, accountId: account.id, isNew };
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

export async function saveSelf(account, body, db = { query }, ip = null) {
  const v = parsePerson(body);
  const email = String(body?.email ?? '').trim().toLowerCase();
  if (email && !z.string().email().max(254).safeParse(email).success) throw validationError({ email: 'Enter a valid email address' });
  const values = [v.name, v.dateOfBirth || null, v.gender || null, v.address || null, v.allergies || null, v.conditions || null];
  const existing = (await db.query(`SELECT id FROM patients WHERE account_id = $1 AND relation = 'self'`, [account.id])).rows[0];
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
  await ownFamily(account, id);
  const v = parsePerson(body, true);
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

export async function requestClose(account, ip = null) {
  const { rowCount } = await query('UPDATE patient_accounts SET close_requested_at = now() WHERE id = $1 AND close_requested_at IS NULL', [account.id]);
  if (rowCount) await auditAccount(account, 'portal.close_requested', { ip });
}
