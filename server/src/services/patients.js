// Front desk patient records (R04 Register, R05 Patient record, the top-bar search). A clinic sees the patients in
// its clinic_patients: those it registered itself and those who booked with it online. Registering a patient makes their
// portal account and emails its password; until they first sign in, the desk may still correct its email and mobile.
// A family member (linked to a guardian) has no account: their mobile and email are on the patient.
// Medical alerts and reminder choices belong to the clinic (clinic_patients); what a portal patient reported about
// allergies shows as an alert too.
import { itemsOf } from '../lib/portalAlerts.js';
import crypto from 'node:crypto';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { checkPhone } from '../lib/phone.js';
import { clinicToday } from './staff.js';
import { ONCE, checkAnswers, ensureStarterForms, signedFormJson } from './clinicForms.js';
import { patientBalance } from './billing.js';
import { patientMessages } from './messages.js';
import { ownIds } from './ownScope.js';
import { measurementsOf } from './measurements.js';
import { closeAccountAtDesk, createAccountAtDesk, sendWelcome, signInEmailProblem, updateAccountAtDesk } from './patientAccount.js';

export const RELATIONS = [
  { key: 'child', label: 'Child of' },
  { key: 'spouse', label: 'Spouse of' },
  { key: 'parent', label: 'Parent of' },
  { key: 'sibling', label: 'Sibling of' },
  { key: 'other', label: 'Family of' },
];
export const ALERT_KINDS = [
  { key: 'allergy', label: 'Allergy' },
  { key: 'condition', label: 'Condition' },
  { key: 'other', label: 'Alert' },
];
export const GENDERS = ['Female', 'Male'];
export const LANGUAGES = ['English', 'Hindi', 'Kannada', 'Tamil', 'Telugu', 'Malayalam', 'Marathi', 'Bengali', 'Gujarati', 'Arabic', 'Other'];
const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const digits = (s) => String(s ?? '').replace(/\D/g, '');

// ---------------------------------------------------------------- who may see whom
/** patients.view: 'all', 'own' (patients with an appointment with them) or 'none'. */
export function patientScope(user) {
  const v = user.permissions?.['patients.view'];
  if (!v || v === 'none') throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include patient records.');
  return v;
}
export function requirePatientEdit(user) {
  if (user.permissions?.['patients.edit'] !== true) throw new HttpError(403, 'FORBIDDEN', 'Your role can’t register or edit patients.');
}
// "Own" patients: those booked with the person, or with a practitioner they assist (a nurse or assistant).
const OWN = (n) => `EXISTS (SELECT 1 FROM appointments oa WHERE oa.clinic_id = cp.clinic_id AND oa.patient_id = p.id AND oa.practitioner_id = ANY($${n}::uuid[]))`;
const ownOf = (user, db = { query }) => ownIds(user, db);

const SELECT = `
  SELECT p.*, to_char(p.date_of_birth, 'YYYY-MM-DD') AS dob, cp.alerts, cp.prefs, cp.created_at AS since,
         coalesce(p.mobile, acc.mobile) AS contact_mobile, coalesce(p.email, CASE WHEN p.relation = 'self' THEN acc.email END) AS contact_email,
         acc.id IS NOT NULL AS has_account, coalesce(acc.desk_clinic_id = cp.clinic_id, false) AS desk_managed, acc.prefs AS account_prefs,
         g.name AS guardian_name, g.patient_no AS guardian_no
    FROM clinic_patients cp JOIN patients p ON p.id = cp.patient_id
    LEFT JOIN patient_accounts acc ON acc.id = p.account_id AND acc.closed_at IS NULL
    LEFT JOIN patients g ON g.id = p.guardian_id`;

