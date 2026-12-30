// One person per email and mobile: a clinic's patients (at the desk and in the portal), and its staff. Numbers are
// compared by their digits, so "+91 98450 31001" and "+919845031001" are the same. Records from before this rule that
// share a number stay as they are: only a new or changed contact is checked.
import { query } from '../db.js';
import { validationError } from '../lib/http.js';

export const digits = (s) => String(s ?? '').replace(/\D/g, '');

// A patient's own contact: on the record, or on the account when they are its holder (not a family member on it).
export const OWN_MOBILE = `coalesce(p.mobile, CASE WHEN p.relation = 'self' THEN acc.mobile END)`;
export const OWN_EMAIL = `coalesce(p.email, CASE WHEN p.relation = 'self' THEN acc.email END)`;

/** One change of contact at a time per clinic, so two people saving at once can't both use a number. */
export const lockContacts = (t, clinicId) => t.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`contacts:${clinicId}`]);

/** What is new in `now` compared with `before` ({ mobile, email }, or null for a new patient); '' for what is the same. */
export const newContact = (now, before) => ({
  mobile: digits(now.mobile) !== digits(before?.mobile) ? digits(now.mobile) : '',
  email: String(now.email ?? '').toLowerCase() !== String(before?.email ?? '').toLowerCase() ? String(now.email ?? '').toLowerCase() : '',
});

/** The clinics' patients who already have this mobile (digits) or email, oldest first; without `patientId` and the people on `accountId`. */
export async function patientsWithContact(db, clinicIds, { mobile = '', email = '' }, { patientId = null, accountId = null } = {}) {
  if ((!mobile && !email) || !clinicIds.length) return [];
  return (await db.query(
    `SELECT x.*, g.name AS guardian_name, g.patient_no AS guardian_no FROM (
       SELECT p.id, p.name, p.patient_no, p.guardian_id, cp.created_at,
              $2 <> '' AND regexp_replace(coalesce(${OWN_MOBILE}, ''), '\\D', '', 'g') = $2 AS same_mobile,
              $3 <> '' AND lower(coalesce(${OWN_EMAIL}, '')) = $3 AS same_email
         FROM clinic_patients cp JOIN patients p ON p.id = cp.patient_id
         LEFT JOIN patient_accounts acc ON acc.id = p.account_id AND acc.closed_at IS NULL
        WHERE cp.clinic_id = ANY($1) AND p.removed_at IS NULL AND ($4::uuid IS NULL OR p.id <> $4)
          AND ($5::uuid IS NULL OR p.account_id IS DISTINCT FROM $5)
     ) x LEFT JOIN patients g ON g.id = x.guardian_id WHERE x.same_mobile OR x.same_email ORDER BY x.created_at LIMIT 5`,
    [clinicIds, mobile, email, patientId, accountId],
  )).rows;
}

/**
 * In the portal the message names nobody and doesn't say whose it is: a phone number typed by a stranger mustn't tell
 * them who is a patient of the clinic. People on one account may share a number.
 */
export async function refusePortalContact(db, clinicIds, contact, { accountId, patientId = null, signedIn, phone = '' }) {
  const rows = await patientsWithContact(db, clinicIds, contact, { accountId, patientId });
  if (!rows.length) return;
  const call = phone ? `call the clinic on ${phone}` : 'call the clinic';
  const fields = {};
  if (rows.some((r) => r.same_mobile)) fields.mobile = `We can’t use this number. ${signedIn ? `Use another one, or ${call}.` : `If you already have an account, sign in, or ${call}.`}`;
  if (rows.some((r) => r.same_email)) fields.email = `We can’t use this email. Please ${call}.`;
  throw validationError(fields);
}

/** Someone else on the clinic's staff who has this mobile, or null. Deactivated people don't count: a clinic's phone is passed on. */
export async function staffWithMobile(db, clinicId, mobile, exceptId = null) {
  if (!digits(mobile)) return null;
  return (await db.query(
    `SELECT id, name FROM clinic_users WHERE clinic_id = $1 AND status <> 'disabled' AND ($3::uuid IS NULL OR id <> $3)
        AND regexp_replace(coalesce(mobile, ''), '\\D', '', 'g') = $2 ORDER BY created_at LIMIT 1`,
    [clinicId, digits(mobile), exceptId],
  )).rows[0] ?? null;
}
export const staffMobileTaken = (who) => `${who.name} already uses this mobile here.`;

/** Before saving a staff mobile, in its transaction: 422 on "mobile" when someone else here has it (`own`: said without the name). */
export async function refuseStaffMobile(t, clinicId, mobile, exceptId = null, { own = false } = {}) {
  await lockContacts(t, clinicId);
  const who = await staffWithMobile(t, clinicId, mobile, exceptId);
  if (who) throw validationError({ mobile: own ? 'Someone else here already uses this mobile.' : staffMobileTaken(who) });
}

/** The clinics a patient belongs to. */
export const clinicsOfPatient = async (patientId, db = { query }) =>
  (await db.query('SELECT clinic_id FROM clinic_patients WHERE patient_id = $1', [patientId])).rows.map((r) => r.clinic_id);
