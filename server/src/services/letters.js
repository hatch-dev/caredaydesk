// Letters for a patient: a medical certificate, a referral or any other letter, on the clinic's letterhead to print or
// share in the patient portal. Who may see, write and share them follows the documents on the record
// (documents.js: clinical.view, clinical.write, records.share). An issued letter is never edited: a wrong one is
// withdrawn, which keeps it on the record, marked, and takes it out of the portal.
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { logoUrl } from './clinicSettings.js';
import { whenOf } from './desk.js';
import { documentAccess } from './documents.js';
import { loadPatient } from './patients.js';
import { recordShared } from './notifyEvents.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
export const LETTER_KINDS = { certificate: 'Medical certificate', referral: 'Referral letter', letter: 'Letter' };

/** What goes at the top and bottom of anything printed for a patient: the clinic, and who signs. */
export async function letterhead(clinic, practitionerId = null) {
  const u = practitionerId && (await query(
    'SELECT coalesce(display_name, name) AS name, qualifications, registration_no FROM clinic_users WHERE id = $1 AND clinic_id = $2', [practitionerId, clinic.id],
  )).rows[0];
  return {
    clinic: clinic.display_name, logo: logoUrl(clinic), phone: clinic.phone, email: clinic.email ?? '',
    address: [clinic.address_line, clinic.address_line2, clinic.city, clinic.postal_code].filter(Boolean).join(', '),
    practitioner: u?.name ?? '', qualifications: u?.qualifications ?? '', registrationNo: u?.registration_no ?? '',
  };
}

const LETTER_SELECT = `
  SELECT l.*, coalesce(u.display_name, u.name) AS author, u.qualifications, u.registration_no
    FROM patient_letters l LEFT JOIN clinic_users u ON u.id = l.author_id`;
const json = (clinic, l) => ({
  id: l.id, kind: l.kind, kindLabel: LETTER_KINDS[l.kind], title: l.title, to: l.addressed_to ?? '', body: l.body, date: whenOf(clinic, l.created_at).date,
  author: l.author ?? '', qualifications: l.qualifications ?? '', registrationNo: l.registration_no ?? '', shared: !!l.shared_at, withdrawn: !!l.withdrawn_at, appointmentId: l.appointment_id,
});

async function accessTo(clinic, user, patientId, need = null) {
  const patient = await loadPatient(clinic, user, patientId); // 404 unless this person may see the patient at all
  const can = await documentAccess(clinic, user, patientId);
  if (!can.view) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include this patient’s clinical documents.');
  if (need && !can[need]) throw new HttpError(403, 'FORBIDDEN', need === 'share' ? 'Your role can’t share records with this patient.' : 'Your role can’t write letters.');
  return { patient, can };
}

/** GET /patients/:id/letters */
export async function listLetters(clinic, user, patientId) {
  const { can } = await accessTo(clinic, user, patientId);
  const rows = (await query(`${LETTER_SELECT} WHERE l.clinic_id = $1 AND l.patient_id = $2 ORDER BY l.created_at DESC LIMIT 100`, [clinic.id, patientId])).rows;
  return { letters: rows.map((l) => json(clinic, l)), canWrite: can.upload, canShare: can.share, letterhead: await letterhead(clinic, user.id) };
}

/** POST /patients/:id/letters { kind, title, to, body, appointmentId?, share? }: issues it, signed by the person writing. */
export async function writeLetter({ clinic, user, ip }, patientId, body = {}) {
  const { can } = await accessTo(clinic, user, patientId, 'upload');
  const errors = {};
  const s = (v, max, field, missing) => {
    const t = String(v ?? '').trim();
    if (t.length > max) errors[field] = `Use at most ${max} characters`;
    else if (!t && missing) errors[field] = missing;
    return t;
  };
  const kind = body.kind in LETTER_KINDS ? body.kind : null;
  if (!kind) errors.kind = 'Choose the kind of letter';
  const title = s(body.title, 120, 'title', 'Give the letter a title');
  const to = s(body.to, 200, 'to', kind === 'referral' ? 'Write who the patient is referred to' : null);
  const text = s(body.body, 6000, 'body', 'Write the letter');
  if (/_{3,}/.test(text)) errors.body = 'Fill in the blanks (___) first';
  const share = body.share === true;
  if (Object.keys(errors).length) throw validationError(errors);
  if (share && !can.share) throw new HttpError(403, 'FORBIDDEN', 'Your role can’t share records with this patient.');
  let appointmentId = null;
  if (body.appointmentId) {
    appointmentId = isUuid(body.appointmentId) && (await query('SELECT id FROM appointments WHERE id = $1 AND clinic_id = $2 AND patient_id = $3', [body.appointmentId, clinic.id, patientId])).rows[0]?.id;
    if (!appointmentId) throw validationError({ appointmentId: 'That visit isn’t on this record' });
  }
  const { id } = (await query(
    `INSERT INTO patient_letters (clinic_id, patient_id, appointment_id, kind, title, addressed_to, body, author_id, shared_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $9 THEN now() END) RETURNING id`,
    [clinic.id, patientId, appointmentId, kind, title, to || null, text, user.id, share],
  )).rows[0];
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'document.letter_issued', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title, letter: id, shared: share } });
  if (share) await recordShared(null, clinic, patientId, 'letter', id, title);
  return { letter: json(clinic, (await query(`${LETTER_SELECT} WHERE l.id = $1`, [id])).rows[0]) };
}

async function letterOf(clinic, patientId, id) {
  const l = isUuid(id) && (await query(`${LETTER_SELECT} WHERE l.id = $1 AND l.clinic_id = $2 AND l.patient_id = $3`, [id, clinic.id, patientId])).rows[0];
  if (!l) throw new HttpError(404, 'NOT_FOUND', 'That letter isn’t on this record.');
  return l;
}

/** POST /patients/:id/letters/:letterId/share { shared } */
export async function shareLetter({ clinic, user, ip }, patientId, id, body = {}) {
  await accessTo(clinic, user, patientId, 'share');
  const l = await letterOf(clinic, patientId, id);
  if (l.withdrawn_at) throw new HttpError(409, 'WITHDRAWN', 'This letter was withdrawn, so it can’t be shared.');
  const shared = body.shared === true;
  if (shared !== !!l.shared_at) {
    l.shared_at = (await query('UPDATE patient_letters SET shared_at = CASE WHEN $2 THEN now() END WHERE id = $1 RETURNING shared_at', [l.id, shared])).rows[0].shared_at;
    await audit({ actorType: 'clinic_user', actorId: user.id, action: shared ? 'document.shared' : 'document.unshared', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title: l.title, letter: l.id } });
    if (shared) await recordShared(null, clinic, patientId, 'letter', l.id, l.title);
  }
  return { letter: json(clinic, l) };
}

/** POST /patients/:id/letters/:letterId/withdraw */
export async function withdrawLetter({ clinic, user, ip }, patientId, id) {
  await accessTo(clinic, user, patientId, 'upload');
  const l = await letterOf(clinic, patientId, id);
  if (!l.withdrawn_at) {
    await query('UPDATE patient_letters SET withdrawn_at = now(), withdrawn_by = $2, shared_at = NULL WHERE id = $1', [l.id, user.id]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'document.letter_withdrawn', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title: l.title, letter: l.id } });
  }
  return { letter: json(clinic, { ...l, withdrawn_at: new Date(), shared_at: null }) };
}