function ageOn(dob, today) {
  if (!dob) return null;
  const [y, m, d] = dob.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

/** The alerts staff see: the clinic's own, then what the patient reported in the portal. */
function alertsOf(r) {
  const own = (r.alerts ?? []).map((a) => ({ ...a, label: `${ALERT_KINDS.find((k) => k.key === a.kind)?.label ?? 'Alert'}: ${a.text}` }));
  const reported = [];
  // Also once the account is closed: what they told the clinic about allergies still counts.
  if (r.account_id) {
    const seen = new Set(own.map((a) => a.text.trim().toLowerCase()));
    for (const [kind, label, text] of [['allergy', 'Allergy', r.allergies], ['condition', 'Condition', r.conditions]]) {
      itemsOf(text).forEach((t, i) => {
        if (seen.has(t.toLowerCase())) return;
        seen.add(t.toLowerCase());
        reported.push({ id: `reported-${kind}-${i}`, kind, text: t, label: `${label}: ${t}`, reported: true });
      });
    }
  }
  return [...own, ...reported];
}

export function patientJson(r, today) {
  const prefs = r.has_account && r.relation === 'self' && r.account_prefs ? { ...r.prefs, ...r.account_prefs } : r.prefs ?? {};
  return {
    id: r.id, patientNo: r.patient_no, name: r.name, dateOfBirth: r.dob, age: ageOn(r.dob, today), gender: r.gender ?? '',
    mobile: r.contact_mobile ?? '', email: r.contact_email ?? '', address: r.address ?? '', govId: r.gov_id ?? '', language: r.language ?? '',
    emergencyContact: r.emergency_contact ?? '', alerts: alertsOf(r),
    prefs: { whatsapp: !!prefs.whatsapp, sms: !!prefs.sms, email: !!prefs.email, marketing: !!r.prefs?.marketing },
    // deskManaged: they haven't signed in yet, so the desk may still change the account's email, mobile and reminders.
    hasAccount: !!r.has_account, deskManaged: !!r.desk_managed, relation: r.relation,
    guardian: r.guardian_id ? { id: r.guardian_id, name: r.guardian_name, patientNo: r.guardian_no, relation: r.relation } : null,
    since: r.since,
  };
}

export async function loadPatient(clinic, user, id, db = { query }) {
  const scope = patientScope(user);
  const r = isUuid(id)
    ? (await db.query(`${SELECT} WHERE cp.clinic_id = $1 AND p.id = $2 AND p.removed_at IS NULL ${scope === 'own' ? `AND ${OWN(3)}` : ''}`,
      scope === 'own' ? [clinic.id, id, await ownOf(user, db)] : [clinic.id, id])).rows[0]
    : null;
  if (!r) {
    // An old link to a duplicate that was merged leads to the record that was kept.
    const kept = isUuid(id) ? (await db.query(
      'SELECT p.merged_into AS id FROM patients p JOIN clinic_patients cp ON cp.patient_id = p.merged_into AND cp.clinic_id = $1 WHERE p.id = $2', [clinic.id, id],
    )).rows[0] : null;
    if (kept) throw new HttpError(404, 'MERGED', 'This record was merged into another one.', { mergedInto: kept.id });
    throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that patient.');
  }
  return r;
}

// ---------------------------------------------------------------- search
// The Patients page's filters. Each is a condition on one patient row (cp, p, acc); tz is the clinic's time zone.
export const PATIENT_SHOWS = ['all', 'booked', 'new', 'alerts', 'owing', 'lapsed', 'followup'];
/** Who owes money is for those who may see invoices. */
const showsFor = (user) => PATIENT_SHOWS.filter((k) => k !== 'owing' || ['view', 'full'].includes(user.permissions?.['billing.invoices']));
const SHOW_WHERE = (tz) => ({
  booked: `EXISTS (SELECT 1 FROM appointments sa WHERE sa.clinic_id = cp.clinic_id AND sa.patient_id = p.id AND sa.status = 'confirmed' AND sa.starts_at > now())`,
  new: `cp.created_at >= (date_trunc('month', now() AT TIME ZONE '${tz}') AT TIME ZONE '${tz}')`,
  alerts: `(jsonb_array_length(cp.alerts) > 0 OR (p.account_id IS NOT NULL AND (coalesce(p.allergies, '') <> '' OR coalesce(p.conditions, '') <> '')))`,
  owing: `EXISTS (SELECT 1 FROM invoices si WHERE si.clinic_id = cp.clinic_id AND si.patient_id = p.id AND si.status = 'issued' AND si.total - si.credited - (si.paid - si.refunded) > 0.005)`,
  // Seen before, not for 6 months, and nothing booked.
  lapsed: `(EXISTS (SELECT 1 FROM appointments sa WHERE sa.clinic_id = cp.clinic_id AND sa.patient_id = p.id AND sa.status = 'completed')
           AND NOT EXISTS (SELECT 1 FROM appointments sa WHERE sa.clinic_id = cp.clinic_id AND sa.patient_id = p.id
                            AND ((sa.status = 'completed' AND sa.starts_at > now() - interval '6 months') OR sa.status IN ('arrived', 'in_treatment') OR (sa.status = 'confirmed' AND sa.starts_at > now()))))`,
  followup: `EXISTS (SELECT 1 FROM patient_recalls sr WHERE sr.clinic_id = cp.clinic_id AND sr.patient_id = p.id AND sr.status = 'due' AND sr.remind_on <= (now() AT TIME ZONE '${tz}')::date)`,
});

const EMAIL = `coalesce(p.email, CASE WHEN p.relation = 'self' THEN acc.email END, '')`;

/**
 * The patients the user can see, newest first, or those matching q by name, mobile (any part of the digits), email
 * (its start, or any part once there is an @) or patient ID, best matches first. One page of them, and how many there are in all.
 */
async function findPatients(clinic, user, { q = '', limit = 20, page = 1, show = 'all', counts: withCounts = false } = {}) {
  const scope = patientScope(user);
  const text = String(q ?? '').trim().slice(0, 60);
  const search = text.length >= 2;
  const num = digits(text);
  const params = [clinic.id];
  let where = 'cp.clinic_id = $1 AND p.removed_at IS NULL';
  let order = 'cp.created_at DESC';
  if (search) {
    params.push(`%${text.toLowerCase()}%`, num.length >= 3 ? `%${num}%` : null, text.toUpperCase());
    where += ` AND (lower(p.name) LIKE $2::text OR upper(p.patient_no) LIKE '%' || $4::text || '%'
             OR ($3::text IS NOT NULL AND regexp_replace(coalesce(p.mobile, acc.mobile, ''), '\\D', '', 'g') LIKE $3::text)
             OR (length($4::text) >= 3 AND lower(${EMAIL}) LIKE CASE WHEN position('@' IN $4::text) > 0 THEN $2::text ELSE substr($2::text, 2) END))`;
    order = 'upper(p.patient_no) = $4::text DESC, lower(p.name) LIKE substr($2::text, 2) DESC, lower(p.name) LIKE $2::text DESC, lower(p.name)';
  }
  if (scope === 'own') {
    params.push(await ownOf(user));
    where += ` AND ${OWN(params.length)}`;
  }
  const FROM = 'FROM clinic_patients cp JOIN patients p ON p.id = cp.patient_id LEFT JOIN patient_accounts acc ON acc.id = p.account_id';
  const conds = SHOW_WHERE(String(clinic.timezone || 'UTC').replace(/'/g, "''"));
  const shows = showsFor(user);
  const filter = shows.includes(show) && show !== 'all' ? show : 'all';
  let counts = null;
  if (withCounts) {
    // How many each filter would show, for this search: one pass over the same rows.
    const c = (await query(
      `SELECT count(*) AS "all", ${Object.entries(conds).filter(([k]) => shows.includes(k)).map(([k, w]) => `count(*) FILTER (WHERE ${w}) AS "${k}"`).join(', ')} ${FROM} WHERE ${where}`,
      params,
    )).rows[0];
    counts = Object.fromEntries(shows.map((k) => [k, Number(c[k])]));
  }
  if (filter !== 'all') where += ` AND ${conds[filter]}`;
  const total = counts ? counts[filter] : Number((await query(`SELECT count(*) AS n ${FROM} WHERE ${where}`, params)).rows[0].n);
  const pages = Math.max(1, Math.ceil(total / limit));
  const at = Math.min(Math.max(1, Math.floor(Number(page)) || 1), pages);
  const { rows } = await query(`${LIST_SELECT} WHERE ${where} ORDER BY ${order}, p.id LIMIT ${limit} OFFSET ${(at - 1) * limit}`, params);
  const today = clinicToday(clinic);
  return { patients: rows.map((r) => listItem(r, today)), total, page: at, pages, pageSize: limit, q: search ? text : '', show: filter, counts };
}

/** By name, mobile, email or patient ID, for the pickers. Twenty at most, best matches first. */
export async function searchPatients(clinic, user, q) {
  if (String(q ?? '').trim().length < 2) return [];
  return (await findPatients(clinic, user, { q, limit: 20 })).patients;
}

/** A line about a patient, as search results and the booking panel show them. */
const brief = (p) => ({ id: p.id, patientNo: p.patientNo, name: p.name, mobile: p.mobile, age: p.age, gender: p.gender, alerts: p.alerts.map((a) => a.label) });
// The list and search rows also carry the email, the guardian and the next and last visit, so the desk can tell people apart.
const LIST_SELECT = SELECT.replace('cp.created_at AS since,', `cp.created_at AS since,
         (SELECT min(a.starts_at) FROM appointments a WHERE a.clinic_id = cp.clinic_id AND a.patient_id = p.id AND a.status = 'confirmed' AND a.starts_at > now()) AS next_visit,
         (SELECT max(a.starts_at) FROM appointments a WHERE a.clinic_id = cp.clinic_id AND a.patient_id = p.id AND a.status IN ('completed', 'arrived', 'in_treatment')) AS last_visit,`);
const listItem = (r, today) => {
  const p = patientJson(r, today);
  return { ...brief(p), email: p.email, guardian: p.guardian?.name ?? null, portal: p.hasAccount, nextVisit: r.next_visit ?? null, lastVisit: r.last_visit ?? null };
};

/** The patient strip on the visit screens; access is checked on the appointment instead. */
export async function patientCard(clinic, id) {
  const r = (await query(`${SELECT} WHERE cp.clinic_id = $1 AND p.id = $2`, [clinic.id, id])).rows[0];
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that patient.');
  const p = patientJson(r, clinicToday(clinic));
  return { ...brief(p), dateOfBirth: p.dateOfBirth, email: p.email, guardian: p.guardian };
}

export async function patientBrief(clinic, user, id) {
  return brief(patientJson(await loadPatient(clinic, user, id), clinicToday(clinic)));
}

export const PATIENTS_PER_PAGE = 20;
/** The patients list (Patients page): one page of 20, newest first or matching q, narrowed by show; a page past the last gives the last. Counts per filter come with it. */
export async function listPatients(clinic, user, { q, page, show } = {}) {
  return findPatients(clinic, user, { q, page, show, limit: PATIENTS_PER_PAGE, counts: true });
}

// ---------------------------------------------------------------- register and edit
const text = (max, msg = `Use at most ${max} characters`) => z.string().trim().max(max, msg).default('');
// The desk form asks for the full name, as the patient portal does; first and last name still work for API callers.
const schema = z.object({
  name: z.string().trim().max(120, 'Use at most 120 characters').optional(),
  firstName: text(60),
  lastName: text(60),
  dateOfBirth: z.string({ error: 'Enter the date of birth' }).regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date of birth'),
  gender: text(30),
  govId: text(60),
  language: text(30),
  mobile: text(20),
  email: z.string().trim().toLowerCase().max(120).default('').refine((e) => !e || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e), 'Enter a valid email'),
  address: text(200),
  emergencyContact: text(120),
  prefs: z.object({ whatsapp: z.boolean().default(false), sms: z.boolean().default(false), email: z.boolean().default(false), marketing: z.boolean().default(false) }).default({}),
  guardianId: z.string().nullable().default(null),
  relation: z.enum([...RELATIONS.map((r) => r.key), 'self']).default('self'),
  alerts: z.array(z.object({
    id: z.string().max(40).optional(),
    kind: z.enum(ALERT_KINDS.map((k) => k.key)).default('other'),
    text: z.string().trim().min(1, 'Write the alert').max(80, 'Use at most 80 characters'),
  })).max(20, 'Use at most 20 alerts').default([]),
  privacyAccepted: z.boolean().default(false),
  notDuplicate: z.boolean().default(false),
});

/** The name and gender messages, given with any others the schema finds. Gender is required, as in the portal. */
function nameAndGender(b) {
  const fields = {};
  if (b.name !== undefined) {
    if (!String(b.name ?? '').trim()) fields.name = 'Enter the full name';
  } else {
    if (!String(b.firstName ?? '').trim()) fields.firstName = 'Enter the first name';
    if (!String(b.lastName ?? '').trim()) fields.lastName = 'Enter the last name';
  }
  if (!GENDERS.includes(b.gender)) fields.gender = 'Choose the gender';
  return fields;
}

// A patient's own contact: on the record, or on the account when they are its holder (not a family member on it).
const OWN_MOBILE = `coalesce(p.mobile, CASE WHEN p.relation = 'self' THEN acc.mobile END)`;
const OWN_EMAIL = `coalesce(p.email, CASE WHEN p.relation = 'self' THEN acc.email END)`;

/**
 * An email and a mobile belong to one patient of the clinic: 409 CONTACT_TAKEN, naming who has it. On an edit (`before`)
 * only what is being changed is checked, so older records that share a number can still be saved.
 */
async function refuseTakenContact(db, clinic, v, { id = null, before = null } = {}) {
  const mobile = digits(v.mobile) !== digits(before?.mobile) ? digits(v.mobile) : '';
  const email = v.email !== String(before?.email ?? '').toLowerCase() ? v.email : '';
  if (!mobile && !email) return;
  const { rows } = await db.query(
    `SELECT x.*, g.name AS guardian_name, g.patient_no AS guardian_no FROM (
       SELECT p.id, p.name, p.patient_no, p.guardian_id, cp.created_at,
              $2 <> '' AND regexp_replace(coalesce(${OWN_MOBILE}, ''), '\\D', '', 'g') = $2 AS same_mobile,
              $3 <> '' AND lower(coalesce(${OWN_EMAIL}, '')) = $3 AS same_email
         FROM clinic_patients cp JOIN patients p ON p.id = cp.patient_id
         LEFT JOIN patient_accounts acc ON acc.id = p.account_id AND acc.closed_at IS NULL
        WHERE cp.clinic_id = $1 AND p.removed_at IS NULL AND ($4::uuid IS NULL OR p.id <> $4)
     ) x LEFT JOIN patients g ON g.id = x.guardian_id WHERE x.same_mobile OR x.same_email ORDER BY x.created_at LIMIT 5`,
    [clinic.id, mobile, email, id],
  );
  if (!rows.length) return;
  const fields = {};
  for (const [k, same] of [['mobile', 'same_mobile'], ['email', 'same_email']]) {
    const r = rows.find((x) => x[same]);
    if (r) fields[k] = `Already used by ${r.name} (${r.patient_no})`;
  }
  throw new HttpError(409, 'CONTACT_TAKEN', 'Another patient here already has this email or mobile.', {
    fields,
    candidates: rows.map((r) => ({
      id: r.id, name: r.name, patientNo: r.patient_no, has: [r.same_email && 'email', r.same_mobile && 'mobile'].filter(Boolean),
      guardian: r.guardian_id ? { id: r.guardian_id, name: r.guardian_name, patientNo: r.guardian_no } : null,
    })),
  });
}
/** One registration or change of contact at a time per clinic, so two people saving at once can't both use a number. */
const lockContacts = (t, clinic) => t.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`patient-contacts:${clinic.id}`]);

