// Tasks. A lead gives tasks to the people they cover ("Give Paracetamol 500 mg to Meena Sharma at 10:00"): who does it,
// what to do, its category and priority, the patient if any, when (once, at several set times, or on a repeating
// schedule: see taskSchedules.js), a deadline, attachments and a reminder. The person it is for starts it, marks it
// done with a note, or reports that they couldn't do it and why; the lead tracks what is pending, in progress, overdue
// and done, and can change, reassign or cancel it. Every step is in the audit log, which is the task's history.
//
// Who covers whom (gives, tracks, changes) is in taskTeams.js. Medication tasks (a category marked "medication") carry
// the medicine, dose, route and frequency; only roles that write clinical notes give or change them, only clinical
// roles carry them out, and a missed dose is recorded as "couldn't do" with the reason.
import crypto from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { granted } from '../lib/clinicRoles.js';
import { discardDocument, readDocument, scanDocument, sniffDocument, storeDocument } from '../lib/documentStore.js';
import { addDays, dayKeyOf, localParts, mins, zonedInstant } from '../lib/zonedTime.js';
import { notify } from './notifications.js';
import { loadPatient, patientJson } from './patients.js';
import { isUuid } from './overview.js';
import { clinicToday } from './staff.js';
import { assignees, categoriesOf, coveredIds, coversEveryone, filterLists, isClinical, mayGiveMedication, mayGiveTasks } from './taskTeams.js';
import { createSchedule, describeRule } from './taskSchedules.js';

export { mayGiveTasks };
export const MAX_TASKS_AT_ONCE = 60;
const DEFAULT_LENGTH = 15; // minutes a task takes when nobody said: for spotting two at once
export const ACTIVE = ['open', 'in_progress'];
export const STATUS_LABEL = { open: 'Pending', in_progress: 'In progress', done: 'Completed', not_done: 'Couldn’t do', cancelled: 'Cancelled' };
export const PRIORITIES = ['low', 'medium', 'high'];
export const ROUTES = ['By mouth', 'Under the tongue', 'Injection (IV)', 'Injection (IM)', 'Injection (under the skin)', 'On the skin', 'Eye drops', 'Ear drops', 'Inhaled', 'Nasal', 'Rectal', 'Other'];
export const REMINDERS = [0, 15, 30, 60, 120, 1440];

/** Clinical roles and "To anyone" roles see all of a patient's tasks on the record; others only those given to or by them. */
const seesAllPatientTasks = (user) => coversEveryone(user) || granted(user.permissions?.['clinical.view']);
const canPickPatient = (user) => granted(user.permissions?.['patients.view']);

// ---------------------------------------------------------------- times
const tzOf = (clinic) => clinic.timezone || 'UTC';
/** The instant of a local date and time (no time: the end of that day). */
export const instantOf = (clinic, date, time) => (time ? zonedInstant(date, time, tzOf(clinic)) : new Date(zonedInstant(date, '23:59', tzOf(clinic)).getTime() + 59_000));
const parts = (clinic, instant) => localParts(instant, tzOf(clinic));
const fmtDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
/** "Tue 23 Dec, 10:00" or "Tue 23 Dec" (due by the end of the day). */
export function whenText(clinic, instant, allDay) {
  if (!instant) return 'No due time';
  const p = parts(clinic, instant);
  return allDay ? fmtDate(p.date) : `${fmtDate(p.date)}, ${p.time}`;
}

// ---------------------------------------------------------------- reading
const SELECT = `
  SELECT t.*, p.name AS patient_name, p.patient_no, a.name AS assignee_name, a.job_title AS assignee_title, a.department_id AS assignee_department,
         ar.name AS assignee_role, c.name AS creator_name, d.name AS done_by_name, cat.name AS category_name, cat.is_medication,
         s.freq AS schedule_freq, s.status AS schedule_status,
         (SELECT count(*) FROM clinic_tasks o WHERE o.batch_id = t.batch_id AND o.status IN ('open', 'in_progress') AND o.due_at > t.due_at)::int AS later_open,
         (SELECT count(*) FROM clinic_task_files f WHERE f.removed_at IS NULL AND (f.task_id = t.id OR (t.schedule_id IS NOT NULL AND f.schedule_id = t.schedule_id)))::int AS file_count
    FROM clinic_tasks t
    JOIN clinic_users a ON a.id = t.assigned_to
    LEFT JOIN clinic_roles ar ON ar.clinic_id = a.clinic_id AND ar.key = CASE WHEN a.role = 'admin' THEN 'manager' ELSE a.role END
    JOIN clinic_users c ON c.id = t.created_by
    LEFT JOIN clinic_users d ON d.id = t.done_by
    LEFT JOIN patients p ON p.id = t.patient_id
    LEFT JOIN clinic_task_categories cat ON cat.id = t.category_id
    LEFT JOIN clinic_task_schedules s ON s.id = t.schedule_id`;

const OVERDUE_SQL = `(t.status IN ('open', 'in_progress') AND coalesce(t.deadline_at, t.due_at) < now())`;
const isOverdue = (r) => ACTIVE.includes(r.status) && !!(r.deadline_at ?? r.due_at) && new Date(r.deadline_at ?? r.due_at) < new Date();
const isMedication = (r) => !!r.is_medication;
/** Medication details compared field by field (the database keeps the keys in its own order). */
export const sameMedication = (a, b) => ['name', 'dose', 'route', 'frequency'].every((k) => (a?.[k] ?? '') === (b?.[k] ?? '')) && !a === !b;

/** What the viewer may do with a task. `covered`: the ids they cover (null: everyone). */
function abilities(r, user, covered) {
  const mine = r.assigned_to === user.id;
  const gave = r.created_by === user.id;
  const leads = r.assigned_to !== user.id && mayGiveTasks(user) && (covered === null || covered.includes(r.assigned_to));
  const involved = mine || gave || leads;
  const manage = (gave || leads) && (!isMedication(r) || mayGiveMedication(user));
  const active = ACTIVE.includes(r.status);
  return {
    start: r.status === 'open' && involved,
    complete: active && involved,
    notDone: active && involved,
    reopen: ['done', 'not_done'].includes(r.status) && involved || r.status === 'in_progress' && involved,
    edit: active && manage,
    cancel: active && manage,
    attach: involved && r.status !== 'cancelled',
  };
}

export function taskJson(r, clinic, user, covered) {
  const due = r.due_at ? parts(clinic, r.due_at) : null;
  const deadline = r.deadline_at ? parts(clinic, r.deadline_at) : null;
  return {
    id: r.id,
    batchId: r.batch_id,
    title: r.title,
    instructions: r.instructions,
    category: r.category_id ? { id: r.category_id, name: r.category_name, medication: !!r.is_medication } : null,
    priority: r.priority,
    medication: r.medication ?? null,
    patient: r.patient_id ? { id: r.patient_id, name: r.patient_name, patientNo: r.patient_no } : null,
    assignedTo: { id: r.assigned_to, name: r.assignee_name, role: r.assignee_role ?? '', jobTitle: r.assignee_title ?? '', me: r.assigned_to === user.id },
    createdBy: { id: r.created_by, name: r.creator_name, me: r.created_by === user.id },
    dueDate: due?.date ?? null,
    dueTime: due && !r.due_all_day ? due.time : null,
    deadlineDate: deadline?.date ?? null,
    deadlineTime: deadline?.time ?? null,
    durationMin: r.duration_min,
    remindMin: r.remind_min,
    overdue: isOverdue(r),
    status: r.status,
    statusLabel: STATUS_LABEL[r.status],
    startedAt: r.started_at,
    doneAt: r.done_at,
    doneBy: r.done_by ? { id: r.done_by, name: r.done_by_name } : null,
    note: r.done_note,
    schedule: r.schedule_id ? { id: r.schedule_id, freq: r.schedule_freq, status: r.schedule_status } : null,
    files: r.file_count ?? 0,
    laterOpen: r.later_open ?? 0,
    createdAt: r.created_at,
    can: abilities(r, user, covered),
  };
}

