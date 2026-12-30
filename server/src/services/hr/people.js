// Employee records: details, departments, documents and onboarding. Everyone sees their own and keeps their address and
// emergency contact up to date; "Employee records" sees and changes everyone's. Bank details are for payroll only.
import { query, tx } from '../../db.js';
import { decrypt, encrypt } from '../../lib/crypto.js';
import { HttpError, validationError } from '../../lib/http.js';
import { can, deny, isDay, missing, textOf } from '../../lib/records.js';
import { attendanceOn } from '../attendance.js';
import { balancesOf } from '../leave.js';
import { notify } from '../notifications.js';
import { clinicToday } from '../staff.js';
import {
  EMPLOYMENT, TYPES, chosen, departmentsOf, dropFile, employee, employees, hrFor, keepFile, log, manages, needManage, openStored, optionsOf, personJson, throwIf,
} from './kit.js';

const options = async (clinic) => ({ departments: await departmentsOf(clinic), types: optionsOf(TYPES), statuses: optionsOf(EMPLOYMENT) });

/** GET /hr/people?q=&department=&type=&status=&show=left */
export async function listPeople(ctx, q = {}) {
  hrFor(ctx, 'hr.people', 'employee records');
  const { clinic, user } = ctx;
  const all = await employees(clinic, { left: true });
  const text = String(q.q ?? '').trim().toLowerCase();
  const left = q.show === 'left';
  const rows = all.filter((p) => (p.status === 'disabled') === left)
    .filter((p) => !text || [p.name, p.employee_no, p.email, p.job_title, p.mobile].some((x) => x?.toLowerCase().includes(text)))
    .filter((p) => !q.department || (q.department === 'none' ? !p.department_id : p.department_id === q.department))
    .filter((p) => !q.type || p.employment_type === q.type)
    .filter((p) => !q.status || (q.status === 'invited' ? p.status === 'invited' : p.status === 'active' && p.employment_status === q.status));
  return {
    rows: rows.map(personJson), counts: { here: all.filter((p) => p.status !== 'disabled').length, left: all.filter((p) => p.status === 'disabled').length },
    ...(await options(clinic)), canManage: manages(user),
  };
}

const privateOf = (p) => { try { return p.private_enc ? JSON.parse(decrypt(p.private_enc)) : {}; } catch { return {}; } };
const PRIVATE = { bankName: ['Bank', 80], accountName: ['Name on the account', 100], accountNo: ['Account number', 40], bankCode: ['Bank code', 30], taxNo: ['Tax number', 40] };

const documentsOf = async (id, all) => (await query(
  `SELECT x.id, x.name, x.file->>'fileName' AS file, to_char(x.expires_on, 'YYYY-MM-DD') AS "expiresOn", x.hr_only AS "hrOnly", x.created_at AS at, coalesce(u.display_name, u.name) AS "by"
     FROM hr_documents x LEFT JOIN clinic_users u ON u.id = x.uploaded_by WHERE x.clinic_user_id = $1 AND ($2 OR NOT x.hr_only) ORDER BY x.created_at DESC`, [id, all])).rows;
const onboardingOf = async (id) => (await query(
  `SELECT o.id, o.title, o.by_employee AS "byEmployee", o.done_at AS "doneAt", coalesce(u.display_name, u.name) AS "doneBy" FROM hr_onboarding o LEFT JOIN clinic_users u ON u.id = o.done_by
    WHERE o.clinic_user_id = $1 ORDER BY o.position, o.id`, [id])).rows;

/** One employee's record: their own page, or anyone's for Employee records (and payroll, for the bank details). */
export async function personDetail(ctx, id) {
  const { clinic, user } = ctx;
  const own = id === user.id;
  hrFor(ctx);
  if (!own && !can(user, 'hr.people') && !can(user, 'hr.payroll')) throw deny('employee records');
  const p = await employee(clinic, id);
  const records = own || can(user, 'hr.people');
  return {
    person: {
      ...personJson(p), email: p.email, mobile: p.mobile, me: own, practitioner: p.is_practitioner, registrationNo: p.registration_no,
      ...(records ? {
        employmentStatus: p.employment_status, probationEnds: p.probation_ends, lastDay: p.last_day, reportsTo: p.reports_to, reportsToName: p.reports_to_name,
        birthDate: p.birth_date, address: p.address, emergencyName: p.emergency_name, emergencyPhone: p.emergency_phone,
      } : {}),
    },
    bank: own || can(user, 'hr.payroll') ? privateOf(p) : null,
    documents: records ? await documentsOf(p.id, can(user, 'hr.people')) : [],
    onboarding: records ? await onboardingOf(p.id) : [],
    balances: own || can(user, 'hr.leave') ? await balancesOf(clinic, p.id, Number(clinicToday(clinic).slice(0, 4))) : null,
    ...(await options(clinic)), today: clinicToday(clinic), attendance: attendanceOn(clinic),
    people: manages(user) ? (await employees(clinic)).filter((x) => x.id !== p.id).map((x) => ({ id: x.id, name: x.name })) : [],
    can: {
      edit: manages(user) && mayEdit(user, p), own, documents: manages(user), bank: can(user, 'hr.payroll') && (own ? user.role === 'owner' : mayEdit(user, p)),
      hours: p.status !== 'disabled' && (user.canManageStaff || can(user, 'hr.shifts')), account: user.canManageStaff || manages(user), salary: can(user, 'hr.payroll'), reviews: can(user, 'hr.reviews'),
    },
  };
}
/** The owner's record is the owner's to change. */
const mayEdit = (user, p) => p.role !== 'owner' || user.role === 'owner';