async function checkPatient(clinic, user, body, { id = null, needsEmail = false } = {}) {
  const first = nameAndGender(body ?? {});
  let v;
  try {
    v = parse(schema, body);
  } catch (err) {
    if (err.code === 'VALIDATION') err.extra.fields = { ...first, ...err.extra.fields };
    throw err;
  }
  const fields = { ...first };
  const today = clinicToday(clinic);
  if (v.dateOfBirth > today || v.dateOfBirth < '1900-01-01') fields.dateOfBirth = 'Enter a real date of birth';
  const age = ageOn(v.dateOfBirth, today);
  if (v.mobile?.startsWith('+')) {
    // From the box with the country code in front: checked against that country's rules.
    const checked = checkPhone(v.mobile, { mobile: true });
    if (checked.error) fields.mobile = checked.error;
    else v.mobile = checked.phone;
  } else if (v.mobile) {
    const n = digits(v.mobile);
    if (n.length < 8 || n.length > 15) fields.mobile = 'Enter a valid mobile number';
    // Stored like the portal stores them: '+91 98450 31001'.
    else if (n.length === 10 && !v.mobile.startsWith('+')) v.mobile = `+91 ${n.slice(0, 5)} ${n.slice(5)}`;
    else if (n.length === 12 && n.startsWith('91')) v.mobile = `+91 ${n.slice(2, 7)} ${n.slice(7)}`;
    else v.mobile = `+${n}`;
  }
  if (v.guardianId) {
    if (!isUuid(v.guardianId) || v.guardianId === id) fields.guardianId = 'Choose the guardian from the clinic’s patients';
    else {
      const g = (await query(
        `SELECT ${OWN_MOBILE} AS mobile, ${OWN_EMAIL} AS email FROM clinic_patients cp JOIN patients p ON p.id = cp.patient_id
           LEFT JOIN patient_accounts acc ON acc.id = p.account_id AND acc.closed_at IS NULL WHERE cp.clinic_id = $1 AND cp.patient_id = $2`,
        [clinic.id, v.guardianId],
      )).rows[0];
      if (!g) fields.guardianId = 'Choose the guardian from the clinic’s patients';
      else {
        // The guardian's own contact typed for a family member: left empty, so messages go to the guardian and it is kept once.
        if (v.mobile && digits(v.mobile) === digits(g.mobile)) v.mobile = '';
        if (v.email && v.email === String(g.email ?? '').toLowerCase()) v.email = '';
      }
    }
    if (v.relation === 'self') v.relation = 'child';
  } else {
    v.relation = 'self';
    if (age != null && age < 18) fields.guardianId = 'A patient under 18 needs a guardian. Link one, or register the guardian first.';
  }
  if (!v.mobile && !v.guardianId && !id) fields.mobile = 'Enter the mobile number';
  // Their sign-in goes to the email. A family member has none of their own.
  const problem = needsEmail && !v.guardianId ? signInEmailProblem(v.email) : null;
  if (problem) fields.email = problem;
  if (Object.keys(fields).length) throw validationError(fields);
  v.name = (v.name ?? `${v.firstName} ${v.lastName}`).replace(/\s+/g, ' ').trim();
  v.prefs = { whatsapp: !!v.prefs.whatsapp, sms: !!v.prefs.sms, email: !!v.prefs.email, marketing: !!v.prefs.marketing };
  v.alerts = v.alerts.map((a) => ({ id: a.id && !String(a.id).startsWith('reported') ? a.id : crypto.randomBytes(4).toString('hex'), kind: a.kind, text: a.text }));
  return v;
}

