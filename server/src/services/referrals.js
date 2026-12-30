// Referrals: a practitioner sends a patient to a colleague in the clinic, or to someone outside (a letter to print).
// A colleague accepts or declines and later answers with the outcome; for one sent outside, the sender records it.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { can, deny, isUuid, missing, nextNo, perm, textOf } from '../lib/records.js';
import { whenOf } from './desk.js';
import { documentAccess } from './documents.js';
import { notify } from './notifications.js';
import { letterhead } from './letters.js';
import { loadPatient, patientCard } from './patients.js';
import { ownIds } from './ownScope.js';
import { visitReport } from './visits.js';

const STATUS = { sent: 'Sent', accepted: 'Accepted', declined: 'Declined', completed: 'Completed', cancelled: 'Cancelled' };
const OPEN = ['sent', 'accepted'];
const SELECT = `SELECT r.*, p.name AS patient, p.patient_no, to_char(p.date_of_birth, 'YYYY-MM-DD') AS dob, p.gender, coalesce(f.display_name, f.name) AS from_name
  FROM referrals r JOIN patients p ON p.id = r.patient_id LEFT JOIN clinic_users f ON f.id = r.from_user_id`;

function needClinical(clinic, user) {
  if (clinic.settings?.clinicalRecords === false) throw new HttpError(404, 'MODULE_OFF', 'Clinical records are turned off for this clinic.');
  if (!can(user, 'clinical.view')) throw deny('referrals');
}
/** Seen by who sent it, who it is for, and those who may read every record. */
const scopeOf = async (user) => (perm(user, 'clinical.view') === 'all' ? null : ownIds(user));
const json = (r, user) => {
  const mine = r.to_user_id === user.id;
  const sent = r.from_user_id === user.id;
  const write = can(user, 'clinical.write');
  return {
    id: r.id, number: r.number, patient: { id: r.patient_id, name: r.patient, patientNo: r.patient_no, dateOfBirth: r.dob, gender: r.gender ?? '' }, from: r.from_name, to: r.to_name, place: r.to_place, inside: !!r.to_user_id,
    specialty: r.specialty, urgency: r.urgency, reason: r.reason, status: r.status, statusLabel: STATUS[r.status], reply: r.reply, at: r.created_at,
    can: {
      accept: write && mine && r.status === 'sent', decline: write && mine && OPEN.includes(r.status),
      complete: write && (r.to_user_id ? mine && r.status === 'accepted' : sent && r.status === 'sent'), cancel: write && sent && r.status === 'sent',
    },
  };
};

