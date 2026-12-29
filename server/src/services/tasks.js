// Staff tasks. Each one is given to one person, who is responsible for it:
//   given (open) → started (in_progress) → done, or to_check when who gave it asked to look at the work first
//   to_check → done (accepted) or back to in_progress with the reason
//   not_done: the person couldn't do it, with the reason; who gave it gives it again (to anyone) or cancels it
// Who may give: "Give tasks to staff" (tasks.give): anyone, or for a practitioner the nurses and assistants who work
// with them. A task is seen by the person it is for, who gave it, and those who may give tasks to anyone. Only the
// person it is for does it; nobody checks their own work. A patient can be linked only when that person may open the
// patient's record. The history is the audit log (target_type 'clinic_task').
// Reminders and overdue alerts: taskAlerts.js. Repeating tasks: taskRepeats.js. Photos and files: taskFiles.js. Handing
// over the tasks of someone who leaves: taskHandover.js. These files load each other: use nothing of theirs outside functions.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { PERSON_SETTINGS, ROLE_LABELS, personSettings } from '../lib/clinicRoles.js';
import { HttpError, conflict, validationError } from '../lib/http.js';
import { can, deny, isDay, isUuid, likeOf, missing, perm, staffWho, textOf } from '../lib/records.js';
import { DAY_KEYS, dayKeyOf, localParts, zonedInstant } from '../lib/zonedTime.js';
import { leaveOn, loadBookingData, sessionsOn } from './availability.js';
import { notify } from './notifications.js';
import { ownIds } from './ownScope.js';
import { loadPatient } from './patients.js';
import { clinicToday } from './staff.js';
import { filesOf, hasProof } from './taskFiles.js';
import { createRepeat, listRepeats, repeatText } from './taskRepeats.js';

const STATUS = { open: 'Not started', in_progress: 'Started', to_check: 'To check', done: 'Done', not_done: 'Couldn’t do', missed: 'Missed', cancelled: 'Cancelled' };
export const TODO = `('open', 'in_progress')`; // with the person it is for
const LIVE = `('open', 'in_progress', 'to_check', 'not_done')`; // not closed yet
const isLive = (t) => ['open', 'in_progress', 'to_check', 'not_done'].includes(t.status);
const isTodo = (t) => ['open', 'in_progress'].includes(t.status);
const LIMIT = 200;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const nameOf = (user) => user.display_name || user.name;
export const givesAny = (user) => perm(user, 'tasks.give') === 'all';
export const SELECT = `SELECT t.*, coalesce(a.display_name, a.name) AS to_name, a.status AS to_status, coalesce(g.display_name, g.name) AS by_name, g.status AS by_status, coalesce(k.display_name, k.name) AS checked_name,
    p.name AS patient_name, p.patient_no, r.every, r.weekdays, r.month_day, to_char(r.until, 'YYYY-MM-DD') AS until
  FROM clinic_tasks t JOIN clinic_users a ON a.id = t.assigned_to JOIN clinic_users g ON g.id = t.created_by
  LEFT JOIN clinic_users k ON k.id = t.checked_by LEFT JOIN patients p ON p.id = t.patient_id LEFT JOIN clinic_task_repeats r ON r.id = t.repeat_id AND r.ended_at IS NULL`;
const OVERDUE = `(t.status IN ${TODO} AND t.due_at < now())`;
/** The person it is for was deactivated since. */
const gone = (t) => t.to_status === 'disabled';