/** Someone the clinic already has with the same mobile and date of birth, or the same name and date of birth. */
async function duplicatesOf(clinic, v, id = null) {
  const { rows } = await query(
    `SELECT p.id, p.name, p.patient_no, g.id AS guardian_id, g.name AS guardian_name, g.patient_no AS guardian_no,
            (SELECT max(a.starts_at) FROM appointments a WHERE a.patient_id = p.id AND a.clinic_id = $1 AND a.status IN ('completed', 'arrived', 'in_treatment')) AS last_visit
       FROM clinic_patients cp JOIN patients p ON p.id = cp.patient_id LEFT JOIN patient_accounts acc ON acc.id = p.account_id
       LEFT JOIN patients g ON g.id = p.guardian_id
      WHERE cp.clinic_id = $1 AND p.removed_at IS NULL AND p.date_of_birth = $2::date AND ($5::uuid IS NULL OR p.id <> $5)
        AND (lower(p.name) = lower($3) OR ($4 <> '' AND right(regexp_replace(coalesce(p.mobile, acc.mobile, ''), '\\D', '', 'g'), 10) = right($4, 10)))
      LIMIT 3`,
    [clinic.id, v.dateOfBirth, v.name, digits(v.mobile), id],
  );
  return rows.map((r) => ({
    id: r.id, name: r.name, patientNo: r.patient_no, lastVisit: r.last_visit,
    // FD-19 "Add as family": link the new patient to the same guardian, or to this patient.
    guardian: r.guardian_id ? { id: r.guardian_id, name: r.guardian_name, patientNo: r.guardian_no } : null,
  }));
}

