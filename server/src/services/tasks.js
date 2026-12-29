// Staff tasks. Each one is given to one person, who is responsible for it:
//   given (open) → started (in_progress) → done, or to_check when who gave it asked to look at the work first
//   to_check → done (accepted) or back to in_progress with the reason
//   not_done: the person couldn't do it, with the reason; who gave it gives it again (to anyone) or cancels it
// Who may give: "Give tasks to staff" (tasks.give): anyone, or for a practitioner the nurses and assistants who work
// with them. A task is seen by the person it is for, who gave it, and those who may give tasks to anyone. Only the
// person it is for does it; nobody checks their own work. A patient can be linked only when that person may open the
// patient's record. The history is the audit log (target_type 'clinic_task').
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { PERSON_SETTINGS, ROLE_LABELS, personSettings } from '../lib/clinicRoles.js';
import { HttpError, conflict, validationError } from '../lib/http.js';
import { can, deny, isDay, isUuid, likeOf, missing, perm, textOf } from '../lib/records.js';
import { localParts, zonedInstant } from '../lib/zonedTime.js';
import { notify } from './notifications.js';
import { ownIds } from './ownScope.js';
import { loadPatient } from './patients.js';
import { clinicToday } from './staff.js';

const STATUS = { open: 'Not started', in_progress: 'Started', to_check: 'To check', done: 'Done', not_done: 'Couldn’t do', cancelled: 'Cancelled' };
const TODO = `('open', 'in_progress')`; // with the person it is for
const LIVE = `('open', 'in_progress', 'to_check', 'not_done')`; // not closed yet
const isLive = (t) => ['open', 'in_progress', 'to_check', 'not_done'].includes(t.status);
const isTodo = (t) => ['open', 'in_progress'].includes(t.status);
const LIMIT = 200;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const nameOf = (user) => user.display_name || user.name;
const givesAny = (user) => perm(user, 'tasks.give') === 'all';
const SELECT = `SELECT t.*, coalesce(a.display_name, a.name) AS to_name, coalesce(g.display_name, g.name) AS by_name, coalesce(k.display_name, k.name) AS checked_name,
    p.name AS patient_name, p.patient_no
  FROM clinic_tasks t JOIN clinic_users a ON a.id = t.assigned_to JOIN clinic_users g ON g.id = t.created_by
  LEFT JOIN clinic_users k ON k.id = t.checked_by LEFT JOIN patients p ON p.id = t.patient_id`;
const OVERDUE = `(t.status IN ${TODO} AND t.due_at < now())`;

// ---------------------------------------------------------------- who
/** The active people this person may give tasks to, with what each may open: [{ id, name, role, permissions }]. */
async function peopleFor(clinic, user, db = { query }) {
  if (!can(user, 'tasks.give')) return [];
  const rows = (await db.query(
    `SELECT u.id, u.role, u.is_practitioner, coalesce(u.display_name, u.name) AS name, ${PERSON_SETTINGS},
            (SELECT r.name FROM clinic_roles r WHERE r.clinic_id = u.clinic_id AND r.key = u.role) AS role_name
       FROM clinic_users u WHERE u.clinic_id = $1 AND u.status = 'active' AND u.id <> $2 ORDER BY lower(coalesce(u.display_name, u.name))`,
    [clinic.id, user.id],
  )).rows;
  const out = [];
  for (const u of rows) {
    // "Those who assist them": staff who aren't practitioners themselves and work with this one.
    if (!givesAny(user) && (u.is_practitioner || !(await ownIds(u, db)).includes(user.id))) continue;
    out.push({ id: u.id, name: u.name, role: u.role_name ?? ROLE_LABELS[u.role] ?? '', permissions: personSettings(u) });
  }
  return out;
}

/** May this person open the patient's record? */
async function opensPatient(clinic, person, patientId, db) {
  try {
    await loadPatient(clinic, person, patientId, db);
    return true;
  } catch (err) {
    if (err instanceof HttpError) return false;
    throw err;
  }
}