// ---------------------------------------------------------------- who
/** Everyone active except `exceptId`, with what each may open: [{ id, name, role, permissions, practitioner, row }]. */
export async function activePeople(clinic, exceptId, db = { query }) {
  const { rows } = await db.query(
    `SELECT u.id, u.role, u.is_practitioner, coalesce(u.display_name, u.name) AS name, ${PERSON_SETTINGS},
            (SELECT r.name FROM clinic_roles r WHERE r.clinic_id = u.clinic_id AND r.key = u.role) AS role_name
       FROM clinic_users u WHERE u.clinic_id = $1 AND u.status = 'active' AND u.id <> $2 ORDER BY lower(coalesce(u.display_name, u.name))`,
    [clinic.id, exceptId],
  );
  return rows.map((u) => ({ id: u.id, name: u.name, role: u.role_name ?? ROLE_LABELS[u.role] ?? '', permissions: personSettings(u), practitioner: u.is_practitioner, row: u }));
}
/** Those this person may give tasks to. "Those who assist them": staff who aren't practitioners themselves and work with this one. */
async function peopleFor(clinic, user, db = { query }) {
  if (!can(user, 'tasks.give')) return [];
  const all = await activePeople(clinic, user.id, db);
  if (givesAny(user)) return all;
  const out = [];
  for (const p of all) if (!p.practitioner && (await ownIds(p.row, db)).includes(user.id)) out.push(p);
  return out;
}
/** Kept active until the task is saved: deactivating them at the same moment waits, and then finds this task. */
export async function holdPerson(db, id) {
  if (!(await db.query(`SELECT 1 FROM clinic_users WHERE id = $1 AND status = 'active' FOR SHARE`, [id])).rowCount) throw validationError({ assignedTo: 'They no longer work here. Choose someone else.' });
}

/** May this person open the patient's record? */
export async function opensPatient(clinic, person, patientId, db) {
  try {
    await loadPatient(clinic, person, patientId, db);
    return true;
  } catch (err) {
    if (err instanceof HttpError) return false;
    throw err;
  }
}

export const manages = (t, user) => t.assigned_to !== user.id && (t.created_by === user.id || givesAny(user));
function abilities(t, user) {
  const mine = t.assigned_to === user.id;
  const manage = manages(t, user);
  return {
    start: mine && t.status === 'open', finish: mine && isTodo(t), cant: mine && isTodo(t),
    check: manage && t.status === 'to_check', sendBack: manage && t.status === 'to_check' && !gone(t),
    // Work to check from someone who has left can't go back to them: it is given to someone else instead.
    edit: manage && (isTodo(t) || t.status === 'not_done' || (t.status === 'to_check' && gone(t))), cancel: manage && isLive(t),
  };
}