/** Records that the patient accepted the clinic's current privacy notice, captured at the desk. */
async function capturePrivacy(t, clinic, user, patientId) {
  await ensureStarterForms(clinic.id);
  const f = (await t.query(`SELECT * FROM clinic_forms WHERE clinic_id = $1 AND key = 'privacy_notice'`, [clinic.id])).rows[0];
  await t.query(
    `INSERT INTO patient_form_responses (clinic_id, patient_id, form_id, form_key, title, version, kind, body, captured_by)
     VALUES ($1, $2, $3, 'privacy_notice', $4, $5, 'consent', $6, $7)`,
    [clinic.id, patientId, f?.id ?? null, f?.title ?? 'Privacy notice', f?.version ?? 'v1', f?.body ?? '', user.id],
  );
}

/** Emails the password of an account made (or moved to another email) at the desk. Returns { status: 'sent' | 'failed', email }. */
async function sendSignIn(clinic, { account, tempPassword }) {
  try {
    const { status } = await sendWelcome(account, tempPassword, clinic.display_name, { desk: true });
    return { status: status === 'failed' ? 'failed' : 'sent', email: account.email };
  } catch (err) {
    console.error('welcome email failed', err);
    return { status: 'failed', email: account.email };
  }
}

/** POST /patients. Returns { patient, signIn }: signIn is { status: 'sent' | 'failed' | 'exists', email }, or null for a family member. */
export async function registerPatient({ clinic, user, ip }, body) {
  requirePatientEdit(user);
  const v = await checkPatient(clinic, user, body, { needsEmail: true });
  await refuseTakenContact({ query }, clinic, v); // before asking about a possible duplicate: "not the same" can't get past it
  if (!v.notDuplicate) {
    const dup = await duplicatesOf(clinic, v);
    if (dup.length) throw new HttpError(409, 'POSSIBLE_DUPLICATE', 'This may be a patient the clinic already has.', { candidates: dup });
  }
  const { id, made } = await tx(async (t) => {
    await lockContacts(t, clinic);
    await refuseTakenContact(t, clinic, v);
    const made = v.guardianId ? null : await createAccountAtDesk(t, { email: v.email, mobile: v.mobile, prefs: v.prefs, clinicId: clinic.id });
    // With an account the email is the account's, so a change the patient makes in the portal shows here too.
    const { rows: [p] } = await t.query(
      `INSERT INTO patients (clinic_id, relation, name, date_of_birth, gender, address, mobile, email, gov_id, language, emergency_contact, guardian_id, account_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id, patient_no`,
      [clinic.id, v.relation, v.name, v.dateOfBirth, v.gender || null, v.address || null, v.mobile || null, made ? null : v.email || null, v.govId || null,
        v.language || null, v.emergencyContact || null, v.guardianId, made?.account.id ?? null],
    );
    await t.query(
      'INSERT INTO clinic_patients (clinic_id, patient_id, alerts, prefs, registered_by) VALUES ($1, $2, $3, $4, $5)',
      [clinic.id, p.id, JSON.stringify(v.alerts), JSON.stringify(v.prefs), user.id],
    );
    if (v.privacyAccepted) await capturePrivacy(t, clinic, user, p.id);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'patient.registered', clinicId: clinic.id, targetType: 'patient', targetId: p.id, ip, meta: { patientNo: p.patient_no, ...(made ? { portalAccount: true } : {}) } }, t);
    return { id: p.id, made };
  });
  const signIn = made ? await sendSignIn(clinic, made) : v.guardianId ? null : { status: 'exists', email: v.email };
  return { patient: patientJson(await loadPatient(clinic, user, id), clinicToday(clinic)), signIn };
}