const TABS = ['mine', 'team', 'patient', 'completed'];
const STATUS_FILTERS = ['active', 'open', 'in_progress', 'overdue', 'done', 'not_done', 'cancelled', 'closed', 'any'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Which tasks the viewer sees, as SQL: their own (given to or by them) and those of the people they cover. `tab`:
 * mine (given to me), team (given to the people I cover, or by me to someone else), or both.
 */
function visibility(user, covered, tab, params) {
  params.push(user.id);
  const me = `$${params.length}`;
  if (tab === 'mine') return `t.assigned_to = ${me}`;
  let team;
  if (!mayGiveTasks(user)) team = `(t.assigned_to <> ${me} AND t.created_by = ${me})`;
  else if (covered === null) team = `t.assigned_to <> ${me}`;
  else {
    params.push(covered);
    team = `(t.assigned_to <> ${me} AND (t.assigned_to = ANY($${params.length}::uuid[]) OR t.created_by = ${me}))`;
  }
  return tab === 'team' ? team : `(t.assigned_to = ${me} OR ${team})`;
}

/** Adds the list filters to `where`: department, team, person, priority, category, status, day or range, patient, text. */
async function filterSql(clinic, q, params, { defaultStatus }) {
  const where = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('$?', `$${params.length}`)); };
  // Ids that aren't ids match nothing (rather than failing).
  for (const k of ['department', 'team', 'member', 'category', 'patient']) if (q[k] && !isUuid(String(q[k]))) where.push('false');
  if (q.department && isUuid(String(q.department))) add('a.department_id = $?::uuid', String(q.department));
  if (q.team && isUuid(String(q.team))) add(`(t.assigned_to IN (SELECT member_id FROM clinic_team_members WHERE team_id = $?::uuid) OR t.assigned_to = (SELECT lead_id FROM clinic_teams WHERE id = $?::uuid))`, String(q.team));
  if (q.member && isUuid(String(q.member))) add('t.assigned_to = $?::uuid', String(q.member));
  if (PRIORITIES.includes(q.priority)) add('t.priority = $?', q.priority);
  if (q.category && isUuid(String(q.category))) add('t.category_id = $?::uuid', String(q.category));
  if (q.patient && isUuid(String(q.patient))) add('t.patient_id = $?::uuid', String(q.patient));
  if (q.q && String(q.q).trim()) add(`(t.title ILIKE $? OR p.name ILIKE $? OR p.patient_no ILIKE $?)`, `%${String(q.q).trim().replace(/[%_\\]/g, '\\$&')}%`);
  const status = STATUS_FILTERS.includes(q.status) ? q.status : defaultStatus;
  if (status === 'active') where.push(`t.status IN ('open', 'in_progress')`);
  else if (status === 'overdue') where.push(OVERDUE_SQL);
  else if (status === 'closed') where.push(`t.status IN ('done', 'not_done', 'cancelled')`);
  else if (status !== 'any') add('t.status = $?', status);
  const tz = tzOf(clinic);
  if (DATE.test(q.date ?? '')) {
    add(`t.due_at >= $?::timestamptz`, zonedInstant(q.date, '00:00', tz));
    add(`t.due_at < $?::timestamptz`, zonedInstant(addDays(q.date, 1), '00:00', tz));
  } else {
    if (DATE.test(q.from ?? '')) add('coalesce(t.due_at, t.created_at) >= $?::timestamptz', zonedInstant(q.from, '00:00', tz));
    if (DATE.test(q.to ?? '')) add('coalesce(t.due_at, t.created_at) < $?::timestamptz', zonedInstant(addDays(q.to, 1), '00:00', tz));
  }
  return { where, status };
}

/** The counts above the list, for the tab's people: pending, in progress, overdue, due today, and done in the last 7 days. */
async function statsFor(clinic, user, covered, tab) {
  const params = [clinic.id];
  const vis = visibility(user, covered, tab === 'mine' ? 'mine' : tab === 'team' ? 'team' : 'both', params);
  params.push(zonedInstant(clinicToday(clinic), '00:00', tzOf(clinic)));
  const dayStart = `$${params.length}`;
  const r = (await query(
    `SELECT count(*) FILTER (WHERE t.status = 'open')::int AS pending,
            count(*) FILTER (WHERE t.status = 'in_progress')::int AS in_progress,
            count(*) FILTER (WHERE ${OVERDUE_SQL})::int AS overdue,
            count(*) FILTER (WHERE t.status IN ('open', 'in_progress') AND t.due_at >= ${dayStart} AND t.due_at < ${dayStart}::timestamptz + interval '1 day')::int AS due_today,
            count(*) FILTER (WHERE t.status = 'done' AND t.done_at > now() - interval '7 days')::int AS completed,
            count(*) FILTER (WHERE t.status = 'not_done' AND t.done_at > now() - interval '7 days')::int AS not_done
       FROM clinic_tasks t WHERE t.clinic_id = $1 AND ${vis}`,
    params,
  )).rows[0];
  return {
    total: r.pending + r.in_progress + r.completed + r.not_done,
    pending: r.pending, inProgress: r.in_progress, overdue: r.overdue, dueToday: r.due_today, completed: r.completed, notDone: r.not_done,
  };
}

/** What the "Assign task" form needs: the people, categories, templates and options. */
export async function taskOptions(clinic, user) {
  const [people, categories, lists] = await Promise.all([assignees(clinic, user), categoriesOf(clinic), filterLists(clinic, user)]);
  const templates = mayGiveTasks(user)
    ? (await query(`SELECT t.*, c.is_medication FROM clinic_task_templates t LEFT JOIN clinic_task_categories c ON c.id = t.category_id WHERE t.clinic_id = $1 ORDER BY lower(t.name)`, [clinic.id])).rows
    : [];
  return {
    today: clinicToday(clinic),
    timezone: tzOf(clinic),
    canGive: mayGiveTasks(user),
    canGiveMedication: mayGiveMedication(user),
    // A team view only when someone besides the person is theirs to track.
    canSeeTeam: mayGiveTasks(user) && (coversEveryone(user) || people.some((p) => !p.me)),
    canSeeAll: coversEveryone(user),
    canPickPatient: canPickPatient(user),
    canManageTeams: user.canManageSetup,
    assignees: people,
    categories,
    teams: lists.teams,
    departments: lists.departments,
    templates: templates.map(templateJson),
    routes: ROUTES,
    reminders: REMINDERS,
  };
}

export const templateJson = (r) => ({
  id: r.id, name: r.name, title: r.title, instructions: r.instructions, categoryId: r.category_id, priority: r.priority,
  medication: r.medication ?? null, durationMin: r.duration_min, remindMin: r.remind_min, createdBy: r.created_by,
});

