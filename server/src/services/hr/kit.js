// What the HR services share. An employee is a clinic_users row; hr_employees holds what HR keeps beside it, made the
// first time anything asks for it.
import { query, tx } from '../../db.js';
import { audit } from '../../lib/audit.js';
import { discardDocument, readDocument, scanDocument, sniffDocument, storeDocument } from '../../lib/documentStore.js';
import { HttpError, validationError } from '../../lib/http.js';
import { can, deny, isUuid, missing, nextNo, requireModule } from '../../lib/records.js';
import { uploadUrl } from '../../config.js';
import { roleLabelOf } from '../roles.js';

export const TYPES = { full_time: 'Full time', part_time: 'Part time', contract: 'Contract', intern: 'Intern', visiting: 'Visiting' };
export const EMPLOYMENT = { probation: 'On probation', confirmed: 'Confirmed', notice: 'Serving notice' };
export const optionsOf = (o) => Object.entries(o).map(([key, label]) => ({ key, label }));

/** The HR portal is on, and the person's role includes `key` (none: everyone on the staff, for their own). */
export function hrFor({ clinic, user }, key = null, what = 'this part of HR') {
  requireModule(clinic, 'hr');
  if (user.role === 'support' || (key && !can(user, key))) throw deny(what);
}
export const manages = (user) => user.permissions?.['hr.people'] === 'manage';
export const needManage = (ctx) => { hrFor(ctx, 'hr.people', 'employee records'); if (!manages(ctx.user)) throw deny('changing employee records'); };

export const log = (t, { clinic, user, ip }, action, person, meta = {}) => audit({
  actorType: 'clinic_user', actorId: user.id, action: `hr.${action}`, clinicId: clinic.id, targetType: person ? 'clinic_user' : 'clinic', targetId: person?.id ?? clinic.id,
  meta: { ...(person ? { person: person.name } : {}), ...meta }, ip,
}, t);

export const EMPLOYEES = `
  SELECT u.id, coalesce(u.display_name, u.name) AS name, u.email, u.mobile, u.role, u.status, u.is_practitioner, u.job_title, u.department_id, u.photo_path, u.deactivated_at, u.registration_no,
         d.name AS department, r.name AS role_name, e.employee_no, to_char(e.joined_on, 'YYYY-MM-DD') AS joined_on, e.employment_type, e.employment_status,
         to_char(e.probation_ends, 'YYYY-MM-DD') AS probation_ends, to_char(e.last_day, 'YYYY-MM-DD') AS last_day, e.reports_to, to_char(e.birth_date, 'YYYY-MM-DD') AS birth_date,
         e.address, e.emergency_name, e.emergency_phone, e.private_enc, coalesce(m.display_name, m.name) AS reports_to_name
    FROM clinic_users u JOIN hr_employees e ON e.clinic_user_id = u.id
    LEFT JOIN clinic_departments d ON d.id = u.department_id
    LEFT JOIN clinic_users m ON m.id = e.reports_to
    LEFT JOIN clinic_roles r ON r.clinic_id = u.clinic_id AND r.key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END`;
export const roleOf = (p) => roleLabelOf(p.role, p.role_name ? { name: p.role_name } : null);
/** What a person does, in one line: their job title, else their role. */
export const jobOf = (p) => p.job_title || roleOf(p);
export const personJson = (p) => ({
  id: p.id, name: p.name, role: roleOf(p), job: p.job_title, department: p.department, departmentId: p.department_id, employeeNo: p.employee_no, status: p.status,
  statusLabel: p.status === 'disabled' ? 'Left' : p.status === 'invited' ? 'Invited' : EMPLOYMENT[p.employment_status], type: p.employment_type, typeLabel: TYPES[p.employment_type], joinedOn: p.joined_on,
  photoUrl: p.photo_path ? uploadUrl(p.photo_path) : null, reportsToName: p.reports_to_name,
});

/** A record for everyone on the staff who has none yet, in the order they were added. */
export async function ensureEmployees(clinic) {
  const none = `FROM clinic_users u WHERE u.clinic_id = $1 AND NOT EXISTS (SELECT 1 FROM hr_employees e WHERE e.clinic_user_id = u.id)`;
  if (!(await query(`SELECT 1 ${none} LIMIT 1`, [clinic.id])).rowCount) return;
  await tx(async (t) => {
    // One at a time per clinic, so nobody gets two numbers.
    await t.query('SELECT 1 FROM clinics WHERE id = $1 FOR NO KEY UPDATE', [clinic.id]);
    for (const { id } of (await t.query(`SELECT u.id ${none} ORDER BY u.created_at, u.id`, [clinic.id])).rows) {
      await t.query('INSERT INTO hr_employees (clinic_user_id, clinic_id, employee_no) VALUES ($1, $2, $3)', [id, clinic.id, await nextNo(t, clinic, 'employee', 'EMP')]);
    }
  });
}
export async function employees(clinic, { left = false } = {}, db = { query }) {
  await ensureEmployees(clinic);
  return (await db.query(`${EMPLOYEES} WHERE u.clinic_id = $1 ${left ? '' : `AND u.status <> 'disabled'`} ORDER BY lower(coalesce(u.display_name, u.name)), u.id`, [clinic.id])).rows;
}
export async function employee(clinic, id) {
  await ensureEmployees(clinic);
  const p = isUuid(id) ? (await query(`${EMPLOYEES} WHERE u.clinic_id = $1 AND u.id = $2`, [clinic.id, id])).rows[0] : null;
  if (!p) throw missing('person');
  return p;
}
/** Someone still on the staff, chosen in a form: an error under `field` otherwise. */
export async function chosen(clinic, id, field, message = 'Choose someone on the staff') {
  const p = isUuid(id) ? (await query(`SELECT id, coalesce(display_name, name) AS name, role, email FROM clinic_users WHERE clinic_id = $1 AND id = $2 AND status <> 'disabled'`, [clinic.id, id])).rows[0] : null;
  if (!p) throw validationError({ [field]: message });
  return p;
}
export const departmentsOf = async (clinic) => (await query(
  `SELECT d.id, d.name, (SELECT count(*)::int FROM clinic_users u WHERE u.department_id = d.id AND u.status <> 'disabled') AS people FROM clinic_departments d WHERE d.clinic_id = $1 ORDER BY lower(d.name)`, [clinic.id])).rows;

// ---------------------------------------------------------------- files, stored as patient documents are
/** Checks, scans and stores an upload, then lets `save(file)` keep it; what was stored goes again when that fails. */
export async function keepFile(file, save) {
  if (!file?.buffer?.length) throw validationError({ file: 'Choose a file' });
  const type = sniffDocument(file.buffer);
  if (!type) throw validationError({ file: 'Upload a PDF, JPG, PNG or WebP file' });
  await scanDocument(file.buffer);
  const stored = storeDocument(file.buffer);
  const base = String(file.originalname ?? '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 100) || 'document';
  try {
    return await save({ fileName: `${base}.${type.ext}`, mime: type.mime, size: file.buffer.length, ...stored });
  } catch (err) {
    discardDocument(stored.storageKey);
    throw err;
  }
}
export const dropFile = (file) => { if (file?.storageKey) discardDocument(file.storageKey); };
export const openStored = (file) => {
  if (!file) throw missing('file');
  return { d: { file_name: file.fileName, mime: file.mime }, buf: readDocument({ iv: file.iv, auth_tag: file.authTag, storage_key: file.storageKey }) };
};
export const wrong = (message) => new HttpError(409, 'WRONG_STATUS', message);
export const throwIf = (errors) => { if (Object.keys(errors).length) throw validationError(errors); };