const LABELS = {
  name: 'Name', dateOfBirth: 'Date of birth', gender: 'Sex / gender', govId: 'Government ID', language: 'Language', mobile: 'Mobile', email: 'Email',
  address: 'Address', emergencyContact: 'Emergency contact', prefs: 'Reminders', guardianId: 'Guardian', relation: 'Relationship', alerts: 'Medical alerts',
};

/** PUT /patients/:id. Returns { changed, patient, signIn }: signIn as for registerPatient, or { status: 'closed' }, or null. */
export async function updatePatient({ clinic, user, ip }, id, body) {
  requirePatientEdit(user);
  const r = await loadPatient(clinic, user, id);
  const v = await checkPatient(clinic, user, body, { id, needsEmail: r.desk_managed });
  const before = patientJson(r, clinicToday(clinic));
  // Once they have signed in, a portal patient's mobile and email are their account's: they change those in the portal.
  const theirs = r.has_account && !r.desk_managed;
  if (theirs) {
    v.mobile = before.mobile;
    v.email = before.email;
  }
  await refuseTakenContact({ query }, clinic, v, { id, before });
  if (!v.notDuplicate) {
    const dup = await duplicatesOf(clinic, v, id);
    if (dup.length && (before.name !== v.name || before.dateOfBirth !== v.dateOfBirth)) {
      throw new HttpError(409, 'POSSIBLE_DUPLICATE', 'This may be a patient the clinic already has.', { candidates: dup });
    }
  }
  const ownAlerts = before.alerts.filter((a) => !a.reported).map(({ id: aid, kind, text: t }) => ({ id: aid, kind, text: t }));
  const now = { ...v, guardianId: v.guardianId, alerts: v.alerts };
  const was = { ...before, guardianId: before.guardian?.id ?? null, alerts: ownAlerts };
  const changed = Object.keys(LABELS).filter((k) => JSON.stringify(was[k] ?? '') !== JSON.stringify(now[k] ?? '')).map((k) => LABELS[k]);
  const list = [...new Set(changed)];
  let moved = null;
  let closed = false;
  if (list.length || (v.privacyAccepted && !(await privacySigned(clinic, id)))) {
    await tx(async (t) => {
      await lockContacts(t, clinic);
      await refuseTakenContact(t, clinic, v, { id, before });
      if (r.desk_managed && v.guardianId) {
        // Now someone's family member, who has no sign-in of their own.
        await closeAccountAtDesk(t, r.account_id, clinic.id);
        closed = true;
      } else if (r.desk_managed) {
        moved = await updateAccountAtDesk(t, r.account_id, { email: v.email, mobile: v.mobile, prefs: v.prefs, clinicId: clinic.id });
      }
      await t.query(
        `UPDATE patients SET name = $2, date_of_birth = $3, gender = $4, address = $5, mobile = $6, email = $7, gov_id = $8, language = $9,
                emergency_contact = $10, guardian_id = $11, relation = $12, updated_at = now() WHERE id = $1`,
        [id, v.name, v.dateOfBirth, v.gender || null, v.address || null, theirs ? r.mobile : v.mobile || null, r.has_account && !closed ? r.email : v.email || null,
          v.govId || null, v.language || null, v.emergencyContact || null, v.guardianId, r.account_id && !v.guardianId ? r.relation : v.relation],
      );
      await t.query('UPDATE clinic_patients SET alerts = $3, prefs = $4, updated_at = now() WHERE clinic_id = $1 AND patient_id = $2', [
        clinic.id, id, JSON.stringify(v.alerts), JSON.stringify(v.prefs),
      ]);
      if (v.privacyAccepted && !(await privacySigned(clinic, id, t))) {
        await capturePrivacy(t, clinic, user, id);
        list.push('Privacy notice accepted');
      }
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'patient.updated', clinicId: clinic.id, targetType: 'patient', targetId: id, ip, meta: { changed: list } }, t);
    });
  }
  const signIn = moved?.tempPassword ? await sendSignIn(clinic, moved) : closed ? { status: 'closed' } : null;
  return { changed: list, patient: patientJson(await loadPatient(clinic, user, id), clinicToday(clinic)), signIn };
}

