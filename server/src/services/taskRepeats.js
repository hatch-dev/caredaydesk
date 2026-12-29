// Repeating staff tasks: a rule (every day, on chosen weekdays, or on a day of the month) makes one ordinary task at a
// time. The first is made when the rule is given; each next one on its own day (the scheduler looks once per clinic
// day, see taskAlerts.js). Days the clinic is closed are skipped; a monthly one then comes on the next open day. When
// the next one comes and nobody started the last one, that one is closed as missed, so old ones don't pile up.
// Changing a rule applies from the next task; stopping it leaves the task that is already there.
import { query, tx } from '../db.js';
import { validationError } from '../lib/http.js';
import { can, deny, isDay, isUuid, likeOf, missing } from '../lib/records.js';
import { DAY_KEYS, addDays, dayKeyOf } from '../lib/zonedTime.js';
import { clinicToday } from './staff.js';
import { SELECT, dueText, dueAtOf, givesAny, holdPerson, insertTask, log, manages, nameOf, opensPatient, pathOf, readTask, tell, tellGiver } from './tasks.js';

const COLUMNS = `r.id, r.clinic_id, r.title, r.instructions, r.patient_id, r.assigned_to, r.created_by, r.priority, r.needs_check, r.needs_file, r.due_time, r.every, r.weekdays, r.month_day,
  to_char(r.until, 'YYYY-MM-DD') AS until, to_char(r.last_made_on, 'YYYY-MM-DD') AS last_made_on, r.ended_at`;
const RULES = `SELECT ${COLUMNS}, coalesce(a.display_name, a.name) AS to_name, a.status AS to_status, coalesce(g.display_name, g.name) AS by_name, g.status AS by_status, p.name AS patient_name, p.patient_no
  FROM clinic_task_repeats r JOIN clinic_users a ON a.id = r.assigned_to JOIN clinic_users g ON g.id = r.created_by LEFT JOIN patients p ON p.id = r.patient_id`;

