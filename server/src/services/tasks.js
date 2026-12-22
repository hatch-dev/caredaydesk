// Teams and tasks. A lead gives tasks to their team ("Give Paracetamol 500 mg to Ravi Kumar at 14:00"): who does it,
// what to do, the patient if any, and when. The person it is given to marks it done (with a note if needed) and the
// lead sees what is done, open or overdue.
//
// Who gives tasks to whom is the role's "Give tasks" permission (tasks.assign):
//   own  to their team: the people they added to it, and for a practitioner the nurses who assist them (a nurse with
//        nobody ticked assists every practitioner, so she is on every practitioner's team);
//   all  to anyone on the staff;
//   none nobody. Everyone, whatever their role, sees and completes the tasks given to them.
// A person can always give a task to themselves when they may give tasks at all.
import crypto from 'node:crypto';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { granted } from '../lib/clinicRoles.js';
import { loadPatient } from './patients.js';
import { clinicToday } from './staff.js';

const MAX_TASKS_AT_ONCE = 60;
const scopeOf = (user) => user.permissions?.['tasks.assign'] ?? 'none';
export const mayGiveTasks = (user) => granted(scopeOf(user));
const givesToAnyone = (user) => scopeOf(user) === 'all';

// ---------------------------------------------------------------- the team
/** The lead's team: people they added, and for a practitioner the nurses who assist them. Deactivated people are left out. */
export async function teamOf(clinicId, leadId, db = { query }) {
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.role, u.status,
            tm.member_id IS NOT NULL AS added,
            (lead.is_practitioner AND u.role = 'nurse' AND NOT u.is_practitioner AND ($2 = ANY(u.assists) OR cardinality(u.assists) = 0)) AS assists
       FROM clinic_users u
       JOIN clinic_users lead ON lead.id = $2 AND lead.clinic_id = $1
       LEFT JOIN clinic_team_members tm ON tm.lead_id = $2 AND tm.member_id = u.id
      WHERE u.clinic_id = $1 AND u.id <> $2 AND u.status <> 'disabled'
        AND (tm.member_id IS NOT NULL
             OR (lead.is_practitioner AND u.role = 'nurse' AND NOT u.is_practitioner AND ($2 = ANY(u.assists) OR cardinality(u.assists) = 0)))
      ORDER BY lower(u.name)`,
    [clinicId, leadId],
  );
  return rows;
}

const ROLE_NAMES = `(SELECT name FROM clinic_roles r WHERE r.clinic_id = u.clinic_id AND r.key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END)`;

/** The people this person may give a task to: their team (or the whole staff), and themselves. */
async function assignableIds(clinic, user, db = { query }) {
  if (!mayGiveTasks(user)) return [];
  if (givesToAnyone(user)) {
    return (await db.query(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND status <> 'disabled'`, [clinic.id])).rows.map((r) => r.id);
  }
  return [user.id, ...(await teamOf(clinic.id, user.id, db)).map((r) => r.id)];
}

/** The people on the "Give a task" menu, the person first ("Me"). */
async function assignees(clinic, user) {
  const ids = await assignableIds(clinic, user);
  if (!ids.length) return [];
  const { rows } = await query(
    `SELECT u.id, u.name, u.status, ${ROLE_NAMES} AS role_name FROM clinic_users u WHERE u.clinic_id = $1 AND u.id = ANY($2) ORDER BY u.id = $3 DESC, lower(u.name)`,
    [clinic.id, ids, user.id],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, role: r.role_name, me: r.id === user.id, invited: r.status === 'invited' }));
}