const manages = (t, user) => t.assigned_to !== user.id && (t.created_by === user.id || givesAny(user));
function abilities(t, user) {
  const mine = t.assigned_to === user.id;
  const manage = manages(t, user);
  return {
    start: mine && t.status === 'open', finish: mine && isTodo(t), cant: mine && isTodo(t),
    check: manage && t.status === 'to_check', edit: manage && (isTodo(t) || t.status === 'not_done'), cancel: manage && isLive(t),
  };
}

function json(t, clinic, user, patients) {
  const due = localParts(t.due_at, clinic.timezone || 'UTC');
  return {
    id: t.id, title: t.title, instructions: t.instructions, status: t.status, statusLabel: STATUS[t.status], high: t.priority === 'high',
    dueDate: due.date, dueTime: t.due_all_day ? null : due.time, overdue: isTodo(t) && new Date(t.due_at) < new Date(),
    to: { id: t.assigned_to, name: t.to_name, me: t.assigned_to === user.id }, by: { id: t.created_by, name: t.by_name, me: t.created_by === user.id },
    // A linked patient shows only to those who may open the record.
    patient: t.patient_id && patients.has(t.patient_id) ? { id: t.patient_id, name: t.patient_name, patientNo: t.patient_no } : null,
    needsCheck: t.needs_check, givenAt: t.created_at, seenAt: t.seen_at, startedAt: t.started_at, doneAt: t.done_at, note: t.done_note, sentBack: t.sent_back_note,
    checkedAt: t.checked_at, checkedBy: t.checked_name, can: abilities(t, user),
  };
}
async function jsonAll(rows, clinic, user) {
  const ids = [...new Set(rows.map((r) => r.patient_id).filter(Boolean))];
  const open = await Promise.all(ids.map((id) => opensPatient(clinic, user, id)));
  const patients = new Set(ids.filter((_, i) => open[i]));
  return rows.map((r) => json(r, clinic, user, patients));
}

// ---------------------------------------------------------------- reading
const TABS = { mine: 't.assigned_to = $2', given: 't.created_by = $2', all: '$2::uuid IS NOT NULL' };
const tabsOf = (user) => ['mine', ...(can(user, 'tasks.give') ? ['given'] : []), ...(givesAny(user) ? ['all'] : [])];
// On "my tasks", one I couldn't do is out of my hands; for the others it still needs a decision.
const SHOWS = { open: (tab) => `t.status IN ${tab === 'mine' ? `('open', 'in_progress', 'to_check')` : LIVE}`, overdue: () => OVERDUE, closed: (tab) => `t.status IN ('done', 'cancelled'${tab === 'mine' ? `, 'not_done'` : ''})` };

/** GET /tasks?tab=mine|given|all&show=open|overdue|closed&person=&q=. Open: what needs me first, then by due time. */
export async function listTasks(clinic, user, q = {}) {
  const tabs = tabsOf(user);
  const tab = tabs.includes(q.tab) ? q.tab : 'mine';
  const show = Object.hasOwn(SHOWS, q.show) ? q.show : 'open';
  const base = ['t.clinic_id = $1', 'NOT t.archived', TABS[tab]];
  const params = [clinic.id, user.id];
  if (tab !== 'mine' && isUuid(q.person)) { params.push(q.person); base.push(`t.assigned_to = $${params.length}`); }
  const s = String(q.q ?? '').trim().slice(0, 80);
  if (s) { params.push(likeOf(s)); base.push(`t.title ILIKE $${params.length}`); }
  const order = show === 'closed' ? 't.updated_at DESC' : `${tab === 'mine' ? '' : `(t.status IN ('to_check', 'not_done')) DESC, `}t.due_at, (t.priority = 'high') DESC, t.created_at`;
  const [list, counts, given, people] = await Promise.all([
    query(`${SELECT} WHERE ${base.join(' AND ')} AND ${SHOWS[show](tab)} ORDER BY ${order} LIMIT ${LIMIT + 1}`, params),
    query(`SELECT count(*) FILTER (WHERE ${SHOWS.open(tab)})::int AS open, count(*) FILTER (WHERE ${OVERDUE})::int AS overdue FROM clinic_tasks t WHERE ${base.join(' AND ')}`, params),
    query(`SELECT count(*) FILTER (WHERE t.assigned_to = $2 AND t.status IN ${TODO})::int AS mine, count(*) FILTER (WHERE t.created_by = $2 AND t.status IN ${LIVE})::int AS given,
                  count(*) FILTER (WHERE t.status IN ${LIVE})::int AS all FROM clinic_tasks t WHERE t.clinic_id = $1 AND NOT t.archived`, [clinic.id, user.id]),
    // The person filter: everyone who has a task on this tab, also those who have left.
    tab === 'mine' ? { rows: [] } : query(`SELECT DISTINCT a.id, coalesce(a.display_name, a.name) AS name FROM clinic_tasks t JOIN clinic_users a ON a.id = t.assigned_to WHERE t.clinic_id = $1 AND NOT t.archived AND ${TABS[tab]} ORDER BY 2`, [clinic.id, user.id]),
  ]);
  return {
    tab, tabs: tabs.map((k) => ({ key: k, count: given.rows[0][k] })), show, counts: counts.rows[0], people: people.rows, canGive: can(user, 'tasks.give'),
    more: list.rows.length > LIMIT, tasks: await jsonAll(list.rows.slice(0, LIMIT), clinic, user),
  };
}

