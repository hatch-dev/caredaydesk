// Recruitment: job openings, candidates by stage, interviews. Hiring someone is the usual staff invite (staff.js): their
// account is made there once, and the job, department, CV and onboarding steps follow them onto their employee record.
import { query, tx } from '../../db.js';
import { validationError } from '../../lib/http.js';
import { can, isDay, isUuid, missing, textOf } from '../../lib/records.js';
import { localParts, zonedInstant } from '../../lib/zonedTime.js';
import { dayName } from '../attendance.js';
import { TIME } from '../clinicWorkspace.js';
import { notify } from '../notifications.js';
import { roleOptions } from '../roles.js';
import { clinicToday } from '../staff.js';
import { TYPES, chosen, departmentsOf, dropFile, ensureEmployees, hrFor, keepFile, log, manages, openStored, optionsOf, throwIf, wrong } from './kit.js';
import { giveSteps } from './people.js';

const STAGES = { applied: 'Applied', interview: 'Interview', offer: 'Offer', hired: 'Hired', rejected: 'Not selected' };
const need = (ctx) => hrFor(ctx, 'hr.hiring', 'recruitment');
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function hiringPage(ctx, q = {}) {
  need(ctx);
  const { clinic, user } = ctx;
  const { rows: jobs } = await query(
    `SELECT j.id, j.title, j.department_id AS "departmentId", d.name AS department, j.role_key AS role, j.employment_type AS type, j.openings, j.description, j.status, j.created_at AS at,
            count(c.id) FILTER (WHERE c.stage = 'applied')::int AS applied, count(c.id) FILTER (WHERE c.stage = 'interview')::int AS interview, count(c.id) FILTER (WHERE c.stage = 'offer')::int AS offer,
            count(c.id) FILTER (WHERE c.stage NOT IN ('hired', 'rejected'))::int AS active, count(c.id) FILTER (WHERE c.stage = 'hired')::int AS hired
       FROM hr_jobs j LEFT JOIN clinic_departments d ON d.id = j.department_id LEFT JOIN hr_candidates c ON c.job_id = j.id WHERE j.clinic_id = $1 GROUP BY j.id, d.name ORDER BY j.status = 'closed', j.created_at DESC`, [clinic.id]);
  const job = jobs.find((j) => j.id === q.job) ?? null;
  return {
    jobs: jobs.map((j) => ({ ...j, typeLabel: TYPES[j.type] })), job: job?.id ?? null, candidates: job ? await candidatesOf(clinic, 'c.job_id = $2', job.id) : [], stages: optionsOf(STAGES), today: clinicToday(clinic),
    departments: await departmentsOf(clinic), types: optionsOf(TYPES), roles: (await roleOptions(clinic.id, user)).filter((r) => r.allowed).map((r) => ({ key: r.key, label: r.label })),
    people: (await query(`SELECT id, coalesce(display_name, name) AS name FROM clinic_users WHERE clinic_id = $1 AND status = 'active' ORDER BY lower(coalesce(display_name, name))`, [clinic.id])).rows,
    canHire: user.canManageStaff || manages(user),
  };
}
async function candidatesOf(clinic, where, arg) {
  const { rows } = await query(
    `SELECT c.id, c.name, c.email, c.mobile, c.source, c.notes, c.stage, c.file->>'fileName' AS file, c.clinic_user_id AS "staffId", c.created_at AS at, j.title AS job, j.id AS "jobId", j.role_key AS role FROM hr_candidates c JOIN hr_jobs j ON j.id = c.job_id
      WHERE c.clinic_id = $1 AND ${where} ORDER BY array_position(ARRAY['applied', 'interview', 'offer', 'hired', 'rejected'], c.stage), c.created_at`, [clinic.id, arg]);
  const talks = (await query(`${INTERVIEWS} WHERE i.candidate_id = ANY($1) ORDER BY i.starts_at`, [rows.map((r) => r.id)])).rows;
  return rows.map((c) => ({ ...c, stageLabel: STAGES[c.stage], interviews: talks.filter((i) => i.candidate_id === c.id).map((i) => interviewJson(clinic, i)) }));
}