/** "My team": its people with their open and overdue tasks, and who else could be added. */
export async function teamPage(clinic, user) {
  const team = await teamOf(clinic.id, user.id);
  const ids = team.map((m) => m.id);
  const counts = ids.length
    ? (await query(
      `SELECT assigned_to AS id, count(*)::int AS open, count(*) FILTER (WHERE due_at < now())::int AS overdue
         FROM clinic_tasks WHERE clinic_id = $1 AND status = 'open' AND assigned_to = ANY($2) GROUP BY 1`,
      [clinic.id, ids],
    )).rows
    : [];
  const byId = Object.fromEntries(counts.map((c) => [c.id, c]));
  const roles = Object.fromEntries((await query(
    `SELECT u.id, ${ROLE_NAMES} AS role_name FROM clinic_users u WHERE u.clinic_id = $1 AND u.status <> 'disabled'`, [clinic.id],
  )).rows.map((r) => [r.id, r.role_name]));
  const others = (await query(
    `SELECT id, name FROM clinic_users WHERE clinic_id = $1 AND status <> 'disabled' AND id <> $2 AND id <> ALL($3) ORDER BY lower(name)`,
    [clinic.id, user.id, ids],
  )).rows;
  return {
    canEdit: mayGiveTasks(user),
    members: team.map((m) => ({
      id: m.id, name: m.name, role: roles[m.id] ?? m.role, invited: m.status === 'invited',
      // Assists the lead (a nurse): on the team through their profile, not through this list.
      viaAssists: m.assists && !m.added,
      open: byId[m.id]?.open ?? 0, overdue: byId[m.id]?.overdue ?? 0,
    })),
    candidates: others.map((o) => ({ id: o.id, name: o.name, role: roles[o.id] ?? '' })),
  };
}

