// FD-23: the desk sends a self-registration link (R04 "or send a link"); the patient fills in their details on their
// phone and becomes one of the clinic's patients. A link works once and for 7 days. When the clinic already has
// someone with the same mobile (or name) and date of birth, nothing is changed: the desk sees the match instead.
import { z } from 'zod';
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { checkPhone } from '../lib/phone.js';
import { itemsOf } from '../lib/portalAlerts.js';
import { channelStatus, sendEmail, sendSms } from '../lib/messaging.js';
import { renderEmail } from '../lib/emailTemplate.js';
import { ensureStarterForms } from './clinicForms.js';
import { GENDERS } from './patients.js';
import { clinicToday } from './staff.js';

const DAYS = 7;
const digits = (s) => String(s ?? '').replace(/\D/g, '');
const linkOf = (token) => `${config.clinicAppUrl}/register/${token}`;

/** Stored like the desk and the portal store them: '+91 98450 31001'. Null when it isn't a mobile number. */
function normalMobile(raw) {
  const n = digits(raw);
  if (n.length < 8 || n.length > 15) return null;
  if (n.length === 10 && !String(raw).trim().startsWith('+')) return `+91 ${n.slice(0, 5)} ${n.slice(5)}`;
  if (n.length === 12 && n.startsWith('91')) return `+91 ${n.slice(2, 7)} ${n.slice(7)}`;
  return `+${n}`;
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** POST /self-registrations { to }: an email address, or a mobile number when SMS is connected. */
export async function sendSelfRegistration({ clinic, user, ip }, body) {
  if (user.permissions?.['patients.edit'] !== true) throw new HttpError(403, 'FORBIDDEN', 'Your role can’t register patients.');
  const to = String(body?.to ?? '').trim();
  const channel = EMAIL.test(to) ? 'email' : 'sms';
  const smsOn = channelStatus().sms !== 'off';
  const address = channel === 'email' ? to.toLowerCase() : normalMobile(to);
  if (!address) throw validationError({ to: smsOn ? 'Enter the patient’s mobile number or email' : 'Enter the patient’s email' });
  if (channel === 'sms' && !smsOn) throw validationError({ to: 'SMS isn’t connected yet: enter the patient’s email' });
  const token = randomToken(24);
  const row = (await query(
    `INSERT INTO patient_self_registrations (clinic_id, token_hash, channel, sent_to, sent_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6)) RETURNING id`,
    [clinic.id, sha256(token), channel, address, user.id, DAYS],
  )).rows[0];
  const text = `${clinic.display_name} asks you to fill in your details before your visit: ${linkOf(token)} (the link works for ${DAYS} days).`;
  const sent = channel === 'email'
    ? await sendEmail({
      to: address, clinicId: clinic.id, template: 'self_registration', sentBy: user.id, subject: `Your details for ${clinic.display_name}`, text,
      html: renderEmail({
        subject: `Your details for ${clinic.display_name}`,
        preheader: 'Fill in your details before your visit: it takes about 2 minutes.',
        eyebrow: clinic.display_name,
        heading: 'Fill in your details before your visit',
        paragraphs: [`${clinic.display_name} asks you to fill in your details, so the front desk is ready for you when you arrive. It takes about 2 minutes.`],
        button: { label: 'Fill in my details', url: linkOf(token) },
        note: `The link works for ${DAYS} days. If you didn’t expect this, you can ignore this email.`,
        sender: [clinic.display_name, clinic.phone].filter(Boolean).join(' · '),
      }).html,
    })
    : await sendSms({ to: address, clinicId: clinic.id, template: 'self_registration', sentBy: user.id, body: text });
  if (sent.status === 'failed') throw new HttpError(502, 'NOT_SENT', 'The link couldn’t be sent. Check the address and try again.');
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'patient.registration_link_sent', clinicId: clinic.id, targetType: 'registration', targetId: row.id, ip, meta: { channel } });
  return { sentTo: address, channel, ...(config.isProd ? {} : { link: linkOf(token) }) };
}