export async function saveJob(ctx, id, body) {
  need(ctx);
  const { clinic, user } = ctx;
  const e = {};
  const v = [textOf(body?.title, 100, 'title', e, 'Enter the job title'), body?.departmentId || null, body?.role || '', body?.type, Number(body?.openings), textOf(body?.description, 2000, 'description', e), body?.status === 'closed' ? 'closed' : 'open'];
  if (v[1] && !(await departmentsOf(clinic)).some((d) => d.id === v[1])) e.departmentId = 'Choose a department';
  if (v[2] && !(await roleOptions(clinic.id, user)).some((r) => r.key === v[2])) e.role = 'Choose a role';
  if (!TYPES[v[3]]) e.type = 'Choose one';
  if (!Number.isInteger(v[4]) || v[4] < 1 || v[4] > 100) e.openings = 'Enter 1 to 100';
  throwIf(e);
  const { rows: [j] } = id
    ? await query('UPDATE hr_jobs SET title = $3, department_id = $4, role_key = $5, employment_type = $6, openings = $7, description = $8, status = $9 WHERE id = $1 AND clinic_id = $2 RETURNING id', [id, clinic.id, ...v])
    : await query('INSERT INTO hr_jobs (created_by, clinic_id, title, department_id, role_key, employment_type, openings, description, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id', [user.id, clinic.id, ...v]);
  if (!j) throw missing('job');
  await log({ query }, ctx, 'job_saved', null, { job: v[0], ...(v[6] === 'closed' ? { closed: true } : {}) });
  return { id: j.id };
}