/** GET /tasks/counts: for the Dashboard. */
export async function taskCounts(clinic, user) {
  const today = clinicToday(clinic);
  return (await query(
    `SELECT count(*) FILTER (WHERE t.assigned_to = $2 AND t.status IN ${TODO})::int AS open,
            count(*) FILTER (WHERE t.assigned_to = $2 AND ${OVERDUE})::int AS overdue,
            count(*) FILTER (WHERE t.assigned_to = $2 AND t.status IN ${TODO} AND t.due_at >= now() AND (t.due_at AT TIME ZONE $3)::date = $4::date)::int AS today,
            count(*) FILTER (WHERE t.created_by = $2 AND t.status IN ('to_check', 'not_done'))::int AS "needMe"
       FROM clinic_tasks t WHERE t.clinic_id = $1 AND NOT t.archived AND (t.assigned_to = $2 OR t.created_by = $2)`,
    [clinic.id, user.id, clinic.timezone || 'UTC', today],
  )).rows[0];
}

/** GET /tasks/form: who a task can be given to. */
export async function taskForm(clinic, user) {
  if (!can(user, 'tasks.give')) throw deny('giving tasks');
  return { today: clinicToday(clinic), people: (await peopleFor(clinic, user)).map(({ id, name, role, permissions }) => ({ id, name, role, patients: permissions['patients.view'] !== 'none' })), canLinkPatient: can(user, 'patients.view') };
}