async function loadLink(token) {
  const r = /^[A-Za-z0-9_-]{20,100}$/.test(String(token)) && (await query(
    `SELECT r.*, c.display_name, c.phone, c.status AS clinic_status, c.timezone, coalesce(c.address_country, c.country) AS clinic_country FROM patient_self_registrations r JOIN clinics c ON c.id = r.clinic_id WHERE r.token_hash = $1`,
    [sha256(token)],
  )).rows[0];
  if (!r || r.clinic_status === 'suspended') throw new HttpError(404, 'LINK_INVALID', 'This registration link isn’t valid. Ask the clinic to send a new one.');
  if (r.completed_at) throw new HttpError(409, 'LINK_USED', `You’ve already sent your details to ${r.display_name}. Thank you.`);
  if (new Date(r.expires_at) < new Date()) throw new HttpError(410, 'LINK_EXPIRED', `This link has expired. Ask ${r.display_name} to send a new one.`);
  return r;
}

/** GET /portal/register/:token: what the page shows. */
export async function selfRegistrationForm(token) {
  const r = await loadLink(token);
  await ensureStarterForms(r.clinic_id);
  const privacy = (await query(`SELECT title, version, body FROM clinic_forms WHERE clinic_id = $1 AND key = 'privacy_notice'`, [r.clinic_id])).rows[0];
  return {
    clinic: { name: r.display_name, phone: r.phone ?? '', country: r.clinic_country ?? null },
    prefill: r.channel === 'email' ? { email: r.sent_to } : { mobile: r.sent_to },
    genders: GENDERS,
    privacy: privacy ? { title: privacy.title, version: privacy.version, body: privacy.body } : null,
  };
}

const text = (max) => z.string().trim().max(max, `Use at most ${max} characters`).default('');
const schema = z.object({
  firstName: z.string({ error: 'Enter your first name' }).trim().min(1, 'Enter your first name').max(60, 'Use at most 60 characters'),
  lastName: z.string({ error: 'Enter your last name' }).trim().min(1, 'Enter your last name').max(60, 'Use at most 60 characters'),
  dateOfBirth: z.string({ error: 'Enter your date of birth' }).regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter your date of birth'),
  gender: text(30),
  mobile: text(20),
  email: z.string().trim().toLowerCase().max(120).default('').refine((e) => !e || EMAIL.test(e), 'Enter a valid email'),
  address: text(200),
  emergencyContact: text(120),
  allergies: text(300),
  conditions: text(500),
  privacyAccepted: z.literal(true, { error: 'Agree to the privacy notice to continue' }),
});