const PHONE = /^\+?[0-9 ()-]{6,24}$/;
function contact(body, errors) {
  const v = {
    birth_date: body?.birthDate || null, address: textOf(body?.address, 300, 'address', errors),
    emergency_name: textOf(body?.emergencyName, 100, 'emergencyName', errors), emergency_phone: textOf(body?.emergencyPhone, 24, 'emergencyPhone', errors),
  };
  if (v.birth_date && (!isDay(v.birth_date) || v.birth_date < '1920-01-01')) errors.birthDate = 'Enter their birth date';
  if (v.emergency_phone && !PHONE.test(v.emergency_phone)) errors.emergencyPhone = 'Enter a phone number';
  return v;
}
const LABELS = {
  joined_on: 'Joining date', employment_type: 'Employment type', employment_status: 'Employment status', probation_ends: 'End of probation', last_day: 'Last day', reports_to: 'Reports to', birth_date: 'Birth date',
  address: 'Address', emergency_name: 'Emergency contact', emergency_phone: 'Emergency phone', job_title: 'Designation', department_id: 'Department', employee_no: 'Employee number',
};

/** Saves what changed on the record and says which details those were. */
async function save(ctx, p, account, record) {
  const changed = Object.entries({ ...account, ...record }).filter(([k, v]) => (p[k] ?? '') !== (v ?? '')).map(([k]) => LABELS[k]);
  if (!changed.length) return { changed };
  await tx(async (t) => {
    const cols = Object.keys(account);
    if (cols.length) await t.query(`UPDATE clinic_users SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [p.id, ...Object.values(account)]);
    await t.query(`UPDATE hr_employees SET ${Object.keys(record).map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE clinic_user_id = $1`, [p.id, ...Object.values(record)]);
    await log(t, ctx, 'employee_updated', p, { changed });
  }).catch((err) => {
    if (err.code === '23505') throw validationError({ employeeNo: 'Another employee has this number' });
    throw err;
  });
  return { changed };
}

export async function savePerson(ctx, id, body) {
  needManage(ctx);
  const { clinic, user } = ctx;
  const p = await employee(clinic, id);
  if (!mayEdit(user, p)) throw deny('the owner’s record');
  const e = {};
  const today = clinicToday(clinic);
  const day = (v, field) => { if (v && !isDay(v)) e[field] = 'Enter a date'; return v || null; };
  const account = { job_title: textOf(body?.job, 80, 'job', e), department_id: body?.departmentId || null };
  const record = {
    employee_no: textOf(body?.employeeNo, 20, 'employeeNo', e, 'Enter an employee number'), joined_on: day(body?.joinedOn, 'joinedOn'), employment_type: body?.type, employment_status: body?.employmentStatus,
    probation_ends: body?.employmentStatus === 'probation' ? day(body?.probationEnds, 'probationEnds') : null, last_day: body?.employmentStatus === 'notice' ? day(body?.lastDay, 'lastDay') : p.status === 'disabled' ? p.last_day : null,
    reports_to: body?.reportsTo || null, ...contact(body, e),
  };
  if (!TYPES[record.employment_type]) e.type = 'Choose one';
  if (!EMPLOYMENT[record.employment_status]) e.employmentStatus = 'Choose one';
  if (record.joined_on && record.last_day && record.last_day < record.joined_on) e.lastDay = 'Before they joined';
  if (record.birth_date > today) e.birthDate = 'Enter their birth date';
  if (account.department_id && !(await departmentsOf(clinic)).some((d) => d.id === account.department_id)) e.departmentId = 'Choose a department';
  if (record.reports_to) {
    if (record.reports_to === p.id) e.reportsTo = 'Choose someone else';
    else if (record.reports_to !== p.reports_to) await chosen(clinic, record.reports_to, 'reportsTo').catch((err) => Object.assign(e, err.fields ?? {}));
  }
  throwIf(e);
  return save(ctx, p, account, record);
}

/** A person's own address, birth date and emergency contact. */
export async function saveOwn(ctx, body) {
  hrFor(ctx);
  const p = await employee(ctx.clinic, ctx.user.id);
  const e = {};
  const v = contact(body, e);
  if (v.birth_date > clinicToday(ctx.clinic)) e.birthDate = 'Enter your birth date';
  throwIf(e);
  return save(ctx, p, {}, v);
}

/** Bank details and the tax number: payroll, never their own except the owner. The audit log says that, not what. */
export async function saveBank(ctx, id, body) {
  hrFor(ctx, 'hr.payroll', 'payroll');
  const { clinic, user } = ctx;
  const p = await employee(clinic, id);
  if (user.role !== 'owner' && (p.id === user.id || p.role === 'owner')) throw deny(p.id === user.id ? 'changing your own bank details' : 'the owner’s bank details');
  const e = {};
  const v = Object.fromEntries(Object.entries(PRIVATE).map(([k, [, max]]) => [k, textOf(body?.[k], max, k, e)]));
  throwIf(e);
  const before = privateOf(p);
  const changed = Object.keys(PRIVATE).filter((k) => (before[k] ?? '') !== v[k]).map((k) => PRIVATE[k][0]);
  if (changed.length) {
    await tx(async (t) => {
      await t.query('UPDATE hr_employees SET private_enc = $2, updated_at = now() WHERE clinic_user_id = $1', [p.id, encrypt(JSON.stringify(v))]);
      await log(t, ctx, 'bank_updated', p, { changed });
      await notify(t, clinic.id, [p.id], { kind: 'payslip', title: 'Your bank details were changed', body: `${changed.join(', ')}. Tell HR if this is wrong.`, path: 'my-hr?tab=details', priority: 'high' }, user.id);
    });
  }
  return { changed };
}
export const bankOf = privateOf;

// ---------------------------------------------------------------- departments
export async function saveDepartment(ctx, id, body) {
  needManage(ctx);
  const e = {};
  const name = textOf(body?.name, 60, 'name', e, 'Enter a name');
  throwIf(e);
  try {
    const { rows: [d] } = id
      ? await query('UPDATE clinic_departments SET name = $3 WHERE id = $1 AND clinic_id = $2 RETURNING id', [id, ctx.clinic.id, name])
      : await query('INSERT INTO clinic_departments (clinic_id, name) VALUES ($1, $2) RETURNING id', [ctx.clinic.id, name]);
    if (!d) throw missing('department');
    await log({ query }, ctx, 'department_saved', null, { name });
    return { id: d.id };
  } catch (err) {
    if (err.code === '23505') throw validationError({ name: 'Another department has this name' });
    throw err;
  }
}
/** Its people stay, without a department. */
export async function deleteDepartment(ctx, id) {
  needManage(ctx);
  const { rows: [d] } = await query('DELETE FROM clinic_departments WHERE id = $1 AND clinic_id = $2 RETURNING name', [id, ctx.clinic.id]);
  if (!d) throw missing('department');
  await log({ query }, ctx, 'department_deleted', null, { name: d.name });
  return { ok: true };
}

// ---------------------------------------------------------------- documents
export async function addDocument(ctx, id, body, file) {
  needManage(ctx);
  const p = await employee(ctx.clinic, id);
  if (!mayEdit(ctx.user, p)) throw deny('the owner’s documents');
  const e = {};
  const name = textOf(body?.name, 100, 'name', e, 'Say what it is, e.g. Nursing licence');
  const expires = body?.expiresOn || null;
  if (expires && !isDay(expires)) e.expiresOn = 'Enter a date';
  if (!file) e.file = 'Choose a file';
  throwIf(e);
  return keepFile(file, (f) => tx(async (t) => {
    const { rows: [d] } = await t.query('INSERT INTO hr_documents (clinic_id, clinic_user_id, name, file, expires_on, hr_only, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [ctx.clinic.id, p.id, name, JSON.stringify(f), expires, String(body?.hrOnly) === 'true', ctx.user.id]);
    await log(t, ctx, 'document_added', p, { name });
    return { id: d.id };
  }));
}
async function loadDocument(ctx, id) {
  const d = (await query(`SELECT x.*, coalesce(u.display_name, u.name) AS person FROM hr_documents x JOIN clinic_users u ON u.id = x.clinic_user_id WHERE x.id = $1 AND x.clinic_id = $2`, [id, ctx.clinic.id])).rows[0];
  const all = can(ctx.user, 'hr.people');
  if (!d || (!all && (d.clinic_user_id !== ctx.user.id || d.hr_only))) throw missing('document');
  return d;
}
export async function openDocument(ctx, id) {
  hrFor(ctx);
  const d = await loadDocument(ctx, id);
  if (d.clinic_user_id !== ctx.user.id) await log({ query }, ctx, 'document_opened', { id: d.clinic_user_id, name: d.person }, { name: d.name });
  return openStored(d.file);
}
export async function deleteDocument(ctx, id) {
  needManage(ctx);
  const d = await loadDocument(ctx, id);
  await tx(async (t) => {
    await t.query('DELETE FROM hr_documents WHERE id = $1', [d.id]);
    await log(t, ctx, 'document_deleted', { id: d.clinic_user_id, name: d.person }, { name: d.name });
  });
  dropFile(d.file);
  return { ok: true };
}

// ---------------------------------------------------------------- onboarding
const FIRST_STEPS = [
  { title: 'Sign the employment contract', byEmployee: false }, { title: 'Collect ID and qualification documents', byEmployee: false }, { title: 'Set working hours', byEmployee: false },
  { title: 'Set the salary and bank details', byEmployee: false }, { title: 'Fill in address and emergency contact', byEmployee: true }, { title: 'Read the clinic’s policies', byEmployee: true },
];
export const canSteps = needManage;
export const stepsOf = (clinic) => (clinic.settings?.hr?.onboarding?.length ? clinic.settings.hr.onboarding : FIRST_STEPS);

export async function saveSteps(ctx, body) {
  needManage(ctx);
  const list = Array.isArray(body?.steps) ? body.steps : [];
  const e = {};
  const steps = list.slice(0, 30).map((s, i) => ({ title: textOf(s?.title, 120, `steps.${i}`, e, 'Say what to do'), byEmployee: s?.byEmployee === true }));
  if (!steps.length) e.steps = 'Keep at least one step';
  throwIf(e);
  await query(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{hr}', coalesce(settings->'hr', '{}') || jsonb_build_object('onboarding', $2::jsonb)) WHERE id = $1`, [ctx.clinic.id, JSON.stringify(steps)]);
  await log({ query }, ctx, 'settings_saved', null, { what: 'Onboarding steps' });
  return { steps };
}
/** Puts the clinic's list on a person's record. */
export async function giveSteps(t, ctx, person) {
  for (const [i, s] of stepsOf(ctx.clinic).entries()) await t.query('INSERT INTO hr_onboarding (clinic_id, clinic_user_id, position, title, by_employee) VALUES ($1, $2, $3, $4, $5)', [ctx.clinic.id, person.id, i, s.title, s.byEmployee]);
  await log(t, ctx, 'onboarding_started', person);
}
export async function startOnboarding(ctx, id) {
  needManage(ctx);
  const p = await employee(ctx.clinic, id);
  await tx(async (t) => {
    await t.query('SELECT 1 FROM clinic_users WHERE id = $1 FOR NO KEY UPDATE', [p.id]);
    if ((await t.query('SELECT 1 FROM hr_onboarding WHERE clinic_user_id = $1 LIMIT 1', [p.id])).rowCount) throw new HttpError(409, 'STARTED', 'Their onboarding has already started.');
    await giveSteps(t, ctx, p);
    if (stepsOf(ctx.clinic).some((s) => s.byEmployee)) await notify(t, ctx.clinic.id, [p.id], { kind: 'onboarding', title: 'Welcome: a few things to do first', body: 'Your onboarding steps are in HR.', path: 'my-hr?tab=details' }, ctx.user.id);
  });
  return { ok: true };
}
/** Ticks a step or takes the tick off: HR any, the person the ones that are theirs. */
export async function tickStep(ctx, id, body) {
  hrFor(ctx);
  const o = (await query(`SELECT o.*, coalesce(u.display_name, u.name) AS person FROM hr_onboarding o JOIN clinic_users u ON u.id = o.clinic_user_id WHERE o.id = $1 AND o.clinic_id = $2`, [id, ctx.clinic.id])).rows[0];
  const own = o?.clinic_user_id === ctx.user.id;
  if (!o || (!own && !can(ctx.user, 'hr.people'))) throw missing('step');
  if (!manages(ctx.user) && !(own && o.by_employee)) throw deny('this step');
  await tx(async (t) => {
    await t.query('UPDATE hr_onboarding SET done_at = CASE WHEN $2 THEN now() END, done_by = CASE WHEN $2 THEN $3::uuid END WHERE id = $1', [o.id, body?.done === true, ctx.user.id]);
    const waiting = (await t.query('SELECT count(*)::int AS n FROM hr_onboarding WHERE clinic_user_id = $1 AND done_at IS NULL', [o.clinic_user_id])).rows[0].n;
    if (!waiting && body?.done === true) await log(t, ctx, 'onboarding_done', { id: o.clinic_user_id, name: o.person });
  });
  return { ok: true };
}