async function load(db, clinic, user, id, lock = false) {
  if (lock && isUuid(id)) await db.query('SELECT 1 FROM clinic_tasks WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id]);
  const t = isUuid(id) && (await db.query(`${SELECT} WHERE t.id = $1 AND t.clinic_id = $2 AND NOT t.archived`, [id, clinic.id])).rows[0];
  if (!t || (t.assigned_to !== user.id && t.created_by !== user.id && !givesAny(user))) throw missing('task');
  return t;
}
const log = (db, { clinic, user, ip }, action, t, meta = {}) => audit({ actorType: 'clinic_user', actorId: user.id, action: `task.${action}`, clinicId: clinic.id, targetType: 'clinic_task', targetId: t.id, meta: { title: t.title, ...meta }, ip }, db);

const STEP = { created: 'Given', updated: 'Changed', reassigned: 'Given', seen: 'Seen', started: 'Started', done: 'Done', to_check: 'Done, to be checked', accepted: 'Checked and accepted', sent_back: 'Sent back', not_done: 'Couldn’t do', cancelled: 'Cancelled' };
function stepText(m, action) {
  if (action === 'created') return `to ${m.to}`;
  if (action === 'reassigned') return m.from === m.to ? `to ${m.to} again` : `to ${m.to} instead of ${m.from}`;
  return [m.changed?.join(', '), m.note].filter(Boolean).join(' · ');
}

/** GET /tasks/:id, with its history. The first time the person it is for opens it, it counts as seen. */
export async function getTask(ctx, id) {
  const { clinic, user } = ctx;
  let t = await load({ query }, clinic, user, id);
  if (t.assigned_to === user.id && !t.seen_at && isTodo(t)) {
    await tx(async (db) => {
      const { rowCount } = await db.query('UPDATE clinic_tasks SET seen_at = now() WHERE id = $1 AND assigned_to = $2 AND seen_at IS NULL', [t.id, user.id]);
      if (rowCount) await log(db, ctx, 'seen', t);
    });
    t = await load({ query }, clinic, user, id);
  }
  const { rows } = await query(
    `SELECT l.id, l.action, l.meta, l.created_at, coalesce(u.display_name, u.name) AS who FROM audit_log l LEFT JOIN clinic_users u ON u.id::text = l.actor_id::text
      WHERE l.clinic_id = $1 AND l.target_type = 'clinic_task' AND l.target_id = $2 ORDER BY l.created_at, l.id`, [clinic.id, t.id],
  );
  const [task] = await jsonAll([t], clinic, user);
  return { task, history: rows.map((r) => { const a = r.action.slice(5); return { id: String(r.id), at: r.created_at, who: r.who ?? 'Former staff', label: STEP[a] ?? a, text: stepText(r.meta ?? {}, a) }; }) };
}

// ---------------------------------------------------------------- giving and changing
/** Checks what was filled in. `was`: the task being changed. Resolves with the columns and the person it is for. */
async function readTask(db, { clinic, user }, body, was = null) {
  const errors = {};
  const title = textOf(body?.title, 160, 'title', errors, 'Write what needs doing');
  const instructions = textOf(body?.instructions, 2000, 'instructions', errors);
  const today = clinicToday(clinic);
  const time = String(body?.dueTime ?? '').trim();
  let dueAt = null;
  if (!isDay(body?.dueDate)) errors.dueDate = 'Choose the day it is due';
  else if (time && !TIME.test(time)) errors.dueTime = 'Enter a time like 14:30';
  else {
    const tz = clinic.timezone || 'UTC';
    // Without a time, it is due by the end of the day.
    dueAt = time ? zonedInstant(body.dueDate, time, tz) : new Date(zonedInstant(body.dueDate, '23:59', tz).getTime() + 59_000);
    const same = was && new Date(was.due_at).getTime() === dueAt.getTime();
    if (!same && body.dueDate < today) errors.dueDate = 'Choose today or a later day';
    else if (!same && dueAt < new Date()) errors.dueTime = 'That time has passed';
  }
  const people = await peopleFor(clinic, user, db);
  let to = people.find((p) => p.id === body?.assignedTo);
  // Someone with the right to give it may since have lost it: the rest of the task can still be changed.
  if (!to && was && was.assigned_to === body?.assignedTo && was.status !== 'not_done') to = { id: was.assigned_to, name: was.to_name, unchanged: true };
  if (!to) errors.assignedTo = body?.assignedTo ? 'Choose someone from the list' : 'Choose who does it';
  // Not sent: it stays (whoever changes the task may not be able to open that patient).
  const patientId = body?.patientId === undefined ? was?.patient_id ?? null : body.patientId || null;
  if (patientId && patientId !== was?.patient_id && !(await opensPatient(clinic, user, patientId, db))) errors.patientId = 'Choose a patient you can open';
  else if (patientId && to && !to.unchanged && !(await opensPatient(clinic, to, patientId, db))) errors.patientId = `${to.name} can’t open this patient’s record. Take the patient off, or choose someone else.`;
  if (Object.keys(errors).length) throw validationError(errors);
  return { to, v: { title, instructions, due_at: dueAt, due_all_day: !time, priority: body?.high === true ? 'high' : 'medium', patient_id: patientId, needs_check: body?.needsCheck === true } };
}
function dueText(clinic, v) {
  const p = localParts(v.due_at, clinic.timezone || 'UTC');
  const day = p.date === clinicToday(clinic) ? 'today' : new Date(`${p.date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return v.due_all_day ? `Due ${day}` : `Due ${day}, ${p.time}`;
}
const pathOf = (id, tab) => `tasks?${tab ? `tab=${tab}&` : ''}task=${id}`;
const tell = (db, { clinic, user }, userId, kind, title, body, path, priority = null) => notify(db, clinic.id, [userId], { kind, title, body, path, priority }, user.id);

/** POST /tasks { title, instructions, assignedTo, dueDate, dueTime, high, patientId, needsCheck }. */
export async function createTask(ctx, body) {
  const { clinic, user } = ctx;
  if (!can(user, 'tasks.give')) throw deny('giving tasks');
  return tx(async (db) => {
    const { to, v } = await readTask(db, ctx, body);
    const t = (await db.query(
      `INSERT INTO clinic_tasks (clinic_id, title, instructions, patient_id, assigned_to, created_by, due_at, due_all_day, priority, needs_check) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [clinic.id, v.title, v.instructions, v.patient_id, to.id, user.id, v.due_at, v.due_all_day, v.priority, v.needs_check],
    )).rows[0];
    await log(db, ctx, 'created', t, { to: to.name });
    await tell(db, ctx, to.id, 'task.given', `New task: ${v.title}`, `${dueText(clinic, v)} · from ${nameOf(user)}`, pathOf(t.id), v.priority === 'high' ? 'high' : null);
    return { id: t.id, to: to.name };
  });
}