async function privacySigned(clinic, patientId, db = { query }) {
  return (await db.query(
    `SELECT 1 FROM patient_form_responses r JOIN clinic_forms f ON f.clinic_id = r.clinic_id AND f.key = r.form_key AND f.version = r.version
      WHERE r.clinic_id = $1 AND r.patient_id = $2 AND r.form_key = 'privacy_notice'`,
    [clinic.id, patientId],
  )).rows.length > 0;
}

// ---------------------------------------------------------------- the record (R05)
const STATUS_LABEL = {
  confirmed: 'Scheduled', arrived: 'Arrived', in_treatment: 'In treatment', completed: 'Completed', no_show: 'No-show', cancelled: 'Cancelled', held: 'Held online',
};
export const statusLabel = (s) => STATUS_LABEL[s] ?? s;

export async function patientRecord(clinic, user, id) {
  const r = await loadPatient(clinic, user, id);
  const today = clinicToday(clinic);
  const patient = patientJson(r, today);
  const [appointments, family, signed, forms, consents] = await Promise.all([
    query(
      `SELECT a.id, a.ref, a.status, a.starts_at, a.ends_at, a.source, a.series_no, a.series_of, a.cancel_reason, a.reason, a.intake, coalesce(a.service_label, s.name) AS service,
              coalesce(u.display_name, u.name) AS practitioner, b.name AS booked_by, a.practitioner_id,
              v.notes_signed_at, v.complaint, v.notes, v.diagnoses, v.restricted, v.author_id
         FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinic_users u ON u.id = a.practitioner_id
         LEFT JOIN visits v ON v.appointment_id = a.id LEFT JOIN clinic_users b ON b.id = a.booked_by
        WHERE a.clinic_id = $1 AND a.patient_id = $2 AND a.status NOT IN ('held', 'released') ORDER BY a.starts_at DESC LIMIT 100`,
      [clinic.id, id],
    ),
    // Their guardian, the people they are guardian of, and (portal) the others on the same account, if the clinic has them.
    query(
      `SELECT p.id, p.name, p.patient_no, p.relation, to_char(p.date_of_birth, 'YYYY-MM-DD') AS dob,
              CASE WHEN p.id = $3 THEN 'guardian' WHEN p.guardian_id = $2 THEN 'dependent' ELSE 'account' END AS link
         FROM patients p JOIN clinic_patients cp ON cp.patient_id = p.id AND cp.clinic_id = $1
        WHERE p.removed_at IS NULL AND p.id <> $2
          AND (p.id = $3 OR p.guardian_id = $2 OR ($4::uuid IS NOT NULL AND p.account_id = $4))
        ORDER BY p.name`,
      [clinic.id, id, r.guardian_id, r.account_id],
    ),
    query(
      `SELECT r.id, r.title, r.version, r.kind, r.signed_at, r.signed_name, r.form_key, coalesce(u.name, 'Patient') AS captured_by
         FROM patient_form_responses r LEFT JOIN clinic_users u ON u.id = r.captured_by
        WHERE r.clinic_id = $1 AND r.patient_id = $2 ORDER BY r.signed_at DESC`,
      [clinic.id, id],
    ),
    query(`SELECT id, key, title, version, kind, timing FROM clinic_forms WHERE clinic_id = $1 AND status = 'ready' ORDER BY kind = 'consent', created_at`, [clinic.id]),
    // What the patient agreed to when booking online (the latest of each).
    r.account_id
      ? query(`SELECT DISTINCT ON (kind) kind, detail, given_at FROM patient_consents WHERE clinic_id = $1 AND account_id = $2 ORDER BY kind, given_at DESC`, [clinic.id, r.account_id])
      : { rows: [] },
  ]);
  // Signed notes for those who may read them; a restricted note stays closed to others (CL-15).
  const view = user.permissions?.['clinical.view'];
  const mine = view === 'own' ? await ownIds(user) : [];
  const restricted = user.permissions?.['clinical.restricted'] ?? 'none';
  const noteOf = (a) => {
    if (!a.notes_signed_at || !(view === 'all' || mine.includes(a.practitioner_id))) return null;
    const hidden = a.restricted && !(restricted === 'all' || (restricted === 'author' && a.author_id === user.id));
    const dx = (a.diagnoses ?? []).map((d) => d.label ?? d.name ?? d.text ?? (typeof d === 'string' ? d : '')).filter(Boolean);
    return { restricted: !!hidden, diagnoses: hidden ? [] : dx, complaint: hidden ? '' : a.complaint ?? '', notes: hidden ? '' : a.notes ?? '' };
  };
  const signedKeys = new Set(signed.rows.map((s) => `${s.form_key}@${s.version}`));
  const relationLabel = (rel) => RELATIONS.find((x) => x.key === rel)?.label.replace(/ of$/, '').toLowerCase() ?? rel;
  const billing = ['view', 'full'].includes(user.permissions?.['billing.invoices']) ? await patientBalance(clinic, id) : null;
  const urgent = (await query(
    `SELECT r.id, r.created_at, r.problem, r.pain, r.description, r.status, r.outcome, u.name AS by_name FROM urgent_requests r LEFT JOIN clinic_users u ON u.id = r.handled_by
      WHERE r.clinic_id = $1 AND r.patient_id = $2 ORDER BY r.created_at DESC LIMIT 10`,
    [clinic.id, id],
  )).rows;
  return {
    patient,
    billing,
    messages: await patientMessages(clinic, id),
    measurements: await measurementsOf(clinic, user, id),
    appointments: appointments.rows.map((a) => ({
      id: a.id, ref: a.ref, status: a.status, statusLabel: statusLabel(a.status), startsAt: a.starts_at, endsAt: a.ends_at, service: a.service,
      practitioner: a.practitioner, source: a.source, bookedBy: a.booked_by, series: a.series_of ? `${a.series_no} of ${a.series_of}` : null,
      cancelReason: a.cancel_reason, reason: a.reason ?? '', note: noteOf(a),
      intake: a.intake && (a.intake.allergies || a.intake.conditions) ? { allergies: a.intake.allergies ?? '', conditions: a.intake.conditions ?? '' } : null,
    })),
    // "Need to be seen today?" requests, with what the clinic did about each.
    urgentRequests: urgent.map((u) => ({ id: u.id, at: u.created_at, problem: u.problem, pain: u.pain, description: u.description, status: u.status, outcome: u.outcome ?? '', by: u.by_name })),
    onlineConsents: consents.rows.map((c) => ({ kind: c.kind, detail: c.detail, givenAt: c.given_at })),
    family: family.rows.map((f) => ({
      id: f.id, name: f.name, patientNo: f.patient_no, age: ageOn(f.dob, today),
      label: f.link === 'guardian' ? 'guardian' : f.link === 'dependent' ? relationLabel(f.relation) : f.relation === 'self' ? 'account holder' : relationLabel(f.relation),
    })),
    forms: {
      signed: signed.rows.map((s) => ({ id: s.id, title: s.title, version: s.version, kind: s.kind, signedAt: s.signed_at, signedName: s.signed_name, capturedBy: s.captured_by })),
      // Once-per-patient forms still to fill (per-booking forms are asked for on each booking).
      due: forms.rows.filter((f) => ['before_first_visit', 'first_session'].includes(f.timing) && !signedKeys.has(`${f.key}@${f.version}`))
        .map((f) => ({ id: f.id, title: f.title, kind: f.kind, version: f.version })),
    },
  };
}