/** POST /portal/register/:token: the patient's details. */
export async function submitSelfRegistration(token, body, ip) {
  const r = await loadLink(token);
  const v = parse(schema, body ?? {});
  const fields = {};
  const today = clinicToday({ timezone: r.timezone });
  if (v.dateOfBirth > today || v.dateOfBirth < '1900-01-01') fields.dateOfBirth = 'Enter your real date of birth';
  const [y, m, d] = v.dateOfBirth.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  const age = ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
  if (!fields.dateOfBirth && age < 18) fields.dateOfBirth = 'Under 18: ask a parent or guardian to register you, or register at the clinic.';
  // The form sends it with its country code ("+44 7911 123456"), checked against that country's rules.
  const checked = v.mobile.startsWith('+') ? checkPhone(v.mobile, { mobile: true }) : null;
  const mobile = checked ? checked.phone ?? null : v.mobile ? normalMobile(v.mobile) : null;
  if (!v.mobile) fields.mobile = 'Enter your mobile number';
  else if (checked?.error) fields.mobile = checked.error;
  else if (!mobile) fields.mobile = 'Enter a valid mobile number';
  if (v.gender && !GENDERS.includes(v.gender)) fields.gender = 'Choose from the list';
  if (Object.keys(fields).length) throw validationError(fields);
  const name = `${v.firstName} ${v.lastName}`.replace(/\s+/g, ' ');
  const out = await tx(async (t) => {
    // Once only, even if the form is sent twice at the same moment.
    const claimed = await t.query('UPDATE patient_self_registrations SET completed_at = now() WHERE id = $1 AND completed_at IS NULL RETURNING id', [r.id]);
    if (!claimed.rowCount) throw new HttpError(409, 'LINK_USED', `You’ve already sent your details to ${r.display_name}. Thank you.`);
    const same = (await t.query(
      `SELECT p.id FROM clinic_patients cp JOIN patients p ON p.id = cp.patient_id LEFT JOIN patient_accounts acc ON acc.id = p.account_id
        WHERE cp.clinic_id = $1 AND p.removed_at IS NULL AND p.date_of_birth = $2::date
          AND (lower(p.name) = lower($3) OR right(regexp_replace(coalesce(p.mobile, acc.mobile, ''), '\\D', '', 'g'), 10) = right($4, 10))
        LIMIT 1`,
      [r.clinic_id, v.dateOfBirth, name, digits(mobile)],
    )).rows[0];
    // One alert per item, as the desk's own form saves them.
    const alerts = [['allergy', v.allergies], ['condition', v.conditions]]
      .flatMap(([kind, x]) => itemsOf(x).slice(0, 10).map((item, i) => ({ id: sha256(`${r.id}:${kind}:${i}`).slice(0, 8), kind, text: item.slice(0, 80) })));
    if (same) {
      // Already a patient: what they typed isn't lost. New health answers become alerts, and empty details are filled in.
      const cp = (await t.query('SELECT alerts FROM clinic_patients WHERE clinic_id = $1 AND patient_id = $2 FOR UPDATE', [r.clinic_id, same.id])).rows[0];
      const known = new Set((cp?.alerts ?? []).map((a) => String(a.text).trim().toLowerCase()));
      const fresh = alerts.filter((a) => !known.has(a.text.toLowerCase()));
      if (fresh.length) await t.query('UPDATE clinic_patients SET alerts = $3, updated_at = now() WHERE clinic_id = $1 AND patient_id = $2', [r.clinic_id, same.id, JSON.stringify([...(cp?.alerts ?? []), ...fresh].slice(0, 20))]);
      await t.query(
        `UPDATE patients SET email = coalesce(email, $2), address = coalesce(address, $3), emergency_contact = coalesce(emergency_contact, $4), gender = coalesce(gender, $5), updated_at = now()
          WHERE id = $1 AND account_id IS NULL`,
        [same.id, v.email || null, v.address || null, v.emergencyContact || null, v.gender || null],
      );
      await t.query('UPDATE patient_self_registrations SET patient_id = $2, matched = true WHERE id = $1', [r.id, same.id]);
      await audit({ actorType: 'patient', action: 'patient.self_registered', clinicId: r.clinic_id, targetType: 'patient', targetId: same.id, ip, meta: { matched: true } }, t);
      return { matched: true };
    }
    const prefs = { whatsapp: true, sms: false, email: !!v.email, marketing: false };
    const { rows: [p] } = await t.query(
      `INSERT INTO patients (clinic_id, relation, name, date_of_birth, gender, address, mobile, email, emergency_contact)
       VALUES ($1, 'self', $2, $3, $4, $5, $6, $7, $8) RETURNING id, patient_no`,
      [r.clinic_id, name, v.dateOfBirth, v.gender || null, v.address || null, mobile, v.email || null, v.emergencyContact || null],
    );
    await t.query('INSERT INTO clinic_patients (clinic_id, patient_id, alerts, prefs) VALUES ($1, $2, $3, $4)', [r.clinic_id, p.id, JSON.stringify(alerts), JSON.stringify(prefs)]);
    const f = (await t.query(`SELECT * FROM clinic_forms WHERE clinic_id = $1 AND key = 'privacy_notice'`, [r.clinic_id])).rows[0];
    await t.query(
      `INSERT INTO patient_form_responses (clinic_id, patient_id, form_id, form_key, title, version, kind, body, signed_name)
       VALUES ($1, $2, $3, 'privacy_notice', $4, $5, 'consent', $6, $7)`,
      [r.clinic_id, p.id, f?.id ?? null, f?.title ?? 'Privacy notice', f?.version ?? 'v1', f?.body ?? '', name],
    );
    await t.query('UPDATE patient_self_registrations SET patient_id = $2 WHERE id = $1', [r.id, p.id]);
    await audit({ actorType: 'patient', action: 'patient.self_registered', clinicId: r.clinic_id, targetType: 'patient', targetId: p.id, ip, meta: { patientNo: p.patient_no } }, t);
    return { matched: false };
  });
  return { ok: true, clinic: r.display_name, ...out };
}