/**
 * The task list. `tab`: mine, team, patient (tasks linked to a patient; with `patient`, one patient's, for their
 * record) or completed. Filters: see filterSql. Open tasks come soonest first; closed ones latest first.
 */
export async function listTasks(clinic, user, q = {}) {
  const patientId = q.patient ? String(q.patient) : null;
  if (patientId) await loadPatient(clinic, user, patientId);
  const tab = TABS.includes(q.tab) ? q.tab : patientId ? 'patient' : 'mine';
  if (tab === 'team' && !mayGiveTasks(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role sees only the tasks given to or by them.');
  const covered = await coveredIds(clinic, user);
  const params = [clinic.id];
  let vis;
  if (tab === 'patient' && patientId && seesAllPatientTasks(user)) vis = 'true';
  else vis = visibility(user, covered, tab === 'mine' ? 'mine' : tab === 'team' ? 'team' : 'both', params);
  const { where, status } = await filterSql(clinic, q, params, { defaultStatus: tab === 'completed' ? 'closed' : 'active' });
  if (tab === 'patient') where.push('t.patient_id IS NOT NULL');
  if (tab === 'completed' && !DATE.test(q.from ?? '') && !DATE.test(q.date ?? '')) where.push(`coalesce(t.done_at, t.updated_at) > now() - interval '30 days'`);
  const closed = ['done', 'not_done', 'cancelled', 'closed'].includes(status);
  const order = tab === 'patient' && !patientId ? 'lower(p.name), t.due_at ASC NULLS LAST' : closed ? 'coalesce(t.done_at, t.updated_at) DESC' : `t.due_at ASC NULLS LAST, t.priority = 'high' DESC, t.created_at`;
  const { rows } = await query(`${SELECT} WHERE t.clinic_id = $1 AND ${vis}${where.length ? ` AND ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT 300`, params);
  return {
    tab,
    status,
    tasks: rows.map((r) => taskJson(r, clinic, user, covered)),
    stats: await statsFor(clinic, user, covered, tab),
    ...(await taskOptions(clinic, user)),
  };
}

/** Open tasks given to the person: for the top bar's alerts. */
export async function dueSoonFor(clinic, user) {
  const today = zonedInstant(clinicToday(clinic), '00:00', tzOf(clinic));
  return (await query(
    `SELECT count(*) FILTER (WHERE coalesce(deadline_at, due_at) < now())::int AS overdue,
            count(*) FILTER (WHERE coalesce(deadline_at, due_at) >= now() AND due_at < $3::timestamptz + interval '1 day')::int AS today
       FROM clinic_tasks WHERE clinic_id = $1 AND assigned_to = $2 AND status IN ('open', 'in_progress')`,
    [clinic.id, user.id, today],
  )).rows[0];
}

async function loadTask(db, clinic, id, lock = false) {
  const r = (await db.query(`${SELECT} WHERE t.clinic_id = $1 AND t.id = $2${lock ? ' FOR UPDATE OF t' : ''}`, [clinic.id, id])).rows[0];
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that task. It may have been cancelled.');
  return r;
}

/** Loads a task the viewer may see (given to or by them, given to someone they cover, or on a patient record they see in full). */
async function visibleTask(db, clinic, user, id, lock = false) {
  const r = await loadTask(db, clinic, id, lock);
  const covered = await coveredIds(clinic, user, db);
  const can = abilities(r, user, covered);
  const sees = r.assigned_to === user.id || r.created_by === user.id || (mayGiveTasks(user) && (covered === null || covered.includes(r.assigned_to)));
  if (!sees) {
    let ok = false;
    if (r.patient_id && seesAllPatientTasks(user)) {
      try { await loadPatient(clinic, user, r.patient_id, db); ok = true; } catch { ok = false; }
    }
    if (!ok) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that task. It may have been cancelled.');
  }
  return { r, covered, can };
}

const HISTORY = {
  'task.created': 'Given', 'task.updated': 'Changed', 'task.reassigned': 'Reassigned', 'task.started': 'Started', 'task.done': 'Completed',
  'task.not_done': 'Couldn’t do', 'task.reopened': 'Reopened', 'task.cancelled': 'Cancelled', 'task.file_added': 'File added',
  'task.file_removed': 'File removed', 'task.generated': 'Made by the schedule',
};

function historyLine(r) {
  const m = r.meta ?? {};
  const bits = [];
  if (m.to && (r.action === 'task.created' || r.action === 'task.generated')) bits.push(`to ${m.to}`);
  if (r.action === 'task.reassigned') bits.push(`from ${m.from} to ${m.to}`);
  if (m.changed?.length) bits.push(m.changed.join(', '));
  if (m.due) bits.push(`due ${m.due}`);
  if (m.note) bits.push(`“${m.note}”`);
  if (m.reason) bits.push(`Reason: ${m.reason}`);
  if (m.file) bits.push(m.file);
  return bits.join(' · ');
}

/** One task: its details, the patient, its files and its history. */
export async function taskDetail(clinic, user, id) {
  const { r, covered } = await visibleTask({ query }, clinic, user, id);
  const task = taskJson(r, clinic, user, covered);
  let patient = null;
  if (r.patient_id) {
    if (canPickPatient(user)) {
      try {
        const p = patientJson(await loadPatient(clinic, user, r.patient_id), clinicToday(clinic));
        patient = { id: p.id, name: p.name, patientNo: p.patientNo, age: p.age, gender: p.gender, alerts: p.alerts.map((a) => a.label), canOpen: true };
      } catch { /* outside the viewer's patients: name only */ }
    }
    patient ??= { id: r.patient_id, name: r.patient_name, patientNo: r.patient_no, alerts: [], canOpen: false };
  }
  const files = (await query(
    `SELECT f.id, f.file_name, f.mime, f.size_bytes, f.purpose, f.created_at, f.uploaded_by, u.name AS uploaded_by_name, f.schedule_id
       FROM clinic_task_files f LEFT JOIN clinic_users u ON u.id = f.uploaded_by
      WHERE f.clinic_id = $1 AND f.removed_at IS NULL AND (f.task_id = $2 OR ($3::uuid IS NOT NULL AND f.schedule_id = $3))
      ORDER BY f.created_at`,
    [clinic.id, r.id, r.schedule_id],
  )).rows;
  const history = (await query(
    `SELECT a.action, a.meta, a.created_at, u.name AS actor FROM audit_log a LEFT JOIN clinic_users u ON u.id = a.actor_id
      WHERE a.target_type = 'clinic_task' AND a.target_id = $1 AND a.clinic_id = $2 ORDER BY a.created_at, a.id`,
    [r.id, clinic.id],
  )).rows;
  let schedule = null;
  if (r.schedule_id) {
    const s = (await query('SELECT * FROM clinic_task_schedules WHERE id = $1', [r.schedule_id])).rows[0];
    if (s) schedule = { id: s.id, status: s.status, rule: describeRule(s) };
  }
  return {
    task,
    patient,
    schedule,
    files: files.map((f) => ({
      id: f.id, name: f.file_name, mime: f.mime, size: f.size_bytes, purpose: f.purpose, at: f.created_at, by: f.uploaded_by_name, fromSchedule: !!f.schedule_id,
      canRemove: !f.schedule_id && (f.uploaded_by === user.id || task.can.edit),
    })),
    history: history.map((h) => ({ at: h.created_at, by: h.actor ?? 'CareDayDesk', what: HISTORY[h.action] ?? h.action, detail: historyLine(h) })),
    maxFileMb: config.documentMaxMb,
  };
}

// ---------------------------------------------------------------- giving tasks
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const date = (msg = 'Enter a date') => z.string({ message: msg }).regex(DATE, msg);
const time = z.string().regex(TIME, 'Enter the time as HH:MM');
export const medicationSchema = z.object({
  name: z.string({ message: 'Enter the medicine' }).trim().min(2, 'Enter the medicine').max(80, 'Use at most 80 characters'),
  dose: z.string({ message: 'Enter the dose' }).trim().min(1, 'Enter the dose').max(40, 'Use at most 40 characters'),
  route: z.string({ message: 'Choose how it is given' }).trim().min(2, 'Choose how it is given').max(40, 'Use at most 40 characters'),
  frequency: z.string().trim().max(60, 'Use at most 60 characters').default(''),
});
export const baseFields = {
  title: z.string({ message: 'Enter the task' }).trim().min(2, 'Enter the task').max(120, 'Use at most 120 characters'),
  instructions: z.string().trim().max(2000, 'Use at most 2,000 characters').default(''),
  categoryId: z.string().uuid('Choose a category').nullable().default(null),
  priority: z.enum(PRIORITIES, { error: 'Choose a priority' }).default('medium'),
  medication: medicationSchema.nullable().default(null),
  patientId: z.string().uuid('Choose a patient from the list').nullable().default(null),
  durationMin: z.coerce.number().int().min(5, 'At least 5 minutes').max(480, 'At most 8 hours').nullable().default(null),
  remindMin: z.coerce.number().int().refine((n) => REMINDERS.includes(n), 'Choose a reminder').nullable().default(null),
  notify: z.boolean().default(true),
  confirm: z.boolean().default(false),
};
const deadlineSchema = z.object({ date: date('Enter the deadline date'), time: time.nullable().default(null) }).nullable().default(null);
const scheduleSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('once'), date: date().nullable().default(null), time: time.nullable().default(null) }),
  z.object({ type: z.literal('custom'), slots: z.array(z.object({ date: date(), time: time.nullable().default(null) })).min(1, 'Add at least one date').max(MAX_TASKS_AT_ONCE, `Add at most ${MAX_TASKS_AT_ONCE} dates`) }),
  z.object({
    type: z.literal('recurring'),
    freq: z.enum(['daily', 'weekly', 'monthly', 'interval'], { error: 'Choose how often' }),
    everyDays: z.coerce.number().int().min(2, 'Every 2 to 365 days').max(365, 'Every 2 to 365 days').nullable().default(null),
    weekdays: z.array(z.number().int().min(1).max(7)).max(7).default([]),
    monthDay: z.coerce.number().int().min(1, 'Choose a day of the month').max(31, 'Choose a day of the month').nullable().default(null),
    times: z.array(time).max(12, 'Use at most 12 times a day').default([]),
    startsOn: date('Enter the date it starts'),
    endsOn: date('Enter the end date').nullable().default(null),
  }),
], { error: 'Choose when it is done' });

/**
 * Checks what a task says and who it is for, adding messages to `fields`: the category (and the medication details
 * and clinical roles a medication task needs), the people (covered by the viewer), and the patient. Returns the
 * category, the patient and the people's names.
 */
export async function checkTask(db, clinic, user, v, people, fields, { keepPatient = null, keepCategory = null } = {}) {
  let category = null;
  if (v.categoryId) {
    category = (await db.query('SELECT * FROM clinic_task_categories WHERE clinic_id = $1 AND id = $2', [clinic.id, v.categoryId])).rows[0];
    if (!category || (category.archived_at && category.id !== keepCategory)) fields.categoryId = 'Choose one of the clinic’s categories';
  }
  const medication = !!category?.is_medication;
  if (medication) {
    if (!mayGiveMedication(user)) fields.categoryId = 'Only roles that write clinical notes give medication tasks';
    if (!v.medication) fields['medication.name'] = 'Enter the medicine, dose and route';
    if (!v.patientId) fields.patientId = 'Choose the patient the medicine is for';
  } else v.medication = null;

  const covered = await coveredIds(clinic, user, db);
  const names = {};
  if (people.length) {
    const rows = (await db.query(`SELECT id, name FROM clinic_users WHERE clinic_id = $1 AND status <> 'disabled' AND id = ANY($2)`, [clinic.id, people])).rows;
    rows.forEach((r) => { names[r.id] = r.name; });
    const outside = people.filter((id) => !names[id] || (covered !== null && !covered.includes(id)));
    if (outside.length) fields.assignees = coversEveryone(user) ? 'Choose people on this clinic’s staff' : 'Choose people you cover (your team or department)';
    else if (medication) {
      const notClinical = [];
      for (const id of people) if (!(await isClinical(db, clinic.id, id))) notClinical.push(names[id]);
      if (notClinical.length) fields.assignees = `${notClinical.join(', ')} ${notClinical.length === 1 ? 'isn’t' : 'aren’t'} in a clinical role, so can’t be given medication`;
    }
  }
  let patient = null;
  if (v.patientId && v.patientId !== keepPatient) {
    if (!canPickPatient(user)) fields.patientId = 'Your role can’t choose patients';
    else {
      try { patient = await loadPatient(clinic, user, v.patientId, db); } catch { fields.patientId = 'Choose a patient you can see'; }
    }
  }
  return { category, medication, patient, names };
}

/**
 * Can these people do the task at these times? Leave is a hard stop. A day off, time outside their hours, a clinic
 * holiday, or another task for them at the same time is a warning the person giving the task confirms.
 * `slots`: [{ userId, at, allDay, durationMin }]. `skip`: task ids to leave out (the one being changed).
 */
export async function checkAvailability(db, clinic, slots, names, { skip = [] } = {}) {
  const blocks = [];
  const warnings = [];
  const dated = slots.filter((s) => s.at);
  if (!dated.length) return { blocks, warnings };
  const local = dated.map((s) => ({ ...s, ...parts(clinic, s.at) }));
  const dates = local.map((s) => s.date).sort();
  const from = dates[0];
  const to = dates.at(-1);
  const ids = [...new Set(local.map((s) => s.userId))];
  const users = new Map((await db.query('SELECT id, name, is_practitioner, weekly_schedule FROM clinic_users WHERE id = ANY($1)', [ids])).rows.map((u) => [u.id, u]));
  const leave = (await db.query(
    `SELECT clinic_user_id, to_char(start_date, 'YYYY-MM-DD') AS s, to_char(end_date, 'YYYY-MM-DD') AS e, kind, sessions
       FROM clinic_staff_leave WHERE clinic_user_id = ANY($1) AND status = 'approved' AND end_date >= $2::date AND start_date <= $3::date`,
    [ids, from, to],
  )).rows;
  const holidays = new Map((await db.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day, name, open_from FROM clinic_holidays WHERE clinic_id = $1 AND day BETWEEN $2::date AND $3::date`, [clinic.id, from, to])).rows.map((h) => [h.day, h]));
  const seen = new Set();
  const once = (list, text) => { if (!seen.has(text)) { seen.add(text); list.push(text); } };
  for (const s of local) {
    const u = users.get(s.userId);
    const who = names[s.userId] ?? u?.name ?? 'They';
    const own = leave.find((l) => l.clinic_user_id === s.userId && l.s <= s.date && l.e >= s.date);
    if (own?.kind === 'leave') { once(blocks, `${who} is on leave on ${fmtDate(s.date)}`); continue; }
    const holiday = holidays.get(s.date);
    if (holiday && !holiday.open_from) { once(warnings, `The clinic is closed on ${fmtDate(s.date)} (${holiday.name})`); continue; }
    const weekly = (u?.is_practitioner ? u.weekly_schedule ?? clinic.opening_hours : clinic.opening_hours) ?? null;
    const sessions = own?.kind === 'hours' ? own.sessions ?? [] : weekly ? weekly[dayKeyOf(s.date)] ?? [] : null;
    if (sessions && !sessions.length) once(warnings, `${who} doesn’t work on ${fmtDate(s.date)}`);
    else if (sessions && !s.allDay && !sessions.some((x) => mins(x.from) <= s.minutes && s.minutes < mins(x.to))) {
      once(warnings, `${s.time} on ${fmtDate(s.date)} is outside ${who}’s hours (${sessions.map((x) => `${x.from}–${x.to}`).join(', ')})`);
    }
  }
  // Another open task for the same person at the same time.
  for (const s of dated.filter((x) => !x.allDay)) {
    const start = new Date(s.at);
    const end = new Date(start.getTime() + (s.durationMin ?? DEFAULT_LENGTH) * 60_000);
    const clash = (await db.query(
      `SELECT title, due_at FROM clinic_tasks
        WHERE clinic_id = $1 AND assigned_to = $2 AND status IN ('open', 'in_progress') AND NOT due_all_day AND due_at IS NOT NULL AND id <> ALL($5::uuid[])
          AND due_at < $4 AND due_at + make_interval(mins => coalesce(duration_min, ${DEFAULT_LENGTH})) > $3
        ORDER BY due_at LIMIT 1`,
      [clinic.id, s.userId, start, end, skip],
    )).rows[0];
    if (clash) once(warnings, `${names[s.userId] ?? 'They'} already has “${clash.title}” at ${parts(clinic, clash.due_at).time} on ${fmtDate(parts(clinic, clash.due_at).date)}`);
  }
  return { blocks, warnings };
}