// ---------------------------------------------------------------- when
/** Is the clinic open that day? For `from` to `to`. A clinic without opening hours yet counts as open. */
async function openDays(db, clinic, from, to) {
  const { rows } = await db.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day FROM clinic_holidays WHERE clinic_id = $1 AND day BETWEEN $2::date AND $3::date AND open_from IS NULL`, [clinic.id, from, to]);
  const closed = new Set(rows.map((r) => r.day));
  return (d) => !closed.has(d) && (!clinic.opening_hours || (clinic.opening_hours[dayKeyOf(d)] ?? []).length > 0);
}
/** The rule's day in the month of `iso` (`back` months earlier); the last day when the month is shorter. */
function monthDayIn(iso, monthDay, back = 0) {
  const first = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 - back, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(monthDay, last))).toISOString().slice(0, 10);
}
/** Does the rule make a task on day `d`, when the last one was made on `last`? */
function fallsOn(rule, d, last, open) {
  if (d <= last || !open(d)) return false;
  if (rule.every === 'day') return true;
  if (rule.every === 'week') return rule.weekdays.includes(dayKeyOf(d));
  // Its day this month or last, not made yet: later than its day when the clinic was closed.
  return [0, 1].some((back) => { const n = monthDayIn(d, rule.month_day, back); return last < n && n <= d; });
}
const LOOK = 100; // days
/** The first day from `from` on. */
async function firstOn(db, clinic, rule, from) {
  const open = await openDays(db, clinic, from, addDays(from, LOOK));
  for (let i = 0; i <= LOOK; i++) { const d = addDays(from, i); if (fallsOn(rule, d, addDays(from, -1), open)) return d; }
  return null;
}

const ordinal = (n) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
const SHORT = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
/** "Every Mon, Thu until 31 Jan 2027". */
export function repeatText(r) {
  const how = r.every === 'month' ? `Every month on the ${ordinal(r.month_day)}` : r.every === 'week' && r.weekdays.length < 7 ? `Every ${r.weekdays.map((d) => SHORT[d]).join(', ')}` : 'Every day';
  return r.until ? `${how} until ${new Date(`${r.until}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}` : how;
}

// ---------------------------------------------------------------- giving, changing, stopping
/** Checks { every, weekdays, monthDay, until }. `from`: the earliest day it can start. */
function readRule(body, from, errors) {
  const every = ['day', 'week', 'month'].includes(body?.every) ? body.every : null;
  if (!every) errors.every = 'Choose how often';
  const weekdays = every === 'week' ? DAY_KEYS.filter((d) => Array.isArray(body.weekdays) && body.weekdays.includes(d)) : [];
  if (every === 'week' && !weekdays.length) errors.weekdays = 'Choose at least one day';
  const monthDay = every === 'month' ? Number(body.monthDay) : null;
  if (every === 'month' && !(Number.isInteger(monthDay) && monthDay >= 1 && monthDay <= 31)) errors.monthDay = 'Choose a day from 1 to 31';
  const until = body?.until || null;
  if (until && !isDay(until)) errors.until = 'Choose a day';
  else if (until && from && until < from) errors.until = 'Choose a later day';
  return { every, weekdays, month_day: monthDay, until };
}
/** The first day of a checked rule; says so when there is none. */
async function firstDay(db, clinic, rule, from) {
  const first = await firstOn(db, clinic, rule, from);
  if (!first) throw validationError(rule.every === 'week' ? { weekdays: 'The clinic is closed on those days' } : { every: 'The clinic is closed on all of those days' });
  if (rule.until && first > rule.until) throw validationError({ until: 'It would end before the first one' });
  return first;
}

/** POST /tasks with `repeat`: saves the rule and makes its first task. */
export async function createRepeat(ctx, body) {
  const { clinic, user } = ctx;
  return tx(async (db) => {
    const today = clinicToday(clinic);
    const errors = {};
    const rule = readRule(body.repeat, isDay(body.dueDate) ? body.dueDate : today, errors);
    const { to, v } = await readTask(db, ctx, body, null, { rule: 'new', errors });
    await holdPerson(db, to.id);
    // Starting today, but its time has passed: from tomorrow.
    const from = body.dueDate === today && v.due_time && dueAtOf(clinic, today, v.due_time) < new Date() ? addDays(today, 1) : body.dueDate;
    const first = await firstDay(db, clinic, rule, from);
    const { id } = (await db.query(
      `INSERT INTO clinic_task_repeats (clinic_id, title, instructions, patient_id, assigned_to, created_by, priority, needs_check, needs_file, due_time, every, weekdays, month_day, until, last_made_on, checked_on)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
      [clinic.id, v.title, v.instructions, v.patient_id, to.id, user.id, v.priority, v.needs_check, v.needs_file, v.due_time, rule.every, rule.weekdays, rule.month_day, rule.until, first, today],
    )).rows[0];
    const t = await insertTask(db, clinic, { ...v, assigned_to: to.id, created_by: user.id, repeat_id: id }, first);
    await log(db, ctx, 'created', t, { to: to.name, repeats: repeatText(rule) });
    await tell(db, ctx, to.id, 'task.given', `New repeating task: ${v.title}`, `${repeatText(rule)} · first ${dueText(clinic, t).toLowerCase().replace(/^due /, '')} · from ${nameOf(user)}`, pathOf(t.id), v.priority === 'high' ? 'high' : null);
    return { id: t.id, to: to.name, repeats: repeatText(rule) };
  });
}

async function load(db, { clinic, user }, id) {
  const r = isUuid(id) && (await db.query(`${RULES} WHERE r.id = $1 AND r.clinic_id = $2 AND r.ended_at IS NULL FOR UPDATE OF r`, [id, clinic.id])).rows[0];
  if (!r || (r.created_by !== user.id && !givesAny(user))) throw missing('repeating task');
  if (!manages(r, user)) throw deny('changing this task');
  return r;
}

/** PUT /tasks/repeats/:id: from the next task on. */
export async function updateRepeat(ctx, id, body) {
  const { clinic, user } = ctx;
  return tx(async (db) => {
    const r = await load(db, ctx, id);
    const errors = {};
    const tomorrow = addDays(clinicToday(clinic), 1);
    const rule = readRule(body.repeat, tomorrow, errors);
    const { to, v } = await readTask(db, ctx, body, r, { rule: 'edit', errors });
    if (to.id !== r.assigned_to) await holdPerson(db, to.id);
    await firstDay(db, clinic, rule, tomorrow);
    await db.query(
      `UPDATE clinic_task_repeats SET title = $2, instructions = $3, patient_id = $4, assigned_to = $5, priority = $6, needs_check = $7, needs_file = $8, due_time = $9, every = $10, weekdays = $11, month_day = $12, until = $13, updated_at = now() WHERE id = $1`,
      [r.id, v.title, v.instructions, v.patient_id, to.id, v.priority, v.needs_check, v.needs_file, v.due_time, rule.every, rule.weekdays, rule.month_day, rule.until],
    );
    await logRule(db, ctx, 'repeat_changed', { ...r, title: v.title }, { to: to.name, repeats: repeatText(rule) });
    if (to.id !== r.assigned_to) {
      await tell(db, ctx, to.id, 'task.given', `New repeating task: ${v.title}`, `${repeatText(rule)} · from the next one · from ${nameOf(user)}`, null);
      await tell(db, ctx, r.assigned_to, 'task.taken', `No longer yours: ${r.title}`, 'From the next one, someone else does it.', null);
    } else await tell(db, ctx, to.id, 'task.changed', `Repeating task changed: ${v.title}`, `${repeatText(rule)} · from the next one`, null);
    return { id: r.id, to: to.name };
  });
}
const logRule = (db, ctx, action, r, meta) => log(db, ctx, action, r, meta, 'clinic_task_repeat');

/** POST /tasks/repeats/:id/stop: no new ones; the task that is there stays. */
export async function stopRepeat(ctx, id) {
  return tx(async (db) => {
    const r = await load(db, ctx, id);
    await endRule(db, ctx, r);
    await tell(db, ctx, r.assigned_to, 'task.changed', `No longer repeats: ${r.title}`, `Stopped by ${nameOf(ctx.user)}. The one you have now stays.`, null);
    return { ok: true };
  });
}
export async function endRule(db, ctx, r) {
  await db.query('UPDATE clinic_task_repeats SET ended_at = now(), updated_at = now() WHERE id = $1', [r.id]);
  await logRule(db, ctx, 'repeat_stopped', r, { to: r.to_name });
}
/** Someone else does it from the next one on (whoever had it is deactivated). */
export async function giveRule(db, ctx, r, to) {
  if (r.patient_id && !(await opensPatient(ctx.clinic, to, r.patient_id, db))) throw validationError({ to: `${to.name} can’t open the record of the patient on this task. Choose someone else.` });
  await holdPerson(db, to.id);
  await db.query('UPDATE clinic_task_repeats SET assigned_to = $2, updated_at = now() WHERE id = $1', [r.id, to.id]);
  await logRule(db, ctx, 'repeat_changed', r, { to: to.name });
  await tell(db, ctx, to.id, 'task.given', `New repeating task: ${r.title}`, `${repeatText(r)} · from the next one · from ${r.by_name}`, null);
}
/** The active rules of one person. `id`: only that one, locked. */
export async function rulesOf(db, clinicId, userId, id = null) {
  return (await db.query(`${RULES} WHERE r.clinic_id = $1 AND r.assigned_to = $2 AND r.ended_at IS NULL AND ($3::uuid IS NULL OR r.id = $3) ORDER BY lower(r.title) ${id ? 'FOR UPDATE OF r' : ''}`, [clinicId, userId, id])).rows;
}

/** The rules on "Given by me" or "All tasks". */
export async function listRepeats(clinic, user, tab, { person, q }) {
  if (!can(user, 'tasks.give') || tab === 'mine') return [];
  const params = [clinic.id];
  const where = ['r.clinic_id = $1', 'r.ended_at IS NULL'];
  if (tab === 'given') { params.push(user.id); where.push(`r.created_by = $${params.length}`); }
  if (isUuid(person)) { params.push(person); where.push(`r.assigned_to = $${params.length}`); }
  if (q) { params.push(likeOf(q)); where.push(`r.title ILIKE $${params.length}`); }
  const { rows } = await query(`${RULES} WHERE ${where.join(' AND ')} ORDER BY lower(r.title), r.created_at LIMIT 200`, params);
  const ids = [...new Set(rows.map((r) => r.patient_id).filter(Boolean))];
  const open = new Set((await Promise.all(ids.map(async (id) => ((await opensPatient(clinic, user, id)) ? id : null)))).filter(Boolean));
  return rows.map((r) => ({
    id: r.id, title: r.title, instructions: r.instructions, text: repeatText(r), dueTime: r.due_time, high: r.priority === 'high', needsCheck: r.needs_check, needsFile: r.needs_file,
    every: r.every, weekdays: r.weekdays, monthDay: r.month_day, until: r.until, to: { id: r.assigned_to, name: r.to_name, me: r.assigned_to === user.id }, by: { id: r.created_by, name: r.by_name, me: r.created_by === user.id },
    patient: open.has(r.patient_id) ? { id: r.patient_id, name: r.patient_name, patientNo: r.patient_no } : null, canChange: manages(r, user),
  }));
}

// ---------------------------------------------------------------- the next one
/** Makes the tasks of today, in every active clinic (or one). Each rule is looked at once per clinic day. */
export async function makeRepeats(clinicId = null) {
  const { rows } = await query(
    `SELECT x.* FROM (SELECT r.id, r.checked_on, to_char(now() AT TIME ZONE coalesce(c.timezone, 'UTC'), 'YYYY-MM-DD') AS today FROM clinic_task_repeats r JOIN clinics c ON c.id = r.clinic_id AND c.status = 'active'
       WHERE r.ended_at IS NULL AND ($1::uuid IS NULL OR r.clinic_id = $1)) x WHERE x.checked_on IS NULL OR x.checked_on < x.today::date LIMIT 1000`,
    [clinicId],
  );
  for (const { id, today } of rows) {
    try {
      await tx((db) => makeOne(db, id, today));
    } catch (err) {
      console.error(`[repeating tasks] ${id} failed:`, err.message);
    }
  }
}
async function makeOne(db, id, today) {
  // Marked first: of two servers looking at the same moment, one goes on.
  if (!(await db.query('UPDATE clinic_task_repeats SET checked_on = $2 WHERE id = $1 AND ended_at IS NULL AND (checked_on IS NULL OR checked_on < $2::date)', [id, today])).rowCount) return;
  const r = (await db.query(`${RULES} WHERE r.id = $1`, [id])).rows[0];
  const clinic = (await db.query('SELECT * FROM clinics WHERE id = $1', [r.clinic_id])).rows[0];
  const ctx = { clinic, user: null };
  if (r.until && today > r.until) { await db.query('UPDATE clinic_task_repeats SET ended_at = now() WHERE id = $1', [id]); return; }
  if (!fallsOn(r, today, r.last_made_on, await openDays(db, clinic, today, today))) return;
  const old = (await db.query(`UPDATE clinic_tasks SET status = 'missed', updated_at = now() WHERE repeat_id = $1 AND status = 'open' AND due_at < now() RETURNING id`, [id])).rows;
  for (const { id: taskId } of old) {
    const t = (await db.query(`${SELECT} WHERE t.id = $1`, [taskId])).rows[0];
    await log(db, ctx, 'missed', t);
    // Told that it was overdue already: not again.
    if (t.late_told_at) continue;
    await tell(db, ctx, t.assigned_to, 'task.missed', `Missed: ${t.title}`, 'It wasn’t started before the next one came.', pathOf(t.id));
    await tellGiver(db, ctx, t, 'task.missed', `Missed: ${t.title}`, `${t.to_name} didn’t start it before the next one came.`);
  }
  const t = await insertTask(db, clinic, { ...r, repeat_id: r.id }, today);
  await db.query('UPDATE clinic_task_repeats SET last_made_on = $2 WHERE id = $1', [id, today]);
  await log(db, ctx, 'created', t, { to: r.to_name, repeats: repeatText(r) });
  // The reminder tells of it; without one still to come, it is told now.
  if (!t.remind_at) await tell(db, ctx, r.assigned_to, 'task.given', `New task: ${t.title}`, `${dueText(clinic, t)} · ${repeatText(r)}`, pathOf(t.id), r.priority === 'high' ? 'high' : null);
}