/** PUT /tasks/:id: changes it, or gives it to someone else (or again, when it couldn't be done). It then starts afresh. */
export async function updateTask(ctx, id, body) {
  const { clinic, user } = ctx;
  return tx(async (db) => {
    const t = await load(db, clinic, user, id, true);
    if (!manages(t, user)) throw deny('changing this task');
    if (!abilities(t, user).edit) throw conflict('This task has moved on and can’t be changed any more. Reload to see where it is.');
    const { to, v } = await readTask(db, ctx, body, t);
    const again = to.id !== t.assigned_to || t.status === 'not_done';
    const LABEL = { title: 'what to do', instructions: 'details', due_at: 'due time', priority: 'priority', patient_id: 'patient', needs_check: 'check' };
    const same = (k) => (k === 'due_at' ? new Date(t.due_at).getTime() === v.due_at.getTime() && t.due_all_day === v.due_all_day : (t[k] ?? null) === (v[k] ?? null));
    const changed = Object.keys(LABEL).filter((k) => !same(k)).map((k) => LABEL[k]);
    if (!again && !changed.length) return { id: t.id, to: to.name, changed: false };
    await db.query(
      `UPDATE clinic_tasks SET title = $2, instructions = $3, patient_id = $4, due_at = $5, due_all_day = $6, priority = $7, needs_check = $8, assigned_to = $9, updated_at = now()
         ${again ? `, status = 'open', seen_at = NULL, started_at = NULL, started_by = NULL, done_at = NULL, done_by = NULL, done_note = '', sent_back_note = ''` : ''} WHERE id = $1`,
      [t.id, v.title, v.instructions, v.patient_id, v.due_at, v.due_all_day, v.priority, v.needs_check, to.id],
    );
    if (again) await log(db, ctx, 'reassigned', { ...t, title: v.title }, { from: t.to_name, to: to.name });
    if (changed.length) await log(db, ctx, 'updated', { ...t, title: v.title }, { changed });
    if (again) {
      await tell(db, ctx, to.id, 'task.given', `New task: ${v.title}`, `${dueText(clinic, v)} · from ${nameOf(user)}`, pathOf(t.id), v.priority === 'high' ? 'high' : null);
      if (to.id !== t.assigned_to && t.status !== 'not_done') await tell(db, ctx, t.assigned_to, 'task.taken', `No longer yours: ${t.title}`, 'It was given to someone else.', null);
    } else await tell(db, ctx, to.id, 'task.changed', `Task changed: ${v.title}`, `${changed.join(', ')} · ${dueText(clinic, v)}`, pathOf(t.id));
    return { id: t.id, to: to.name, changed: true, again };
  });
}