/** Throws the field errors, or the warnings the person must confirm (409 CONFLICTS), if any. */
export function raiseChecks(fields, { blocks, warnings }, confirm, key = 'assignees') {
  if (blocks.length && !fields[key]) fields[key] = blocks.join('; ');
  if (Object.keys(fields).length) throw validationError(fields);
  if (warnings.length && !confirm) {
    throw new HttpError(409, 'CONFLICTS', 'Check these before you go on.', { warnings });
  }
}

export const logTask = (db, { clinic, user, ip }, action, taskId, meta = {}) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action, clinicId: clinic.id, targetType: 'clinic_task', targetId: taskId, meta, ip }, db);

/**
 * Gives a task to one person or several (bulk: one task each): once (with or without a date and time), at several set
 * dates and times ("custom"), or on a repeating schedule (see taskSchedules.js).
 */
export async function createTasks(ctx, body) {
  const { clinic, user } = ctx;
  if (!mayGiveTasks(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t give tasks.');
  const v = parse(z.object({
    ...baseFields,
    assignees: z.array(z.string().uuid('Choose who does it'), { message: 'Choose who does it' }).min(1, 'Choose who does it').max(50, 'Choose at most 50 people'),
    schedule: scheduleSchema.default({ type: 'once', date: null, time: null }),
    deadline: deadlineSchema,
  }), body);
  const people = [...new Set(v.assignees)];
  if (v.schedule.type === 'recurring') return createSchedule(ctx, v, people);
  const today = clinicToday(clinic);
  const fields = {};
  const slots = v.schedule.type === 'once'
    ? [{ date: v.schedule.date, time: v.schedule.date ? v.schedule.time : null }]
    : [...new Map(v.schedule.slots.map((s) => [`${s.date} ${s.time ?? ''}`, s])).values()].sort((a, b) => `${a.date}${a.time ?? '99'}`.localeCompare(`${b.date}${b.time ?? '99'}`));
  if (v.schedule.type === 'once' && v.schedule.time && !v.schedule.date) fields['schedule.date'] = 'Enter the date';
  if (slots.some((s) => s.date && s.date < today)) fields['schedule.date'] = 'Choose today or a later date';
  const count = slots.length * people.length;
  if (count > MAX_TASKS_AT_ONCE) fields.assignees = `That makes ${count} tasks; give at most ${MAX_TASKS_AT_ONCE} at once`;
  let deadline = null;
  if (v.deadline) {
    deadline = instantOf(clinic, v.deadline.date, v.deadline.time);
    const last = slots.filter((s) => s.date).map((s) => instantOf(clinic, s.date, s.time)).sort((a, b) => b - a)[0];
    if (v.deadline.date < today) fields['deadline.date'] = 'Choose today or a later date';
    else if (last && deadline < last) fields['deadline.date'] = 'The deadline is before the task is due';
  }
  return tx(async (t) => {
    const { patient, names } = await checkTask(t, clinic, user, v, people, fields);
    const dues = slots.map((s) => (s.date ? { at: instantOf(clinic, s.date, s.time), allDay: !s.time } : { at: null, allDay: false }));
    const plan = people.flatMap((userId) => dues.map((d) => ({ userId, ...d, durationMin: v.durationMin })));
    if (!Object.keys(fields).length) raiseChecks(fields, await checkAvailability(t, clinic, plan, names), v.confirm);
    else throw validationError(fields);

    const batch = crypto.randomUUID();
    const ids = [];
    for (const p of plan) {
      const { rows } = await t.query(
        `INSERT INTO clinic_tasks (clinic_id, batch_id, title, instructions, patient_id, assigned_to, created_by, due_at, due_all_day,
                                   category_id, priority, deadline_at, duration_min, medication, remind_min)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
        [clinic.id, batch, v.title, v.instructions, v.patientId, p.userId, user.id, p.at, p.allDay, v.categoryId, v.priority, deadline, v.durationMin, v.medication, v.remindMin],
      );
      ids.push(rows[0].id);
      await logTask(t, ctx, 'task.created', rows[0].id, {
        title: v.title, to: names[p.userId], ...(patient ? { patient: patient.name } : {}), ...(p.at ? { due: whenText(clinic, p.at, p.allDay) } : {}),
        priority: v.priority, ...(v.medication ? { medication: v.medication } : {}),
      });
    }
    if (v.notify) {
      for (const userId of people) {
        const mine = plan.map((p, i) => ({ ...p, id: ids[i] })).filter((p) => p.userId === userId);
        await notify(t, clinic.id, [userId], {
          kind: 'task.assigned',
          title: mine.length > 1 ? `${mine.length} new tasks: ${v.title}` : `New task: ${v.title}`,
          body: [mine[0].at ? `Due ${whenText(clinic, mine[0].at, mine[0].allDay)}` : 'No due time', patient?.name, `from ${user.name}`].filter(Boolean).join(' · '),
          path: `tasks?task=${mine[0].id}`,
          taskId: mine[0].id,
        }, user.id);
      }
    }
    const covered = await coveredIds(clinic, user, t);
    const created = (await t.query(`${SELECT} WHERE t.id = ANY($1) ORDER BY t.due_at NULLS LAST`, [ids])).rows.map((r) => taskJson(r, clinic, user, covered));
    return { created: created.length, tasks: created, to: people.map((id) => names[id]).join(', ') };
  });
}

/**
 * Changes an open task: what, category, priority, medication, patient, who (reassigning it), when and the deadline.
 * Who gave it, or someone covering the person it's for; medication tasks only by roles that write clinical notes.
 */
export async function updateTask(ctx, id, body) {
  const { clinic, user } = ctx;
  const v = parse(z.object({
    ...baseFields,
    assignedTo: z.string({ message: 'Choose who does it' }).uuid('Choose who does it'),
    date: date().nullable().default(null),
    time: time.nullable().default(null),
    deadline: deadlineSchema,
  }), body);
  return tx(async (t) => {
    const { r, can, covered } = await visibleTask(t, clinic, user, id, true);
    if (!can.edit) {
      throw new HttpError(ACTIVE.includes(r.status) ? 403 : 409, ACTIVE.includes(r.status) ? 'FORBIDDEN' : 'NOT_OPEN',
        !ACTIVE.includes(r.status) ? 'This task is no longer open, so it can’t be changed.'
          : isMedication(r) ? 'Only roles that write clinical notes change medication tasks.' : 'Only the person who gave this task, or their lead, can change it.');
    }
    const fields = {};
    if (v.time && !v.date) fields.date = 'Enter the date';
    const reassigned = v.assignedTo !== r.assigned_to;
    const { patient, names } = await checkTask(t, clinic, user, v, [v.assignedTo], fields, { keepPatient: r.patient_id, keepCategory: r.category_id });
    if (fields.assignees) { fields.assignedTo = fields.assignees; delete fields.assignees; }
    const due = v.date ? instantOf(clinic, v.date, v.time) : null;
    const allDay = !!v.date && !v.time;
    const deadline = v.deadline ? instantOf(clinic, v.deadline.date, v.deadline.time) : null;
    if (deadline && due && deadline < due) fields['deadline.date'] = 'The deadline is before the task is due';
    const before = taskJson(r, clinic, user, covered);
    const dueChanged = before.dueDate !== v.date || before.dueTime !== (allDay ? null : v.time);
    if (dueChanged && v.date && v.date < clinicToday(clinic)) fields.date = 'Choose today or a later date';
    const checks = (reassigned || dueChanged) && due
      ? await checkAvailability(t, clinic, [{ userId: v.assignedTo, at: due, allDay, durationMin: v.durationMin }], names, { skip: [r.id] })
      : { blocks: [], warnings: [] };
    raiseChecks(fields, checks, v.confirm, 'assignedTo');

    const changed = [];
    if (v.title !== r.title) changed.push('Task');
    if (v.instructions !== r.instructions) changed.push('Instructions');
    if (v.categoryId !== r.category_id) changed.push('Category');
    if (v.priority !== r.priority) changed.push('Priority');
    if (sameMedication(v.medication, r.medication) === false) changed.push('Medication');
    if (v.patientId !== r.patient_id) changed.push('Patient');
    if (dueChanged) changed.push('Due');
    if ((deadline?.getTime() ?? null) !== (r.deadline_at ? new Date(r.deadline_at).getTime() : null)) changed.push('Deadline');
    if (v.durationMin !== r.duration_min) changed.push('Length');
    if (v.remindMin !== r.remind_min) changed.push('Reminder');
    if (!changed.length && !reassigned) return { changed: [] };
    try {
      await t.query(
        `UPDATE clinic_tasks SET title = $2, instructions = $3, assigned_to = $4, patient_id = $5, due_at = $6, due_all_day = $7, category_id = $8, priority = $9,
                medication = $10, deadline_at = $11, duration_min = $12, remind_min = $13, updated_at = now(),
                reminded_at = CASE WHEN $14 THEN NULL ELSE reminded_at END, overdue_notified_at = CASE WHEN $14 OR $15 THEN NULL ELSE overdue_notified_at END,
                deadline_reminded_at = CASE WHEN $15 THEN NULL ELSE deadline_reminded_at END,
                started_at = CASE WHEN $16 THEN NULL ELSE started_at END, started_by = CASE WHEN $16 THEN NULL ELSE started_by END,
                status = CASE WHEN $16 THEN 'open' ELSE status END
          WHERE id = $1`,
        [r.id, v.title, v.instructions, v.assignedTo, v.patientId, due, allDay, v.categoryId, v.priority, v.medication, deadline, v.durationMin, v.remindMin,
          dueChanged, changed.includes('Deadline'), reassigned],
      );
    } catch (err) {
      if (err.code === '23505') throw validationError({ date: 'This schedule already has a task at that time' });
      throw err;
    }
    const path = `tasks?task=${r.id}`;
    if (reassigned) {
      await logTask(t, ctx, 'task.reassigned', r.id, { title: v.title, from: r.assignee_name, to: names[v.assignedTo], ...(changed.length ? { changed } : {}) });
      if (v.notify) {
        await notify(t, clinic.id, [v.assignedTo], { kind: 'task.assigned', title: `Task reassigned to you: ${v.title}`, body: `${due ? `Due ${whenText(clinic, due, allDay)} · ` : ''}from ${user.name}`, path, taskId: r.id }, user.id);
      }
      await notify(t, clinic.id, [r.assigned_to], { kind: 'task.reassigned', title: `Task moved to ${names[v.assignedTo]}: ${v.title}`, body: `By ${user.name}`, path, taskId: r.id }, user.id);
    } else {
      await logTask(t, ctx, 'task.updated', r.id, { title: v.title, to: r.assignee_name, changed, ...(patient ? { patient: patient.name } : {}), ...(dueChanged && due ? { due: whenText(clinic, due, allDay) } : {}) });
      if (v.notify) await notify(t, clinic.id, [r.assigned_to], { kind: 'task.updated', title: `Task changed: ${v.title}`, body: `${changed.join(', ')} · by ${user.name}`, path, taskId: r.id }, user.id);
    }
    return { changed: reassigned ? ['Who does it', ...changed] : changed, task: taskJson(await loadTask(t, clinic, r.id), clinic, user, covered) };
  });
}

/**
 * Moves a task along: start it (in progress), complete it (with a note), report that it couldn't be done (with the
 * reason: a missed dose, a patient who refused), or put it back to pending (stop, or reopen a closed one).
 */
export async function setTaskStatus(ctx, id, body) {
  const { clinic, user } = ctx;
  const v = parse(z.object({
    status: z.enum(['open', 'in_progress', 'done', 'not_done'], { error: 'Choose what happened' }),
    note: z.string().trim().max(1000, 'Use at most 1,000 characters').default(''),
  }), body);
  return tx(async (t) => {
    const { r, can, covered } = await visibleTask(t, clinic, user, id, true);
    const fail = (status, code, message) => { throw new HttpError(status, code, message); };
    if (r.status === 'cancelled') fail(409, 'NOT_OPEN', 'This task was cancelled.');
    if (v.status === 'in_progress') {
      if (r.status !== 'open') fail(409, 'NOT_OPEN', r.status === 'in_progress' ? 'This task is already in progress.' : 'This task is already closed.');
      if (!can.start) fail(403, 'FORBIDDEN', 'Only the person it is for, who gave it, or their lead can update this task.');
      await t.query(`UPDATE clinic_tasks SET status = 'in_progress', started_at = now(), started_by = $2, updated_at = now() WHERE id = $1`, [r.id, user.id]);
      await logTask(t, ctx, 'task.started', r.id, { title: r.title, to: r.assignee_name });
    } else if (v.status === 'done' || v.status === 'not_done') {
      if (!ACTIVE.includes(r.status)) fail(409, 'NOT_OPEN', r.status === 'done' ? 'This task is already done.' : 'This task is already closed.');
      if (!can.complete) fail(403, 'FORBIDDEN', 'Only the person it is for, who gave it, or their lead can update this task.');
      if (v.status === 'not_done' && v.note.length < 3) throw validationError({ note: 'Say why it couldn’t be done' });
      await t.query(`UPDATE clinic_tasks SET status = $2, done_at = now(), done_by = $3, done_note = $4, updated_at = now() WHERE id = $1`, [r.id, v.status, user.id, v.note]);
      await logTask(t, ctx, v.status === 'done' ? 'task.done' : 'task.not_done', r.id, {
        title: r.title, to: r.assignee_name, ...(v.status === 'done' && v.note ? { note: v.note } : {}), ...(v.status === 'not_done' ? { reason: v.note } : {}),
        ...(r.medication ? { medication: r.medication, patient: r.patient_name } : {}),
      });
      const done = v.status === 'done';
      await notify(t, clinic.id, [r.created_by, r.assigned_to], {
        kind: done ? 'task.done' : 'task.not_done',
        title: done ? `Done: ${r.title}` : `Couldn’t do: ${r.title}`,
        body: [`${r.assignee_name}${r.patient_name ? ` · ${r.patient_name}` : ''}`, v.note && (done ? `“${v.note}”` : `Reason: ${v.note}`)].filter(Boolean).join(' · '),
        path: `tasks?task=${r.id}`,
        taskId: r.id,
      }, user.id);
    } else {
      if (!can.reopen) fail(r.status === 'open' ? 409 : 403, r.status === 'open' ? 'NOT_DONE' : 'FORBIDDEN', r.status === 'open' ? 'This task is already pending.' : 'Only the person it is for, who gave it, or their lead can reopen this task.');
      await t.query(`UPDATE clinic_tasks SET status = 'open', done_at = NULL, done_by = NULL, done_note = '', started_at = NULL, started_by = NULL, overdue_notified_at = NULL, updated_at = now() WHERE id = $1`, [r.id]);
      await logTask(t, ctx, 'task.reopened', r.id, { title: r.title, to: r.assignee_name, from: STATUS_LABEL[r.status] });
    }
    return { task: taskJson(await loadTask(t, clinic, r.id), clinic, user, covered) };
  });
}

async function cancelRows(t, ctx, r, later) {
  const { clinic, user } = ctx;
  const { rows } = await t.query(
    `UPDATE clinic_tasks SET status = 'cancelled', updated_at = now()
      WHERE clinic_id = $1 AND status IN ('open', 'in_progress') AND (id = $2 OR ($3 AND batch_id = $4 AND due_at > $5)) RETURNING id`,
    [clinic.id, r.id, later, r.batch_id, r.due_at],
  );
  for (const x of rows) await logTask(t, ctx, 'task.cancelled', x.id, { title: r.title, to: r.assignee_name, ...(x.id === r.id && rows.length > 1 ? { count: rows.length } : {}) });
  await notify(t, clinic.id, [r.assigned_to], {
    kind: 'task.cancelled', title: rows.length > 1 ? `${rows.length} tasks cancelled: ${r.title}` : `Task cancelled: ${r.title}`, body: `By ${user.name}`, path: `tasks?task=${r.id}`, taskId: r.id,
  }, user.id);
  return rows.length;
}

/** Cancels an open task; `later` also cancels the open tasks given with it that are due after it. */
export async function cancelTask(ctx, id, body) {
  const { clinic, user } = ctx;
  const { later } = parse(z.object({ later: z.boolean().default(false) }), body ?? {});
  return tx(async (t) => {
    const { r, can } = await visibleTask(t, clinic, user, id, true);
    if (!ACTIVE.includes(r.status)) throw new HttpError(409, 'NOT_OPEN', 'This task is no longer open.');
    if (!can.cancel) throw new HttpError(403, 'FORBIDDEN', isMedication(r) ? 'Only roles that write clinical notes cancel medication tasks.' : 'Only the person who gave this task, or their lead, can cancel it.');
    return { cancelled: await cancelRows(t, ctx, r, later) };
  });
}

/**
 * Several tasks at once: reassign them to one person, cancel them, start them, or mark them done. Each is checked on
 * its own; the ones the viewer can't change (or that are no longer open) are skipped and listed.
 */
export async function bulkTasks(ctx, body) {
  const { clinic, user } = ctx;
  const v = parse(z.object({
    ids: z.array(z.string().uuid()).min(1, 'Choose tasks').max(100, 'Choose at most 100 tasks'),
    action: z.enum(['reassign', 'cancel', 'start', 'done'], { error: 'Choose what to do' }),
    assignedTo: z.string().uuid('Choose who does them').nullable().default(null),
    note: z.string().trim().max(1000).default(''),
  }), body);
  if (v.action === 'reassign' && !v.assignedTo) throw validationError({ assignedTo: 'Choose who does them' });
  return tx(async (t) => {
    let names = {};
    if (v.action === 'reassign') {
      const fields = {};
      ({ names } = await checkTask(t, clinic, user, { categoryId: null, patientId: null }, [v.assignedTo], fields));
      if (fields.assignees) throw validationError({ assignedTo: fields.assignees });
    }
    const covered = await coveredIds(clinic, user, t);
    let changed = 0;
    const skipped = [];
    for (const id of [...new Set(v.ids)]) {
      let r;
      try { r = (await visibleTask(t, clinic, user, id, true)).r; } catch { skipped.push({ id, title: 'A task', reason: 'Not found' }); continue; }
      const can = abilities(r, user, covered);
      const skip = (reason) => skipped.push({ id, title: r.title, reason });
      if (v.action === 'reassign') {
        if (!can.edit) { skip('You can’t change this one'); continue; }
        if (r.assigned_to === v.assignedTo) { skip(`Already with ${names[v.assignedTo]}`); continue; }
        if (r.is_medication && !(await isClinical(t, clinic.id, v.assignedTo))) { skip('Medication: needs a clinical role'); continue; }
        if (r.due_at) {
          const { blocks } = await checkAvailability(t, clinic, [{ userId: v.assignedTo, at: r.due_at, allDay: r.due_all_day }], names, { skip: [r.id] });
          if (blocks.length) { skip(blocks[0]); continue; }
        }
        await t.query(`UPDATE clinic_tasks SET assigned_to = $2, status = 'open', started_at = NULL, started_by = NULL, reminded_at = NULL, updated_at = now() WHERE id = $1`, [r.id, v.assignedTo]);
        await logTask(t, ctx, 'task.reassigned', r.id, { title: r.title, from: r.assignee_name, to: names[v.assignedTo] });
        await notify(t, clinic.id, [r.assigned_to], { kind: 'task.reassigned', title: `Task moved to ${names[v.assignedTo]}: ${r.title}`, body: `By ${user.name}`, path: `tasks?task=${r.id}`, taskId: r.id }, user.id);
      } else if (v.action === 'cancel') {
        if (!can.cancel) { skip('You can’t cancel this one'); continue; }
        await cancelRows(t, ctx, r, false);
      } else if (v.action === 'start') {
        if (!can.start) { skip(r.status === 'open' ? 'You can’t update this one' : 'Not pending'); continue; }
        await t.query(`UPDATE clinic_tasks SET status = 'in_progress', started_at = now(), started_by = $2, updated_at = now() WHERE id = $1`, [r.id, user.id]);
        await logTask(t, ctx, 'task.started', r.id, { title: r.title, to: r.assignee_name });
      } else {
        if (!can.complete) { skip(ACTIVE.includes(r.status) ? 'You can’t update this one' : 'Already closed'); continue; }
        await t.query(`UPDATE clinic_tasks SET status = 'done', done_at = now(), done_by = $2, done_note = $3, updated_at = now() WHERE id = $1`, [r.id, user.id, v.note]);
        await logTask(t, ctx, 'task.done', r.id, { title: r.title, to: r.assignee_name, ...(v.note ? { note: v.note } : {}) });
        await notify(t, clinic.id, [r.created_by, r.assigned_to], { kind: 'task.done', title: `Done: ${r.title}`, body: r.assignee_name, path: `tasks?task=${r.id}`, taskId: r.id }, user.id);
      }
      changed += 1;
    }
    if (v.action === 'reassign' && changed) {
      await notify(t, clinic.id, [v.assignedTo], { kind: 'task.assigned', title: `${changed === 1 ? 'A task was' : `${changed} tasks were`} reassigned to you`, body: `By ${user.name}`, path: 'tasks' }, user.id);
    }
    return { changed, skipped };
  });
}

// ---------------------------------------------------------------- attachments
const fileName = (name, ext) => `${String(name ?? '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'file'}.${ext}`;

/** Checks, scans, encrypts and saves an uploaded file; `row` gets task_id or schedule_id. */
export async function saveTaskFile(ctx, file, { taskId = null, scheduleId = null, purpose = 'brief' }) {
  const { clinic, user } = ctx;
  if (!file?.buffer?.length) throw validationError({ file: 'Choose a file' });
  const type = sniffDocument(file.buffer);
  if (!type) throw validationError({ file: 'Upload a PDF, JPG, PNG or WebP file' });
  const scan = await scanDocument(file.buffer);
  const stored = storeDocument(file.buffer);
  try {
    return await tx(async (t) => {
      const name = fileName(file.originalname, type.ext);
      const f = (await t.query(
        `INSERT INTO clinic_task_files (clinic_id, task_id, schedule_id, purpose, file_name, mime, size_bytes, sha256, storage_key, iv, auth_tag, scan, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id, file_name, mime, size_bytes, purpose, created_at`,
        [clinic.id, taskId, scheduleId, purpose, name, type.mime, file.buffer.length, stored.sha256, stored.storageKey, stored.iv, stored.authTag, scan, user.id],
      )).rows[0];
      if (taskId) await logTask(t, ctx, 'task.file_added', taskId, { file: name, purpose });
      else await audit({ actorType: 'clinic_user', actorId: user.id, action: 'task_schedule.file_added', clinicId: clinic.id, targetType: 'task_schedule', targetId: scheduleId, meta: { file: name }, ip: ctx.ip }, t);
      return { file: { id: f.id, name: f.file_name, mime: f.mime, size: f.size_bytes, purpose: f.purpose, at: f.created_at } };
    });
  } catch (err) {
    discardDocument(stored.storageKey);
    throw err;
  }
}

/** Adds a file to a task: given with it ("brief": who may change the task) or as proof it was done ("result": anyone on it). */
export async function uploadTaskFile(ctx, taskId, file, body = {}) {
  const { r, can } = await visibleTask({ query }, ctx.clinic, ctx.user, taskId);
  const purpose = body.purpose === 'result' ? 'result' : 'brief';
  if (purpose === 'brief' ? !can.edit && r.created_by !== ctx.user.id : !can.attach) {
    throw new HttpError(403, 'FORBIDDEN', 'Only the people on this task can add files to it.');
  }
  return saveTaskFile(ctx, file, { taskId: r.id, purpose });
}

/** A task's file, decrypted, for someone who may see the task. */
export async function openTaskFile(ctx, taskId, fileId) {
  const { r } = await visibleTask({ query }, ctx.clinic, ctx.user, taskId);
  const f = (await query(
    `SELECT * FROM clinic_task_files WHERE id = $1 AND clinic_id = $2 AND removed_at IS NULL AND (task_id = $3 OR ($4::uuid IS NOT NULL AND schedule_id = $4))`,
    [fileId, ctx.clinic.id, r.id, r.schedule_id],
  )).rows[0];
  if (!f) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that file.');
  return { d: f, buf: readDocument(f) };
}

export async function removeTaskFile(ctx, taskId, fileId) {
  return tx(async (t) => {
    const { r, can } = await visibleTask(t, ctx.clinic, ctx.user, taskId);
    const f = (await t.query('SELECT * FROM clinic_task_files WHERE id = $1 AND clinic_id = $2 AND task_id = $3 AND removed_at IS NULL FOR UPDATE', [fileId, ctx.clinic.id, r.id])).rows[0];
    if (!f) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that file.');
    if (f.uploaded_by !== ctx.user.id && !can.edit) throw new HttpError(403, 'FORBIDDEN', 'Only who added the file, or who may change the task, removes it.');
    await t.query('UPDATE clinic_task_files SET removed_at = now() WHERE id = $1', [f.id]);
    await logTask(t, ctx, 'task.file_removed', r.id, { file: f.file_name });
    return { removed: true };
  });
}

// ---------------------------------------------------------------- calendar
/**
 * The task calendar: tasks due from `from` to `to` (at most 42 days) the viewer sees, with the same filters as the
 * list (team, person, patient, status; all statuses but cancelled unless asked).
 */
export async function taskCalendar(clinic, user, q = {}) {
  const today = clinicToday(clinic);
  const from = DATE.test(q.from ?? '') ? q.from : today;
  let to = DATE.test(q.to ?? '') ? q.to : addDays(from, 6);
  if (to < from) to = from;
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 42) to = addDays(from, 42);
  const covered = await coveredIds(clinic, user);
  const params = [clinic.id];
  const vis = visibility(user, covered, 'both', params);
  const { where } = await filterSql(clinic, { ...q, date: null, from: null, to: null }, params, { defaultStatus: 'any' });
  if (!STATUS_FILTERS.includes(q.status)) where.push(`t.status <> 'cancelled'`);
  params.push(zonedInstant(from, '00:00', tzOf(clinic)), zonedInstant(addDays(to, 1), '00:00', tzOf(clinic)));
  where.push(`t.due_at >= $${params.length - 1} AND t.due_at < $${params.length}`);
  const { rows } = await query(`${SELECT} WHERE t.clinic_id = $1 AND ${vis} AND ${where.join(' AND ')} ORDER BY t.due_at, t.due_all_day DESC LIMIT 1000`, params);
  return { from, to, today, tasks: rows.map((r) => taskJson(r, clinic, user, covered)), ...(await taskOptions(clinic, user)) };
}