/** The form the desk opens for the patient to fill in on a tablet ("Fill now"). */
async function deskFormOf(clinic, user, patientId, formId, appointment = null) {
  await ensureStarterForms(clinic.id);
  const r = await loadPatient(clinic, user, patientId);
  const f = isUuid(formId) ? (await query(`SELECT * FROM clinic_forms WHERE clinic_id = $1 AND id = $2 AND status = 'ready'`, [clinic.id, formId])).rows[0] : null;
  if (!f) throw new HttpError(404, 'NOT_FOUND', 'That form isn’t available.');
  const appointmentId = isUuid(appointment)
    ? (await query('SELECT id FROM appointments WHERE id = $1 AND clinic_id = $2 AND patient_id = $3', [appointment, clinic.id, r.id])).rows[0]?.id ?? null
    : null;
  // Once per patient (per version), or once per visit for "before procedures" and "every visit".
  const done = ONCE.includes(f.timing)
    ? (await query('SELECT 1 FROM patient_form_responses WHERE clinic_id = $1 AND patient_id = $2 AND form_key = $3 AND version = $4', [clinic.id, r.id, f.key, f.version])).rows.length > 0
    : !!appointmentId && (await query('SELECT 1 FROM patient_form_responses WHERE clinic_id = $1 AND appointment_id = $2 AND form_key = $3', [clinic.id, appointmentId, f.key])).rows.length > 0;
  return { r, f, done, appointmentId };
}

/** GET /patients/:id/signed-forms/:responseId: a form as the patient filled it in, logged. */
export async function signedPatientForm({ clinic, user, ip }, patientId, responseId) {
  const r = await loadPatient(clinic, user, patientId);
  const form = await signedFormJson(responseId, 'r.clinic_id = $2 AND r.patient_id = $3', [clinic.id, r.id]);
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'patient.form_viewed', clinicId: clinic.id, targetType: 'patient', targetId: r.id, ip, meta: { form: form.title, version: form.version } });
  return { form };
}

export async function deskForm(clinic, user, patientId, formId, appointment) {
  const { r, f, done } = await deskFormOf(clinic, user, patientId, formId, appointment);
  return {
    form: { id: f.id, title: f.title, kind: f.kind, version: f.version, body: f.body, questions: f.questions },
    patient: { id: r.id, name: r.name, patientNo: r.patient_no },
    done,
  };
}

/** Saves what the patient filled in at the desk; the response records who on the staff captured it. */
export async function submitDeskForm({ clinic, user, ip }, patientId, formId, body) {
  // The desk, or a nurse or assistant ("Record vitals and intake") completing the forms at check-in.
  if (user.permissions?.['clinical.vitals'] !== true) requirePatientEdit(user);
  const { r, f, done, appointmentId } = await deskFormOf(clinic, user, patientId, formId, body?.appointmentId);
  if (done) throw new HttpError(409, 'ALREADY_DONE', 'This form is already filled in.');
  const { answers, signedName } = checkAnswers(f, body);
  await query(
    `INSERT INTO patient_form_responses (clinic_id, patient_id, form_id, form_key, title, version, kind, body, answers, signed_name, captured_by, appointment_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [clinic.id, r.id, f.id, f.key, f.title, f.version, f.kind, f.body, JSON.stringify(answers), f.kind === 'consent' ? signedName : null, user.id, appointmentId],
  );
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'patient.form_captured', clinicId: clinic.id, targetType: 'patient', targetId: r.id, ip, meta: { form: f.title, version: f.version } });
  return { ok: true };
}