/** Saves the people the lead added to their team (nurses who assist them stay, whatever the list says). */
export async function saveTeam(ctx, body) {
  const { clinic, user, ip } = ctx;
  if (!mayGiveTasks(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t give tasks, so it has no team.');
  const ids = [...new Set(parse(z.object({ members: z.array(z.string().uuid()).max(200).default([]) }), body).members)].filter((id) => id !== user.id);
  return tx(async (t) => {
    const valid = (await t.query(`SELECT id, name FROM clinic_users WHERE clinic_id = $1 AND status <> 'disabled' AND id = ANY($2)`, [clinic.id, ids])).rows;
    if (valid.length !== ids.length) throw validationError({ members: 'Choose people on this clinic’s staff. Reload the page if the list changed.' });
    const before = (await t.query(
      `SELECT tm.member_id AS id, u.name FROM clinic_team_members tm JOIN clinic_users u ON u.id = tm.member_id WHERE tm.lead_id = $1`, [user.id],
    )).rows;
    const had = new Set(before.map((r) => r.id));
    const want = new Set(ids);
    const added = valid.filter((r) => !had.has(r.id));
    const removed = before.filter((r) => !want.has(r.id));
    if (!added.length && !removed.length) return { changed: [] };
    if (removed.length) await t.query('DELETE FROM clinic_team_members WHERE lead_id = $1 AND member_id = ANY($2)', [user.id, removed.map((r) => r.id)]);
    for (const r of added) {
      await t.query('INSERT INTO clinic_team_members (clinic_id, lead_id, member_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [clinic.id, user.id, r.id]);
    }
    const changed = [...added.map((r) => `Added ${r.name}`), ...removed.map((r) => `Removed ${r.name}`)];
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'team.updated', clinicId: clinic.id, targetType: 'clinic_user', targetId: user.id, meta: { changed }, ip }, t);
    return { changed };
  });
}

// ---------------------------------------------------------------- the list
const SELECT = `
  SELECT t.*, p.name AS patient_name, p.patient_no, a.name AS assignee_name, c.name AS creator_name, d.name AS done_by_name,
         (SELECT count(*) FROM clinic_tasks o WHERE o.batch_id = t.batch_id AND o.status = 'open' AND o.due_at > t.due_at)::int AS later_open
    FROM clinic_tasks t
    JOIN clinic_users a ON a.id = t.assigned_to
    JOIN clinic_users c ON c.id = t.created_by
    LEFT JOIN clinic_users d ON d.id = t.done_by
    LEFT JOIN patients p ON p.id = t.patient_id`;

/** The local date and time of an instant in the clinic's time zone: ['2026-12-24', '14:00']. */
function localParts(clinic, instant) {
  const tz = clinic.timezone || 'UTC';
  const d = new Date(instant);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(d);
  return [date, time];
}

function taskJson(r, clinic, user) {
  const mine = r.assigned_to === user.id;
  const gave = r.created_by === user.id;
  const [dueDate, dueTime] = r.due_at ? localParts(clinic, r.due_at) : [null, null];
  return {
    id: r.id,
    batchId: r.batch_id,
    title: r.title,
    instructions: r.instructions,
    patient: r.patient_id ? { id: r.patient_id, name: r.patient_name, patientNo: r.patient_no } : null,
    assignedTo: { id: r.assigned_to, name: r.assignee_name, me: mine },
    createdBy: { id: r.created_by, name: r.creator_name, me: gave },
    dueDate,
    dueTime: r.due_all_day ? null : dueTime,
    overdue: r.status === 'open' && !!r.due_at && new Date(r.due_at) < new Date(),
    status: r.status,
    doneAt: r.done_at,
    doneBy: r.done_by ? { id: r.done_by, name: r.done_by_name } : null,
    note: r.done_note,
    // Open tasks given with this one and due after it: cancelling can take them too.
    laterOpen: r.later_open ?? 0,
    createdAt: r.created_at,
    can: {
      complete: r.status === 'open' && (mine || gave || givesToAnyone(user)),
      reopen: r.status === 'done' && (mine || gave || givesToAnyone(user)),
      edit: r.status === 'open' && (gave || givesToAnyone(user)),
    },
  };
}

const VIEWS = ['mine', 'given', 'all'];
/** On a patient's record: clinical roles and "To anyone" roles see all the patient's tasks; others only those given to or by them. */
const seesAllPatientTasks = (user) => givesToAnyone(user) || granted(user.permissions?.['clinical.view']);

/**
 * The Tasks page. `view`: mine (given to me), given (given by me) or all (everyone's; "To anyone" roles only).
 * `show`: open (open ones, soonest first, no due time last) or done (done and cancelled in the last 30 days).
 * `patient`: one patient's tasks, for their record (the viewer must be able to open the record).
 */
export async function listTasks(clinic, user, q = {}) {
  const patientId = q.patient ? String(q.patient) : null;
  if (patientId) await loadPatient(clinic, user, patientId);
  const view = patientId ? 'patient' : VIEWS.includes(q.view) ? q.view : 'mine';
  if (view === 'all' && !givesToAnyone(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role sees only the tasks given to or by them.');
  if (view === 'given' && !mayGiveTasks(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t give tasks.');
  const show = q.show === 'done' ? 'done' : 'open';
  const params = [clinic.id];
  let where = 't.clinic_id = $1';
  if (view === 'mine') { params.push(user.id); where += ` AND t.assigned_to = $${params.length}`; }
  if (view === 'given') { params.push(user.id); where += ` AND t.created_by = $${params.length}`; }
  if (view === 'patient') {
    params.push(patientId);
    where += ` AND t.patient_id = $${params.length}`;
    if (!seesAllPatientTasks(user)) { params.push(user.id); where += ` AND (t.assigned_to = $${params.length} OR t.created_by = $${params.length})`; }
  }
  // The patient's open tasks the viewer sees, for the tab's count: the same filter before "open" or "done" is added.
  const patientOpen = view === 'patient'
    ? (await query(`SELECT count(*)::int AS n FROM clinic_tasks t WHERE ${where} AND t.status = 'open'`, params)).rows[0].n
    : null;
  if (q.member) {
    // One person of the team ("My team" → their tasks): only people the viewer may give tasks to.
    if (!(await assignableIds(clinic, user)).includes(String(q.member))) throw new HttpError(404, 'NOT_FOUND', 'That person isn’t on your team.');
    params.push(q.member);
    where += ` AND t.assigned_to = $${params.length}`;
  }
  where += show === 'open'
    ? ` AND t.status = 'open'`
    : ` AND t.status IN ('done', 'cancelled') AND t.updated_at > now() - interval '30 days'`;
  const order = show === 'open' ? 't.due_at ASC NULLS LAST, t.created_at' : 't.updated_at DESC';
  const { rows } = await query(`${SELECT} WHERE ${where} ORDER BY ${order} LIMIT 300`, params);
  const counts = (await query(
    `SELECT count(*) FILTER (WHERE assigned_to = $2)::int AS mine,
            count(*) FILTER (WHERE assigned_to = $2 AND due_at < now())::int AS mine_overdue,
            count(*) FILTER (WHERE created_by = $2)::int AS given,
            count(*) FILTER (WHERE created_by = $2 AND due_at < now())::int AS given_overdue
       FROM clinic_tasks WHERE clinic_id = $1 AND status = 'open'`,
    [clinic.id, user.id],
  )).rows[0];
  return {
    view,
    show,
    ...(view === 'patient' ? { patientOpen } : {}),
    today: clinicToday(clinic),
    tasks: rows.map((r) => taskJson(r, clinic, user)),
    counts: { mine: counts.mine, mineOverdue: counts.mine_overdue, given: counts.given, givenOverdue: counts.given_overdue },
    canGive: mayGiveTasks(user),
    canSeeAll: givesToAnyone(user),
    canPickPatient: granted(user.permissions?.['patients.view']),
    assignees: await assignees(clinic, user),
  };
}

/** Open tasks given to the person: for the top bar's alerts. */
export async function dueSoonFor(clinic, user) {
  const r = (await query(
    `SELECT count(*) FILTER (WHERE due_at < now())::int AS overdue,
            count(*) FILTER (WHERE due_at >= now() AND (due_at AT TIME ZONE $3)::date = (now() AT TIME ZONE $3)::date)::int AS today
       FROM clinic_tasks WHERE clinic_id = $1 AND assigned_to = $2 AND status = 'open'`,
    [clinic.id, user.id, clinic.timezone || 'UTC'],
  )).rows[0];
  return r;
}

// ---------------------------------------------------------------- giving a task
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const taskFields = {
  assignedTo: z.string({ message: 'Choose who does it' }).uuid('Choose who does it'),
  title: z.string({ message: 'Say what needs doing' }).trim().min(2, 'Say what needs doing').max(120, 'Use at most 120 characters'),
  instructions: z.string().trim().max(2000, 'Use at most 2,000 characters').default(''),
  patientId: z.string().uuid('Choose a patient from the list').nullable().default(null),
  date: z.string().regex(DATE, 'Enter a date').nullable().default(null),
};

/** The instant of a local date and time in the clinic's time zone (all-day: the last second of the day). */
async function instantOf(db, clinic, date, time) {
  return (await db.query(`SELECT (($2::date + $3::time) AT TIME ZONE $1) AS at`, [clinic.timezone || 'UTC', date, time ?? '23:59:59'])).rows[0].at;
}

async function checkPeople(db, clinic, user, v, fields) {
  if (v.assignedTo && !(await assignableIds(clinic, user, db)).includes(v.assignedTo)) {
    fields.assignedTo = givesToAnyone(user) ? 'Choose someone on this clinic’s staff' : 'Choose someone on your team';
  }
  let patient = null;
  if (v.patientId) {
    try {
      patient = await loadPatient(clinic, user, v.patientId, db);
    } catch {
      fields.patientId = 'Choose a patient you can see';
    }
  }
  return patient;
}

/**
 * Gives one task, or one per time and day: "08:00, 14:00 and 20:00 for 5 days" makes 15 tasks, each done on its own.
 * Without a date the task has no due time; with a date and no times it is due that day.
 */
export async function createTasks(ctx, body) {
  const { clinic, user, ip } = ctx;
  if (!mayGiveTasks(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t give tasks.');
  const v = parse(z.object({
    ...taskFields,
    times: z.array(z.string().regex(TIME, 'Enter times as HH:MM')).max(12, 'Use at most 12 times a day').default([]),
    days: z.coerce.number().int('Enter whole days').min(1, 'Enter 1 to 14 days').max(14, 'Enter 1 to 14 days').default(1),
  }), body);
  const fields = {};
  const times = [...new Set(v.times)].sort();
  const today = clinicToday(clinic);
  if (!v.date && (times.length || v.days > 1)) fields.date = 'Enter the date it starts';
  if (v.date && v.date < today) fields.date = 'Choose today or a later date';
  const count = Math.max(1, times.length) * (v.date ? v.days : 1);
  if (count > MAX_TASKS_AT_ONCE) fields.days = `That makes ${count} tasks; give at most ${MAX_TASKS_AT_ONCE} at once`;
  return tx(async (t) => {
    const patient = await checkPeople(t, clinic, user, v, fields);
    if (Object.keys(fields).length) throw validationError(fields);
    const batch = crypto.randomUUID();
    const dues = [];
    if (!v.date) dues.push({ at: null, allDay: false });
    else {
      for (let d = 0; d < v.days; d += 1) {
        const date = (await t.query(`SELECT to_char($1::date + $2::int, 'YYYY-MM-DD') AS d`, [v.date, d])).rows[0].d;
        if (!times.length) dues.push({ at: await instantOf(t, clinic, date, null), allDay: true });
        for (const time of times) dues.push({ at: await instantOf(t, clinic, date, time), allDay: false });
      }
    }
    const ids = [];
    for (const due of dues) {
      const { rows } = await t.query(
        `INSERT INTO clinic_tasks (clinic_id, batch_id, title, instructions, patient_id, assigned_to, created_by, due_at, due_all_day)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [clinic.id, batch, v.title, v.instructions, v.patientId, v.assignedTo, user.id, due.at, due.allDay],
      );
      ids.push(rows[0].id);
    }
    const to = (await t.query('SELECT name FROM clinic_users WHERE id = $1', [v.assignedTo])).rows[0].name;
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'task.created', clinicId: clinic.id, targetType: 'clinic_task', targetId: ids[0],
      meta: { title: v.title, to, count: ids.length, ...(patient ? { patient: patient.name } : {}) }, ip,
    }, t);
    const created = (await t.query(`${SELECT} WHERE t.id = ANY($1) ORDER BY t.due_at NULLS LAST`, [ids])).rows.map((r) => taskJson(r, clinic, user));
    return { created: created.length, tasks: created, to };
  });
}

async function loadTask(db, clinic, id, lock = false) {
  const r = (await db.query(`${SELECT} WHERE t.clinic_id = $1 AND t.id = $2${lock ? ' FOR UPDATE OF t' : ''}`, [clinic.id, id])).rows[0];
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that task. It may have been cancelled.');
  return r;
}

const logTask = (db, { clinic, user, ip }, action, r, meta = {}) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action, clinicId: clinic.id, targetType: 'clinic_task', targetId: r.id, meta: { title: r.title, to: r.assignee_name, ...meta }, ip }, db);

/** Changes an open task: what, who, the patient and when (one date and time). Who gave it, or a "To anyone" role. */
export async function updateTask(ctx, id, body) {
  const { clinic, user } = ctx;
  const v = parse(z.object({ ...taskFields, time: z.string().regex(TIME, 'Enter the time as HH:MM').nullable().default(null) }), body);
  return tx(async (t) => {
    const r = await loadTask(t, clinic, id, true);
    const can = taskJson(r, clinic, user).can;
    if (!can.edit) {
      throw new HttpError(r.status === 'open' ? 403 : 409, r.status === 'open' ? 'FORBIDDEN' : 'NOT_OPEN',
        r.status === 'open' ? 'Only the person who gave this task can change it.' : 'This task is no longer open, so it can’t be changed.');
    }
    const fields = {};
    if (v.time && !v.date) fields.date = 'Enter the date';
    const patient = await checkPeople(t, clinic, user, { ...v, assignedTo: v.assignedTo === r.assigned_to ? null : v.assignedTo, patientId: v.patientId === r.patient_id ? null : v.patientId }, fields);
    if (Object.keys(fields).length) throw validationError(fields);
    const due = v.date ? await instantOf(t, clinic, v.date, v.time) : null;
    const allDay = !!v.date && !v.time;
    const before = taskJson(r, clinic, user);
    const changed = [];
    if (v.title !== r.title) changed.push('What to do');
    if (v.instructions !== r.instructions) changed.push('Instructions');
    if (v.assignedTo !== r.assigned_to) changed.push('Who does it');
    if (v.patientId !== r.patient_id) changed.push('Patient');
    if (before.dueDate !== v.date || before.dueTime !== (allDay ? null : v.time)) changed.push('Due');
    if (!changed.length) return { changed };
    await t.query(
      `UPDATE clinic_tasks SET title = $2, instructions = $3, assigned_to = $4, patient_id = $5, due_at = $6, due_all_day = $7, updated_at = now() WHERE id = $1`,
      [r.id, v.title, v.instructions, v.assignedTo, v.patientId, due, allDay],
    );
    await logTask(t, ctx, 'task.updated', r, { changed, ...(patient ? { patient: patient.name } : {}) });
    return { changed, task: taskJson(await loadTask(t, clinic, r.id), clinic, user) };
  });
}

/** Marks a task done, with a note ("Given at 14:05, patient asleep at 14:00"). The person it is for, who gave it, or a "To anyone" role. */
export async function completeTask(ctx, id, body) {
  const { clinic, user } = ctx;
  const { note } = parse(z.object({ note: z.string().trim().max(500, 'Use at most 500 characters').default('') }), body);
  return tx(async (t) => {
    const r = await loadTask(t, clinic, id, true);
    if (r.status !== 'open') throw new HttpError(409, 'NOT_OPEN', r.status === 'done' ? 'This task is already done.' : 'This task was cancelled.');
    if (!taskJson(r, clinic, user).can.complete) throw new HttpError(403, 'FORBIDDEN', 'Only the person it is for, or who gave it, can mark this task done.');
    await t.query(`UPDATE clinic_tasks SET status = 'done', done_at = now(), done_by = $2, done_note = $3, updated_at = now() WHERE id = $1`, [r.id, user.id, note]);
    await logTask(t, ctx, 'task.done', r, note ? { note } : {});
    return { task: taskJson(await loadTask(t, clinic, r.id), clinic, user) };
  });
}

/** Puts a done task back on the open list (marked done by mistake). */
export async function reopenTask(ctx, id) {
  const { clinic, user } = ctx;
  return tx(async (t) => {
    const r = await loadTask(t, clinic, id, true);
    if (!taskJson(r, clinic, user).can.reopen) {
      throw new HttpError(r.status === 'done' ? 403 : 409, r.status === 'done' ? 'FORBIDDEN' : 'NOT_DONE', r.status === 'done' ? 'Only the person it is for, or who gave it, can reopen this task.' : 'Only a done task can be reopened.');
    }
    await t.query(`UPDATE clinic_tasks SET status = 'open', done_at = NULL, done_by = NULL, done_note = '', updated_at = now() WHERE id = $1`, [r.id]);
    await logTask(t, ctx, 'task.reopened', r);
    return { task: taskJson(await loadTask(t, clinic, r.id), clinic, user) };
  });
}

/** Cancels an open task; `later` also cancels the open tasks given with it that are due after it (the rest of a course). */
export async function cancelTask(ctx, id, body) {
  const { clinic, user } = ctx;
  const { later } = parse(z.object({ later: z.boolean().default(false) }), body);
  return tx(async (t) => {
    const r = await loadTask(t, clinic, id, true);
    if (r.status !== 'open') throw new HttpError(409, 'NOT_OPEN', 'This task is no longer open.');
    if (!taskJson(r, clinic, user).can.edit) throw new HttpError(403, 'FORBIDDEN', 'Only the person who gave this task can cancel it.');
    const { rows } = await t.query(
      `UPDATE clinic_tasks SET status = 'cancelled', updated_at = now()
        WHERE clinic_id = $1 AND status = 'open' AND (id = $2 OR ($3 AND batch_id = $4 AND due_at > $5)) RETURNING id`,
      [clinic.id, r.id, later, r.batch_id, r.due_at],
    );
    await logTask(t, ctx, 'task.cancelled', r, { count: rows.length });
    return { cancelled: rows.length };
  });
}