function json(t, clinic, user, patients) {
  const due = localParts(t.due_at, clinic.timezone || 'UTC');
  return {
    id: t.id, title: t.title, instructions: t.instructions, status: t.status, statusLabel: STATUS[t.status], high: t.priority === 'high',
    dueDate: due.date, dueTime: t.due_all_day ? null : due.time, overdue: isTodo(t) && new Date(t.due_at) < new Date(),
    to: { id: t.assigned_to, name: t.to_name, me: t.assigned_to === user.id, left: gone(t) }, by: { id: t.created_by, name: t.by_name, me: t.created_by === user.id },
    // A linked patient shows only to those who may open the record.
    patient: t.patient_id && patients.has(t.patient_id) ? { id: t.patient_id, name: t.patient_name, patientNo: t.patient_no } : null,
    repeats: t.every ? repeatText(t) : null, needsFile: t.needs_file, needsCheck: t.needs_check, givenAt: t.created_at, seenAt: t.seen_at, startedAt: t.started_at, doneAt: t.done_at, note: t.done_note, sentBack: t.sent_back_note,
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
const SHOWS = { open: (tab) => `t.status IN ${tab === 'mine' ? `('open', 'in_progress', 'to_check')` : LIVE}`, overdue: () => OVERDUE, closed: (tab) => `t.status IN ('done', 'missed', 'cancelled'${tab === 'mine' ? `, 'not_done'` : ''})` };

/** GET /tasks?tab=mine|given|all&show=open|overdue|closed|repeats&person=&q=. Open: what needs me first, then by due time. */
export async function listTasks(clinic, user, q = {}) {
  const tabs = tabsOf(user);
  const tab = tabs.includes(q.tab) ? q.tab : 'mine';
  const repeats = q.show === 'repeats' && tab !== 'mine';
  const show = Object.hasOwn(SHOWS, q.show) ? q.show : 'open';
  const base = ['t.clinic_id = $1', 'NOT t.archived', TABS[tab]];
  const params = [clinic.id, user.id];
  if (tab !== 'mine' && isUuid(q.person)) { params.push(q.person); base.push(`t.assigned_to = $${params.length}`); }
  const s = String(q.q ?? '').trim().slice(0, 80);
  if (s) { params.push(likeOf(s)); base.push(`t.title ILIKE $${params.length}`); }
  const order = show === 'closed' ? 't.updated_at DESC' : `${tab === 'mine' ? '' : `(t.status IN ('to_check', 'not_done')) DESC, `}t.due_at, (t.priority = 'high') DESC, t.created_at`;
  const [list, counts, given, people] = await Promise.all([
    repeats ? { rows: [] } : query(`${SELECT} WHERE ${base.join(' AND ')} AND ${SHOWS[show](tab)} ORDER BY ${order} LIMIT ${LIMIT + 1}`, params),
    query(`SELECT count(*) FILTER (WHERE ${SHOWS.open(tab)})::int AS open, count(*) FILTER (WHERE ${OVERDUE})::int AS overdue FROM clinic_tasks t WHERE ${base.join(' AND ')}`, params),
    query(`SELECT count(*) FILTER (WHERE t.assigned_to = $2 AND t.status IN ${TODO})::int AS mine, count(*) FILTER (WHERE t.created_by = $2 AND t.status IN ${LIVE})::int AS given,
                  count(*) FILTER (WHERE t.status IN ${LIVE})::int AS all FROM clinic_tasks t WHERE t.clinic_id = $1 AND NOT t.archived`, [clinic.id, user.id]),
    // The person filter: everyone who has a task on this tab, also those who have left.
    tab === 'mine' ? { rows: [] } : query(`SELECT DISTINCT a.id, coalesce(a.display_name, a.name) AS name FROM clinic_tasks t JOIN clinic_users a ON a.id = t.assigned_to WHERE t.clinic_id = $1 AND NOT t.archived AND ${TABS[tab]} ORDER BY 2`, [clinic.id, user.id]),
  ]);
  return {
    tab, tabs: tabs.map((k) => ({ key: k, count: given.rows[0][k] })), show: repeats ? 'repeats' : show, counts: counts.rows[0], people: people.rows, canGive: can(user, 'tasks.give'),
    ...(repeats ? { repeats: await listRepeats(clinic, user, tab, { person: q.person, q: s }) } : {}),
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

/** GET /tasks/form?patient=: who a task can be given to; with a patient, only those who may open that record. */
export async function taskForm(clinic, user, q = {}) {
  if (!can(user, 'tasks.give')) throw deny('giving tasks');
  let people = await peopleFor(clinic, user);
  if (q.patient) {
    if (!isUuid(q.patient) || !(await opensPatient(clinic, user, q.patient))) throw missing('patient');
    const may = await Promise.all(people.map((p) => opensPatient(clinic, p, q.patient)));
    people = people.filter((_, i) => may[i]);
  }
  return { today: clinicToday(clinic), people: people.map(({ id, name, role, permissions, practitioner }) => ({ id, name, role, practitioner, patients: permissions['patients.view'] !== 'none' })), canLinkPatient: can(user, 'patients.view') };
}

const DAY_NAME = Object.fromEntries(DAY_KEYS.map((k, i) => [k, ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'][i]]));
/** GET /tasks/off?person=&date=: why a practitioner isn't in that day, or null. Only their days off are known to the app. */
export async function dayOff(clinic, user, q = {}) {
  if (!can(user, 'tasks.give')) throw deny('giving tasks');
  const person = (await peopleFor(clinic, user)).find((p) => p.id === q.person);
  const say = (off) => ({ person: q.person, date: q.date, off });
  if (!person?.practitioner || !isDay(q.date)) return say(null);
  const data = await loadBookingData(clinic, q.date, q.date, undefined, { desk: true });
  const p = data.practitioners.find((x) => x.id === person.id);
  if (!p || sessionsOn(data, p, q.date).length) return say(null);
  const holiday = data.holidays.get(q.date);
  if (leaveOn(data, p, q.date)) return say(`${person.name} is on leave that day.`);
  if (holiday && !holiday.open_from) return say(`The clinic is closed that day${holiday.name ? ` (${holiday.name})` : ''}.`);
  return say(`${person.name} doesn’t work on ${DAY_NAME[dayKeyOf(q.date)]}.`);
}

export async function load(db, clinic, user, id, lock = false) {
  if (lock && isUuid(id)) await db.query('SELECT 1 FROM clinic_tasks WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id]);
  const t = isUuid(id) && (await db.query(`${SELECT} WHERE t.id = $1 AND t.clinic_id = $2 AND NOT t.archived`, [id, clinic.id])).rows[0];
  if (!t || (t.assigned_to !== user.id && t.created_by !== user.id && !givesAny(user))) throw missing('task');
  return t;
}
/** `user` null: the app itself. */
export const log = (db, { clinic, user, ip }, action, t, meta = {}, targetType = 'clinic_task') => audit({ actorType: user ? 'clinic_user' : 'system', actorId: user?.id ?? null, action: `task.${action}`, clinicId: clinic.id, targetType, targetId: t.id, meta: { title: t.title, ...meta }, ip }, db);

const STEP = { created: 'Given', updated: 'Changed', reassigned: 'Given', seen: 'Seen', started: 'Started', done: 'Done', to_check: 'Done, to be checked', accepted: 'Checked and accepted', sent_back: 'Sent back', not_done: 'Couldn’t do', missed: 'Missed', cancelled: 'Cancelled', file_added: 'File added', file_removed: 'File removed' };
function stepText(m, action) {
  if (action === 'created') return `to ${m.to}${m.repeats ? ` · ${m.repeats.toLowerCase()}` : ''}`;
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
    `SELECT l.id, l.action, l.actor_type, l.meta, l.created_at, coalesce(u.display_name, u.name) AS who FROM audit_log l LEFT JOIN clinic_users u ON u.id::text = l.actor_id::text
      WHERE l.clinic_id = $1 AND l.target_type = 'clinic_task' AND l.target_id = $2 AND l.action <> 'task.file_opened' ORDER BY l.created_at, l.id`, [clinic.id, t.id],
  );
  const [[task], files] = await Promise.all([jsonAll([t], clinic, user), filesOf(t, user)]);
  return { task: { ...task, can: { ...task.can, attach: task.to.me && isTodo(t) } }, files, history: rows.map((r) => { const a = r.action.slice(5); return { id: String(r.id), at: r.created_at, who: r.actor_type === 'system' ? 'By itself' : r.who ?? 'Former staff', label: STEP[a] ?? a, text: stepText(r.meta ?? {}, a) }; }) };
}

// ---------------------------------------------------------------- giving and changing
/** The end of the day when there is no time. */
export function dueAtOf(clinic, date, time) {
  const tz = clinic.timezone || 'UTC';
  return time ? zonedInstant(date, time, tz) : new Date(zonedInstant(date, '23:59', tz).getTime() + 59_000);
}
/**
 * Checks what was filled in. `was`: the task being changed. Resolves with the columns and the person it is for.
 * `rule`: for a repeating task, 'new' (the day is when it starts) or 'edit' (no day); `errors`: found already.
 */
export async function readTask(db, { clinic, user }, body, was = null, { rule = null, errors = {} } = {}) {
  const title = textOf(body?.title, 160, 'title', errors, 'Write what needs doing');
  const instructions = textOf(body?.instructions, 2000, 'instructions', errors);
  const today = clinicToday(clinic);
  const time = String(body?.dueTime ?? '').trim();
  let dueAt = null;
  if (rule !== 'edit' && !isDay(body?.dueDate)) errors.dueDate = rule ? 'Choose the day it starts' : 'Choose the day it is due';
  else if (time && !TIME.test(time)) errors.dueTime = 'Enter a time like 14:30';
  else if (rule) { if (rule === 'new' && body.dueDate < today) errors.dueDate = 'Choose today or a later day'; } else {
    dueAt = dueAtOf(clinic, body.dueDate, time);
    const same = was && new Date(was.due_at).getTime() === dueAt.getTime();
    if (!same && body.dueDate < today) errors.dueDate = 'Choose today or a later day';
    else if (!same && dueAt < new Date()) errors.dueTime = 'That time has passed';
  }
  const people = await peopleFor(clinic, user, db);
  let to = people.find((p) => p.id === body?.assignedTo);
  // Someone with the right to give it may since have lost it: the rest of the task can still be changed.
  if (!to && was && was.assigned_to === body?.assignedTo && was.status !== 'not_done' && !gone(was)) to = { id: was.assigned_to, name: was.to_name, unchanged: true };
  if (!to) errors.assignedTo = body?.assignedTo ? 'Choose someone from the list' : 'Choose who does it';
  // Not sent: it stays (whoever changes the task may not be able to open that patient).
  const patientId = body?.patientId === undefined ? was?.patient_id ?? null : body.patientId || null;
  if (patientId && patientId !== was?.patient_id && !(await opensPatient(clinic, user, patientId, db))) errors.patientId = 'Choose a patient you can open';
  else if (patientId && to && !to.unchanged && !(await opensPatient(clinic, to, patientId, db))) errors.patientId = `${to.name} can’t open this patient’s record. Take the patient off, or choose someone else.`;
  if (Object.keys(errors).length) throw validationError(errors);
  return {
    to,
    v: {
      title, instructions, priority: body?.high === true ? 'high' : 'medium', patient_id: patientId, needs_check: body?.needsCheck === true, needs_file: body?.needsFile === true, due_time: time || null,
      ...(rule ? {} : { due_at: dueAt, due_all_day: !time, remind_at: remindAt(clinic, body.dueDate, time, dueAt) }),
    },
  };
}
/** Saves a task due on `date` (at `v.due_time`). */
export async function insertTask(db, clinic, v, date) {
  const dueAt = dueAtOf(clinic, date, v.due_time);
  return (await db.query(
    `INSERT INTO clinic_tasks (clinic_id, title, instructions, patient_id, assigned_to, created_by, due_at, due_all_day, priority, needs_check, needs_file, remind_at, repeat_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
    [clinic.id, v.title, v.instructions, v.patient_id, v.assigned_to, v.created_by, dueAt, !v.due_time, v.priority, v.needs_check, v.needs_file, remindAt(clinic, date, v.due_time, dueAt), v.repeat_id ?? null],
  )).rows[0];
}
/** An hour before the due time, or 08:00 on the day; none when that has passed: they are being told of the task right now. */
function remindAt(clinic, date, time, dueAt) {
  const at = time ? new Date(dueAt.getTime() - 3_600_000) : zonedInstant(date, '08:00', clinic.timezone || 'UTC');
  return at > new Date() ? at : null;
}
/** "today, 14:30", "Fri 2 Jan". */
export function dayText(clinic, v) {
  const p = localParts(v.due_at, clinic.timezone || 'UTC');
  const day = p.date === clinicToday(clinic) ? 'today' : new Date(`${p.date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return v.due_all_day ? day : `${day}, ${p.time}`;
}
export const dueText = (clinic, v) => `Due ${dayText(clinic, v)}`;
export const pathOf = (id, tab) => `tasks?${tab ? `tab=${tab}&` : ''}task=${id}`;
export const tell = (db, { clinic, user }, userId, kind, title, body, path, priority = null) => notify(db, clinic.id, [userId], { kind, title, body, path, priority }, user?.id ?? null);
/** Those who run the clinic and may act on any task. */
export const overseers = (db, clinic) => staffWho(clinic.id, (s) => s['setup.manage'] === true && s['tasks.give'] === 'all', db);
/** Tells who gave the task; when they have left, or now do it themselves, the owner and managers decide instead. */
export async function tellGiver(db, ctx, t, kind, title, body, path = null) {
  if (t.by_status !== 'disabled' && t.created_by !== t.assigned_to) return tell(db, ctx, t.created_by, kind, title, body, path ?? pathOf(t.id, 'given'));
  const ids = (await overseers(db, ctx.clinic)).filter((id) => id !== t.assigned_to);
  return notify(db, ctx.clinic.id, ids, { kind, title, body, path: path?.replace('tab=given', 'tab=all') ?? pathOf(t.id, 'all') }, ctx.user?.id ?? null);
}
/** What starts afresh when a task goes to someone (again). */
export const AFRESH = `status = 'open', seen_at = NULL, started_at = NULL, started_by = NULL, done_at = NULL, done_by = NULL, done_note = '', sent_back_note = ''`;

/** POST /tasks { title, instructions, assignedTo, dueDate, dueTime, high, patientId, needsCheck, needsFile, repeat }. */
export async function createTask(ctx, body) {
  const { clinic, user } = ctx;
  if (!can(user, 'tasks.give')) throw deny('giving tasks');
  if (body?.repeat) return createRepeat(ctx, body);
  return tx(async (db) => {
    const { to, v } = await readTask(db, ctx, body);
    await holdPerson(db, to.id);
    const t = await insertTask(db, clinic, { ...v, assigned_to: to.id, created_by: user.id }, body.dueDate);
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
    const again = to.id !== t.assigned_to || t.status === 'not_done' || gone(t);
    if (again) await holdPerson(db, to.id);
    const LABEL = { title: 'what to do', instructions: 'details', due_at: 'due time', priority: 'priority', patient_id: 'patient', needs_check: 'check', needs_file: 'photo or file' };
    const same = (k) => (k === 'due_at' ? new Date(t.due_at).getTime() === v.due_at.getTime() && t.due_all_day === v.due_all_day : (t[k] ?? null) === (v[k] ?? null));
    const changed = Object.keys(LABEL).filter((k) => !same(k)).map((k) => LABEL[k]);
    if (!again && !changed.length) return { id: t.id, to: to.name, changed: false };
    // The alerts start again with a new due time or person. Past its time already: they hear of it now, so not of "overdue" too.
    await db.query(
      `UPDATE clinic_tasks SET title = $2, instructions = $3, patient_id = $4, due_at = $5, due_all_day = $6, priority = $7, needs_check = $8, assigned_to = $9, needs_file = $11, updated_at = now()
         ${again || !same('due_at') ? `, remind_at = $10, late_told_at = CASE WHEN $5 < now() THEN now() END, escalated_at = NULL` : ', remind_at = CASE WHEN $10::timestamptz IS NULL THEN NULL ELSE remind_at END'}
         ${again ? `, ${AFRESH}` : ''} WHERE id = $1`,
      [t.id, v.title, v.instructions, v.patient_id, v.due_at, v.due_all_day, v.priority, v.needs_check, to.id, v.remind_at, v.needs_file],
    );
    if (again) await log(db, ctx, 'reassigned', { ...t, title: v.title }, { from: t.to_name, to: to.name });
    if (changed.length) await log(db, ctx, 'updated', { ...t, title: v.title }, { changed });
    if (again) {
      await tell(db, ctx, to.id, 'task.given', `New task: ${v.title}`, `${dueText(clinic, v)} · from ${nameOf(user)}`, pathOf(t.id), v.priority === 'high' ? 'high' : null);
      if (to.id !== t.assigned_to && isTodo(t)) await tell(db, ctx, t.assigned_to, 'task.taken', `No longer yours: ${t.title}`, 'It was given to someone else.', null);
    } else await tell(db, ctx, to.id, 'task.changed', `Task changed: ${v.title}`, `${changed.join(', ')} · ${dueText(clinic, v)}`, pathOf(t.id));
    return { id: t.id, to: to.name, changed: true, again };
  });
}

// ---------------------------------------------------------------- the steps
/** Each step: what it needs, what it changes, and who hears of it: the person it is for, or who gave it (`giver`). */
const STEPS = {
  start: { may: 'start', set: `status = 'in_progress', started_at = now(), started_by = $2, seen_at = coalesce(seen_at, now())`, log: () => 'started' },
  done: {
    may: 'finish', note: 'optional', log: (t) => (t.needs_check ? 'to_check' : 'done'),
    set: `status = CASE WHEN needs_check THEN 'to_check' ELSE 'done' END, started_at = coalesce(started_at, now()), started_by = coalesce(started_by, $2), seen_at = coalesce(seen_at, now()), done_at = now(), done_by = $2, done_note = $3, sent_back_note = ''`,
    giver: true, tell: (t, me, note) => [t.needs_check ? 'task.to_check' : 'task.done', `${t.needs_check ? 'To check' : 'Done'}: ${t.title}`, [`by ${me}`, note].filter(Boolean).join(' · ')],
  },
  cant: {
    may: 'cant', note: 'Say why it can’t be done', log: () => 'not_done', set: `status = 'not_done', seen_at = coalesce(seen_at, now()), done_at = now(), done_by = $2, done_note = $3`,
    giver: true, tell: (t, me, note) => ['task.cant', `Couldn’t do: ${t.title}`, `${me}: ${note}`],
  },
  accept: { may: 'check', log: () => 'accepted', set: `status = 'done', checked_at = now(), checked_by = $2`, tell: (t, me) => ['task.accepted', `Accepted: ${t.title}`, `Checked by ${me}`] },
  'send-back': {
    may: 'sendBack', note: 'Say what still needs doing', log: () => 'sent_back',
    // Past its due time by now: they hear that it came back, not also that it is overdue.
    set: `status = 'in_progress', done_at = NULL, done_by = NULL, sent_back_note = $3, late_told_at = CASE WHEN due_at < now() THEN now() END, escalated_at = NULL`,
    tell: (t, me, note) => ['task.sent_back', `Sent back: ${t.title}`, `${me}: ${note}`],
  },
  cancel: { may: 'cancel', note: 'optional', log: () => 'cancelled', set: `status = 'cancelled'`, tell: (t, me, note) => ['task.cancelled', `Cancelled: ${t.title}`, note || `by ${me}`] },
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
    if (['check', 'sendBack', 'cancel'].includes(step.may) ? !manages(t, user) : t.assigned_to !== user.id) throw deny('this step');
    if (!abilities(t, user)[step.may]) throw conflict(`This task has moved on: it is now “${STATUS[t.status]}”. Reload to see where it is.`);
    if (Object.keys(errors).length) throw validationError(errors);
    if (body.action === 'done' && t.needs_file && !(await hasProof(db, t))) throw conflict('Add a photo or file first: it was asked for with this task.');
    // Not every step uses all three values, so each is named once here.
    await db.query(`UPDATE clinic_tasks SET ${step.set}, updated_at = now() WHERE id = $1 AND $2::uuid IS NOT NULL AND $3::text IS NOT NULL`, [t.id, user.id, note]);
    await log(db, ctx, step.log(t), t, note ? { note } : {});
    if (step.tell) {
      const said = step.tell(t, nameOf(user), note);
      await (step.giver ? tellGiver(db, ctx, t, ...said) : tell(db, ctx, t.assigned_to, ...said, pathOf(t.id)));
    }
    const [task] = await jsonAll([await load(db, clinic, user, id)], clinic, user);
    return { task };
  });
}