/** GET /referrals?tab=received|sent|all&patient=. */
export async function listReferrals(clinic, user, q = {}) {
  needClinical(clinic, user);
  const scope = await scopeOf(user);
  const patient = isUuid(q.patient) ? q.patient : null;
  const tab = patient ? 'all' : ['received', 'sent', 'all'].includes(q.tab) ? q.tab : 'received';
  const params = [clinic.id, scope];
  const where = ['r.clinic_id = $1', '($2::uuid[] IS NULL OR r.from_user_id = ANY($2) OR r.to_user_id = ANY($2))'];
  if (patient) { params.push(patient); where.push(`r.patient_id = $${params.length}`); }
  const rows = (await query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY (r.status = ANY('{sent,accepted}')) DESC, (r.urgency = 'urgent') DESC, r.created_at DESC LIMIT 500`, params)).rows;
  const TAB = { received: (r) => r.to_user_id === user.id, sent: (r) => r.from_user_id === user.id, all: () => true };
  return {
    tab, counts: Object.fromEntries(Object.entries(TAB).map(([k, f]) => [k, rows.filter((r) => f(r) && OPEN.includes(r.status)).length])),
    referrals: rows.filter(TAB[tab]).map((r) => json(r, user)),
  };
}

/**
 * What the consultation a referral comes from found, for its letter: not the clinical notes, which stay inside the
 * clinic, and nothing from a restricted note or one this person may not read.
 */
async function consultationOf(clinic, user, visitId, ip) {
  const v = visitId && (await query('SELECT appointment_id FROM visits WHERE id = $1', [visitId])).rows[0];
  if (!v) return null;
  try {
    const { complaint, history, vitals, assessment, diagnoses, labs, prescription, restricted } = await visitReport(clinic, user, v.appointment_id, ip);
    return restricted ? null : { complaint, history, vitals, assessment, diagnoses, labs: labs.filter((x) => x.released), prescription };
  } catch (err) {
    if (err instanceof HttpError) return null;
    throw err;
  }
}

/** GET /referrals/:id/letter: what its printed letter needs besides the referral itself. */
export async function referralLetter(clinic, user, id, ip) {
  needClinical(clinic, user);
  const r = isUuid(id) && (await query(`${SELECT} WHERE r.id = $1 AND r.clinic_id = $2`, [id, clinic.id])).rows[0];
  const scope = await scopeOf(user);
  if (!r || (scope && !scope.includes(r.from_user_id) && !scope.includes(r.to_user_id))) throw missing('referral');
  const p = await patientCard(clinic, r.patient_id);
  return { letterhead: await letterhead(clinic, r.from_user_id), date: whenOf(clinic, r.created_at).date, patient: { name: p.name, patientNo: p.patientNo, gender: p.gender, age: p.age, dateOfBirth: p.dateOfBirth, alerts: p.alerts }, consultation: await consultationOf(clinic, user, r.visit_id, ip) };
}

/** GET /patients/:id/referral-form: colleagues to refer to. */
export async function referralForm(clinic, user, patientId) {
  needClinical(clinic, user);
  if (!can(user, 'clinical.write')) throw deny('referring patients');
  await loadPatient(clinic, user, patientId);
  const { rows } = await query(
    `SELECT id, coalesce(display_name, name) AS name FROM clinic_users WHERE clinic_id = $1 AND is_practitioner AND status = 'active' AND id <> $2 ORDER BY 2`, [clinic.id, user.id],
  );
  return { colleagues: rows };
}

/** POST /patients/:id/referrals { toUserId | toName, toPlace, specialty, urgency, reason, appointmentId? }. */
export async function createReferral(ctx, patientId, body) {
  const { clinic, user, ip } = ctx;
  needClinical(clinic, user);
  if (!can(user, 'clinical.write')) throw deny('referring patients');
  const patient = await loadPatient(clinic, user, patientId);
  if (!(await documentAccess(clinic, user, patientId)).view) throw deny('this patient’s clinical record');
  const errors = {};
  let to = null;
  if (body?.toUserId) {
    to = isUuid(body.toUserId) && (await query(`SELECT id, coalesce(display_name, name) AS name FROM clinic_users WHERE id = $1 AND clinic_id = $2 AND is_practitioner AND status = 'active'`, [body.toUserId, clinic.id])).rows[0];
    if (!to || to.id === user.id) errors.toUserId = 'Choose a colleague';
  }
  const toName = to?.name ?? textOf(body?.toName, 120, 'toName', errors, body?.toUserId ? null : 'Enter who you refer to');
  const place = to ? '' : textOf(body?.toPlace, 160, 'toPlace', errors);
  const specialty = textOf(body?.specialty, 80, 'specialty', errors);
  const reason = textOf(body?.reason, 2000, 'reason', errors, 'Write why you refer the patient');
  const visit = body?.appointmentId ? isUuid(body.appointmentId) && (await query('SELECT id FROM visits WHERE appointment_id = $1 AND clinic_id = $2 AND patient_id = $3', [body.appointmentId, clinic.id, patientId])).rows[0] : null;
  if (body?.appointmentId && !visit) errors.appointmentId = 'That visit isn’t on this record';
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    const number = await nextNo(t, clinic, 'referral', 'REF');
    const urgency = body?.urgency === 'urgent' ? 'urgent' : 'routine';
    const r = (await t.query(
      `INSERT INTO referrals (clinic_id, number, patient_id, visit_id, from_user_id, to_user_id, to_name, to_place, specialty, urgency, reason) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [clinic.id, number, patientId, visit?.id ?? null, user.id, to?.id ?? null, toName, place, specialty, urgency, reason],
    )).rows[0];
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'referral.sent', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { number, to: toName, urgency } }, t);
    if (to) await notify(t, clinic.id, [to.id], { kind: 'referral', title: `${urgency === 'urgent' ? 'Urgent referral' : 'Referral'}: ${patient.name}`, body: `From ${user.display_name || user.name}`, path: 'referrals' }, user.id);
    return { id: r.id, number };
  });
}

/** POST /referrals/:id/act { action: accept | decline | complete | cancel, reply }. */
export async function actOnReferral(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  needClinical(clinic, user);
  const action = body?.action;
  const to = { accept: 'accepted', decline: 'declined', complete: 'completed', cancel: 'cancelled' }[action];
  if (!to) throw validationError({ action: 'Choose what to do' });
  const errors = {};
  const reply = textOf(body?.reply, 2000, 'reply', errors, { decline: 'Say why', complete: 'Write the outcome', cancel: 'Say why' }[action] ?? null);
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    if (isUuid(id)) await t.query('SELECT 1 FROM referrals WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id]);
    const r = isUuid(id) && (await t.query(`${SELECT} WHERE r.id = $1 AND r.clinic_id = $2`, [id, clinic.id])).rows[0];
    const scope = await scopeOf(user);
    if (!r || (scope && !scope.includes(r.from_user_id) && !scope.includes(r.to_user_id))) throw missing('referral');
    if (!json(r, user).can[action]) throw new HttpError(409, 'WRONG_STATUS', 'That can’t be done with this referral now. Refresh the page.');
    await t.query('UPDATE referrals SET status = $2, reply = CASE WHEN $3 = $4 THEN reply ELSE $3 END, updated_at = now() WHERE id = $1', [r.id, to, reply, '']);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: `referral.${to}`, clinicId: clinic.id, targetType: 'patient', targetId: r.patient_id, ip, meta: { number: r.number } }, t);
    await notify(t, clinic.id, [r.from_user_id, r.to_user_id], { kind: 'referral', title: `Referral of ${r.patient} ${to}`, body: r.number, path: 'referrals' }, user.id);
    return { ok: true };
  });
}