async function load(db, clinic, id, lock = false) {
  const c = isUuid(id) ? (await db.query(`SELECT * FROM hr_candidates WHERE id = $1 AND clinic_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, clinic.id])).rows[0] : null;
  if (!c) throw missing('candidate');
  return c;
}
export async function saveCandidate(ctx, id, body) {
  need(ctx);
  const { clinic } = ctx;
  const e = {};
  const v = [textOf(body?.name, 100, 'name', e, 'Enter their name'), textOf(body?.email, 254, 'email', e).toLowerCase(), textOf(body?.mobile, 24, 'mobile', e), textOf(body?.source, 60, 'source', e), textOf(body?.notes, 1000, 'notes', e)];
  if (v[1] && !EMAIL.test(v[1])) e.email = 'Enter an email address';
  if (v[2] && !/^\+?[0-9 ()-]{6,24}$/.test(v[2])) e.mobile = 'Enter a phone number';
  if (!v[1] && !v[2] && !e.email && !e.mobile) e.email = 'Enter an email address or a phone number';
  if (!id && !(isUuid(body?.job) && (await query('SELECT 1 FROM hr_jobs WHERE id = $1 AND clinic_id = $2', [body.job, clinic.id])).rowCount)) throw missing('job');
  throwIf(e);
  if (id) {
    await load({ query }, clinic, id);
    await query('UPDATE hr_candidates SET name = $2, email = $3, mobile = $4, source = $5, notes = $6, updated_at = now() WHERE id = $1', [id, ...v]);
    return { id };
  }
  const { rows: [c] } = await query('INSERT INTO hr_candidates (clinic_id, job_id, name, email, mobile, source, notes) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [clinic.id, body.job, ...v]);
  await log({ query }, ctx, 'candidate_added', null, { name: v[0] });
  return { id: c.id };
}
export async function moveCandidate(ctx, id, body) {
  need(ctx);
  const c = await load({ query }, ctx.clinic, id);
  if (!STAGES[body?.stage] || body.stage === 'hired') throw validationError({ stage: 'Choose a stage' });
  if (c.stage === 'hired') throw wrong('They were already hired.');
  await query('UPDATE hr_candidates SET stage = $2, updated_at = now() WHERE id = $1', [c.id, body.stage]);
  if (body.stage === 'rejected') await query(`UPDATE hr_interviews SET status = 'cancelled' WHERE candidate_id = $1 AND status = 'planned'`, [c.id]);
  await log({ query }, ctx, 'candidate_moved', null, { name: c.name, stage: STAGES[body.stage] });
  return { ok: true };
}
/** Removes someone who wasn't hired, with their CV and interviews. */
export async function removeCandidate(ctx, id) {
  need(ctx);
  const c = await load({ query }, ctx.clinic, id);
  if (c.stage === 'hired') throw wrong('They were hired: their record stays.');
  await query('DELETE FROM hr_candidates WHERE id = $1', [c.id]);
  dropFile(c.file);
  await log({ query }, ctx, 'candidate_removed', null, { name: c.name });
  return { ok: true };
}
export async function addCv(ctx, id, file) {
  need(ctx);
  const c = await load({ query }, ctx.clinic, id);
  const r = await keepFile(file, async (f) => { await query('UPDATE hr_candidates SET file = $2, updated_at = now() WHERE id = $1', [c.id, JSON.stringify(f)]); return { file: f.fileName }; });
  dropFile(c.file);
  return r;
}
/** The CV: recruitment, and whoever interviews them. */
export async function openCv(ctx, id) {
  hrFor(ctx);
  const c = await load({ query }, ctx.clinic, id);
  if (!can(ctx.user, 'hr.hiring') && !(await query('SELECT 1 FROM hr_interviews WHERE candidate_id = $1 AND interviewer_id = $2 AND status <> $3', [c.id, ctx.user.id, 'cancelled'])).rowCount) throw missing('candidate');
  return openStored(c.file);
}

// ---------------------------------------------------------------- interviews
const INTERVIEWS = `SELECT i.*, coalesce(u.display_name, u.name) AS interviewer, c.name AS candidate, c.file IS NOT NULL AS has_cv, j.title AS job
  FROM hr_interviews i JOIN hr_candidates c ON c.id = i.candidate_id JOIN hr_jobs j ON j.id = c.job_id LEFT JOIN clinic_users u ON u.id = i.interviewer_id`;
const interviewJson = (clinic, i) => {
  const at = localParts(i.starts_at, clinic.timezone || 'UTC');
  return { id: i.id, date: at.date, time: at.time, interviewer: i.interviewer, interviewerId: i.interviewer_id, place: i.place, status: i.status, rating: i.rating, notes: i.notes };
};
export async function saveInterview(ctx, id, body) {
  need(ctx);
  const { clinic, user } = ctx;
  const e = {};
  const place = textOf(body?.place, 120, 'place', e);
  if (!isDay(body?.date) || body.date < clinicToday(clinic)) e.date = 'Choose today or later';
  if (!TIME.test(body?.time ?? '')) e.time = 'Enter a time';
  throwIf(e);
  const by = await chosen(clinic, body?.interviewer, 'interviewer', 'Choose who interviews them');
  const at = zonedInstant(body.date, body.time, clinic.timezone || 'UTC');
  return tx(async (t) => {
    let c;
    if (id) {
      const i = (await t.query('SELECT * FROM hr_interviews WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id])).rows[0];
      if (!i) throw missing('interview');
      if (i.status !== 'planned') throw wrong('This interview is over.');
      c = await load(t, clinic, i.candidate_id);
      await t.query('UPDATE hr_interviews SET starts_at = $2, interviewer_id = $3, place = $4 WHERE id = $1', [i.id, at, by.id, place]);
    } else {
      c = await load(t, clinic, body?.candidate, true);
      if (['hired', 'rejected'].includes(c.stage)) throw wrong('They aren’t being considered any more.');
      await t.query('INSERT INTO hr_interviews (clinic_id, candidate_id, starts_at, interviewer_id, place) VALUES ($1, $2, $3, $4, $5)', [clinic.id, c.id, at, by.id, place]);
      if (c.stage === 'applied') await t.query(`UPDATE hr_candidates SET stage = 'interview', updated_at = now() WHERE id = $1`, [c.id]);
    }
    await log(t, ctx, 'interview_planned', null, { name: c.name, when: `${body.date} ${body.time}`, interviewer: by.name });
    await notify(t, clinic.id, [by.id], { kind: 'interview', title: `Interview with ${c.name}`, body: [`${dayName(body.date)}, ${body.time}`, place].filter(Boolean).join(' · '), path: 'my-hr?tab=interviews' }, user.id);
    return { ok: true };
  });
}
/** Done, with a rating and notes: recruitment, or the interviewer. Or cancelled. */
export async function closeInterview(ctx, id, body) {
  hrFor(ctx);
  const { clinic, user } = ctx;
  const i = (await query(`${INTERVIEWS} WHERE i.id = $1 AND i.clinic_id = $2`, [id, clinic.id])).rows[0];
  if (!i || (!can(user, 'hr.hiring') && i.interviewer_id !== user.id)) throw missing('interview');
  if (i.status !== 'planned') throw wrong('This interview is over.');
  const cancel = body?.status === 'cancelled';
  const e = {};
  const notes = textOf(body?.notes, 2000, 'notes', e, cancel ? null : 'Write what you thought');
  const rating = body?.rating ? Number(body.rating) : null;
  if (!cancel && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) e.rating = 'Choose a rating';
  throwIf(e);
  await tx(async (t) => {
    await t.query('UPDATE hr_interviews SET status = $2, rating = $3, notes = $4 WHERE id = $1', [i.id, cancel ? 'cancelled' : 'done', cancel ? null : rating, notes]);
    if (cancel) await notify(t, clinic.id, [i.interviewer_id], { kind: 'interview', title: `The interview with ${i.candidate} is cancelled`, body: notes, path: 'my-hr?tab=interviews' }, user.id);
  });
  return { ok: true };
}
/** The interviews this person holds. */
export async function myInterviews(ctx) {
  hrFor(ctx);
  const { rows } = await query(`${INTERVIEWS} WHERE i.clinic_id = $1 AND i.interviewer_id = $2 AND i.status <> 'cancelled' AND (i.status = 'planned' OR i.starts_at > now() - interval '60 days') ORDER BY i.status = 'done', i.starts_at`, [ctx.clinic.id, ctx.user.id]);
  return { interviews: rows.map((i) => ({ ...interviewJson(ctx.clinic, i), candidate: i.candidate, candidateId: i.candidate_id, job: i.job, hasCv: i.has_cv })) };
}

// ---------------------------------------------------------------- hired
/** What the invite form starts with. */
export async function forInvite(ctx, id) {
  need(ctx);
  const [c] = await candidatesOf(ctx.clinic, 'c.id = $2', isUuid(id) ? id : null);
  if (!c) throw missing('candidate');
  if (c.stage === 'hired') throw wrong('They were already hired.');
  return { candidate: { id: c.id, name: c.name, email: c.email, mobile: c.mobile, role: c.role, job: c.job } };
}
/** After their account was made: the candidate is hired and what is known about them goes onto their record. */
export async function hired(ctx, id, staffId, joinedOn = null) {
  const { clinic } = ctx;
  await ensureEmployees(clinic);
  await tx(async (t) => {
    const c = await load(t, clinic, id, true);
    if (c.stage === 'hired') return;
    const j = (await t.query('SELECT * FROM hr_jobs WHERE id = $1', [c.job_id])).rows[0];
    await t.query(`UPDATE hr_candidates SET stage = 'hired', clinic_user_id = $2, file = NULL, updated_at = now() WHERE id = $1`, [c.id, staffId]);
    await t.query(`UPDATE clinic_users SET job_title = $2, department_id = $3 WHERE id = $1`, [staffId, j.title, j.department_id]);
    await t.query(`UPDATE hr_employees SET employment_type = $2, employment_status = 'probation', joined_on = $3 WHERE clinic_user_id = $1`, [staffId, j.employment_type, joinedOn]);
    if (c.file) await t.query('INSERT INTO hr_documents (clinic_id, clinic_user_id, name, file, hr_only, uploaded_by) VALUES ($1, $2, $3, $4, true, $5)', [clinic.id, staffId, 'CV', JSON.stringify(c.file), ctx.user.id]);
    if (!(await t.query('SELECT 1 FROM hr_onboarding WHERE clinic_user_id = $1 LIMIT 1', [staffId])).rowCount) await giveSteps(t, ctx, { id: staffId, name: c.name });
    await t.query(`UPDATE hr_interviews SET status = 'cancelled' WHERE candidate_id = $1 AND status = 'planned'`, [c.id]);
    const n = (await t.query(`SELECT count(*)::int AS n FROM hr_candidates WHERE job_id = $1 AND stage = 'hired'`, [j.id])).rows[0].n;
    if (n >= j.openings) await t.query(`UPDATE hr_jobs SET status = 'closed' WHERE id = $1`, [j.id]);
    await log(t, ctx, 'candidate_hired', { id: staffId, name: c.name }, { job: j.title });
  });
}