// ---------------------------------------------------------------- the steps
/** Each step: what it needs, what it changes, and who hears of it. */
const STEPS = {
  start: { may: 'start', set: `status = 'in_progress', started_at = now(), started_by = $2, seen_at = coalesce(seen_at, now())`, log: () => 'started' },
  done: {
    may: 'finish', note: 'optional', log: (t) => (t.needs_check ? 'to_check' : 'done'),
    set: `status = CASE WHEN needs_check THEN 'to_check' ELSE 'done' END, started_at = coalesce(started_at, now()), started_by = coalesce(started_by, $2), seen_at = coalesce(seen_at, now()), done_at = now(), done_by = $2, done_note = $3, sent_back_note = ''`,
    tell: (t, me, note) => [t.created_by, t.needs_check ? 'task.to_check' : 'task.done', `${t.needs_check ? 'To check' : 'Done'}: ${t.title}`, [`by ${me}`, note].filter(Boolean).join(' · '), 'given'],
  },
  cant: {
    may: 'cant', note: 'Say why it can’t be done', log: () => 'not_done', set: `status = 'not_done', seen_at = coalesce(seen_at, now()), done_at = now(), done_by = $2, done_note = $3`,
    tell: (t, me, note) => [t.created_by, 'task.cant', `Couldn’t do: ${t.title}`, `${me}: ${note}`, 'given'],
  },
  accept: { may: 'check', log: () => 'accepted', set: `status = 'done', checked_at = now(), checked_by = $2`, tell: (t, me) => [t.assigned_to, 'task.accepted', `Accepted: ${t.title}`, `Checked by ${me}`, null] },
  'send-back': {
    may: 'check', note: 'Say what still needs doing', log: () => 'sent_back', set: `status = 'in_progress', done_at = NULL, done_by = NULL, sent_back_note = $3`,
    tell: (t, me, note) => [t.assigned_to, 'task.sent_back', `Sent back: ${t.title}`, `${me}: ${note}`, null],
  },
  cancel: { may: 'cancel', note: 'optional', log: () => 'cancelled', set: `status = 'cancelled'`, tell: (t, me, note) => [t.assigned_to, 'task.cancelled', `Cancelled: ${t.title}`, note || `by ${me}`, null] },
};

/** POST /tasks/:id/act { action: start|done|cant|accept|send-back|cancel, note }. */
export async function actOnTask(ctx, id, body) {
  const { clinic, user } = ctx;
  const step = Object.hasOwn(STEPS, body?.action) ? STEPS[body.action] : null;
  if (!step) throw validationError({ action: 'Choose what to do' });
  const errors = {};
  const note = step.note ? textOf(body?.note, 300, 'note', errors, step.note === 'optional' ? null : step.note) : '';
  return tx(async (db) => {
    const t = await load(db, clinic, user, id, true);
    if (['check', 'cancel'].includes(step.may) ? !manages(t, user) : t.assigned_to !== user.id) throw deny('this step');
    if (!abilities(t, user)[step.may]) throw conflict(`This task has moved on: it is now “${STATUS[t.status]}”. Reload to see where it is.`);
    if (Object.keys(errors).length) throw validationError(errors);
    // Not every step uses all three values, so each is named once here.
    await db.query(`UPDATE clinic_tasks SET ${step.set}, updated_at = now() WHERE id = $1 AND $2::uuid IS NOT NULL AND $3::text IS NOT NULL`, [t.id, user.id, note]);
    await log(db, ctx, step.log(t), t, note ? { note } : {});
    if (step.tell) {
      const [who, kind, title, text, tab] = step.tell(t, nameOf(user), note);
      await tell(db, ctx, who, kind, title, text, pathOf(t.id, tab));
    }
    const [task] = await jsonAll([await load(db, clinic, user, id)], clinic, user);
    return { task };
  });
}
