// Recurring tasks, templates and the task scheduler.
//
// A schedule repeats a task daily, on chosen weekdays, on a day each month, or every N days, at set times (or by the
// end of the day), from a start date to an optional end date. Each occurrence is its own task, made a few days ahead
// (HORIZON_DAYS), so it is started, done or missed on its own and has its own history. A unique index on
// (schedule, due time) means an occurrence is never made twice. Changing a schedule cancels its future pending
// occurrences and makes them again from the new rule; pausing or ending it cancels them.
//
// The scheduler (every minute in the API process; TASK_SCHEDULER=off turns it off) makes the next occurrences and
// sends the reminders: a task coming due, a deadline in the next hour, and a task that became overdue.
import { z } from 'zod';
import { config } from '../config.js';
import { pool, query, tx } from '../db.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { addDays } from '../lib/zonedTime.js';
import { notify } from './notifications.js';
import { clinicToday } from './staff.js';
import { baseFields, checkAvailability, checkTask, instantOf, logTask, medicationSchema, PRIORITIES, raiseChecks, REMINDERS, saveTaskFile, templateJson, whenText } from './tasks.js';
import { coveredIds, mayGiveMedication, mayGiveTasks } from './taskTeams.js';

export const HORIZON_DAYS = 14;
const DAY_NAMES = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ordinal = (n) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
const fmtDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const isoDow = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const daysIn = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const toIso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d);

/** "Every day at 08:00, 14:00 and 20:00 · from 23 Dec 2026 to 27 Dec 2026" */
export function describeRule(s) {
  const times = s.times ?? [];
  const at = times.length ? ` at ${times.length > 1 ? `${times.slice(0, -1).join(', ')} and ${times.at(-1)}` : times[0]}` : ' (by the end of the day)';
  const every = s.freq === 'daily' ? 'Every day'
    : s.freq === 'weekly' ? `Every ${[...s.weekdays].sort().map((d) => DAY_NAMES[d]).join(', ')}`
      : s.freq === 'monthly' ? `Every month on the ${ordinal(s.month_day)}`
        : `Every ${s.every_days} days`;
  const from = toIso(s.starts_on);
  const to = s.ends_on ? toIso(s.ends_on) : null;
  return `${every}${at} · from ${fmtDate(from)}${to ? ` to ${fmtDate(to)}` : ''}`;
}

/** Does the schedule fall on this date? */
function fallsOn(s, date) {
  const from = toIso(s.starts_on);
  if (date < from || (s.ends_on && date > toIso(s.ends_on))) return false;
  if (s.freq === 'daily') return true;
  if (s.freq === 'weekly') return s.weekdays.includes(isoDow(date));
  if (s.freq === 'monthly') return Number(date.slice(8, 10)) === Math.min(s.month_day, daysIn(date));
  return dayDiff(from, date) % s.every_days === 0;
}

/** The occurrences from `from` to `to`: [{ at, allDay }], skipping times already past. */
function occurrences(clinic, s, from, to) {
  const out = [];
  const now = Date.now();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (!fallsOn(s, d)) continue;
    const times = s.times?.length ? s.times : [null];
    for (const time of times) {
      const at = instantOf(clinic, d, time);
      if (at.getTime() >= now) out.push({ at, allDay: !time });
    }
  }
  return out;
}

/** Makes the schedule's occurrences up to HORIZON_DAYS ahead. Returns the new task ids. */
async function generate(t, clinic, s, ctx = null) {
  if (s.status !== 'active') return [];
  const today = clinicToday(clinic);
  const through = s.generated_through ? toIso(s.generated_through) : null;
  const from = [toIso(s.starts_on), today, through ? addDays(through, 1) : today].sort().at(-1);
  let to = addDays(today, HORIZON_DAYS);
  if (s.ends_on && toIso(s.ends_on) < to) to = toIso(s.ends_on);
  const ids = [];
  if (from <= to) {
    const who = (await t.query('SELECT name FROM clinic_users WHERE id = $1', [s.assigned_to])).rows[0]?.name;
    for (const o of occurrences(clinic, s, from, to)) {
      const { rows } = await t.query(
        `INSERT INTO clinic_tasks (clinic_id, batch_id, schedule_id, title, instructions, patient_id, assigned_to, created_by, due_at, due_all_day,
                                   category_id, priority, duration_min, medication, remind_min)
         VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (schedule_id, due_at) WHERE schedule_id IS NOT NULL AND status <> 'cancelled' DO NOTHING RETURNING id`,
        [clinic.id, s.id, s.title, s.instructions, s.patient_id, s.assigned_to, s.created_by, o.at, o.allDay, s.category_id, s.priority, s.duration_min, s.medication, s.remind_min],
      );
      if (!rows[0]) continue;
      ids.push(rows[0].id);
      const meta = { title: s.title, to: who, due: whenText(clinic, o.at, o.allDay), schedule: s.id };
      if (ctx) await logTask(t, ctx, 'task.generated', rows[0].id, meta);
      else await audit({ actorType: 'system', action: 'task.generated', clinicId: clinic.id, targetType: 'clinic_task', targetId: rows[0].id, meta }, t);
    }
    await t.query('UPDATE clinic_task_schedules SET generated_through = $2 WHERE id = $1', [s.id, to]);
  }
  if (s.ends_on && toIso(s.ends_on) < today) await t.query(`UPDATE clinic_task_schedules SET status = 'ended', updated_at = now() WHERE id = $1`, [s.id]);
  return ids;
}

const ruleFields = {
  freq: z.enum(['daily', 'weekly', 'monthly', 'interval'], { error: 'Choose how often' }),
  everyDays: z.coerce.number().int().min(2, 'Every 2 to 365 days').max(365, 'Every 2 to 365 days').nullable().default(null),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).default([]),
  monthDay: z.coerce.number().int().min(1, 'Choose a day of the month').max(31, 'Choose a day of the month').nullable().default(null),
  times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter times as HH:MM')).max(12, 'Use at most 12 times a day').default([]),
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date it starts'),
  endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the end date').nullable().default(null),
};

/** Checks a repeat rule; returns it as columns. `key`: where its field messages go ("schedule" in the task form). */
function checkRule(clinic, r, fields, key, { existingStart = null } = {}) {
  const today = clinicToday(clinic);
  const f = (k, msg) => { fields[`${key}.${k}`] = msg; };
  const weekdays = [...new Set(r.weekdays)].sort();
  if (r.freq === 'weekly' && !weekdays.length) f('weekdays', 'Choose the days of the week');
  if (r.freq === 'monthly' && !r.monthDay) f('monthDay', 'Choose a day of the month');
  if (r.freq === 'interval' && !r.everyDays) f('everyDays', 'Enter every how many days');
  if (r.startsOn < today && r.startsOn !== existingStart) f('startsOn', 'Choose today or a later date');
  if (r.endsOn && r.endsOn < r.startsOn) f('endsOn', 'The end date is before the start');
  if (r.endsOn && dayDiff(r.startsOn, r.endsOn) > 3 * 366) f('endsOn', 'Up to three years at a time');
  return {
    freq: r.freq,
    every_days: r.freq === 'interval' ? r.everyDays : null,
    weekdays: r.freq === 'weekly' ? weekdays : [],
    month_day: r.freq === 'monthly' ? r.monthDay : null,
    times: [...new Set(r.times)].sort(),
    starts_on: r.startsOn,
    ends_on: r.endsOn,
  };
}

/** Leave on some days doesn't stop a repeating task: it is a warning, like the rest. */
async function scheduleChecks(t, clinic, rule, people, names, durationMin) {
  const today = clinicToday(clinic);
  const from = rule.starts_on > today ? rule.starts_on : today;
  const preview = occurrences(clinic, { ...rule, status: 'active' }, from, addDays(from, HORIZON_DAYS));
  if (!preview.length && (!rule.ends_on || rule.ends_on >= today)) {
    // Nothing in the next two weeks is fine (a monthly task); nothing at all is not.
  }
  const plan = people.flatMap((userId) => preview.map((o) => ({ userId, at: o.at, allDay: o.allDay, durationMin })));
  const { blocks, warnings } = await checkAvailability(t, clinic, plan, names);
  return { blocks: [], warnings: [...blocks, ...warnings].slice(0, 8) };
}

/** Gives a repeating task to each person (one schedule each). Called by createTasks for a "recurring" schedule. */
export async function createSchedule(ctx, v, people) {
  const { clinic, user } = ctx;
  const fields = {};
  const rule = checkRule(clinic, v.schedule, fields, 'schedule');
  return tx(async (t) => {
    const { patient, names } = await checkTask(t, clinic, user, v, people, fields);
    if (Object.keys(fields).length) throw validationError(fields);
    raiseChecks(fields, await scheduleChecks(t, clinic, rule, people, names, v.durationMin), v.confirm);
    let made = 0;
    const schedules = [];
    for (const userId of people) {
      const s = (await t.query(
        `INSERT INTO clinic_task_schedules (clinic_id, title, instructions, category_id, priority, medication, patient_id, assigned_to, created_by,
                                            duration_min, remind_min, freq, every_days, weekdays, month_day, times, starts_on, ends_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING *`,
        [clinic.id, v.title, v.instructions, v.categoryId, v.priority, v.medication, v.patientId, userId, user.id, v.durationMin, v.remindMin,
          rule.freq, rule.every_days, rule.weekdays, rule.month_day, rule.times, rule.starts_on, rule.ends_on],
      )).rows[0];
      const ids = await generate(t, clinic, s, ctx);
      made += ids.length;
      schedules.push(s.id);
      await audit({
        actorType: 'clinic_user', actorId: user.id, action: 'task_schedule.created', clinicId: clinic.id, targetType: 'task_schedule', targetId: s.id,
        meta: { title: v.title, to: names[userId], rule: describeRule(s), ...(patient ? { patient: patient.name } : {}) }, ip: ctx.ip,
      }, t);
      if (v.notify) {
        await notify(t, clinic.id, [userId], {
          kind: 'schedule.created', title: `New repeating task: ${v.title}`, body: `${describeRule(s)}${patient ? ` · ${patient.name}` : ''} · from ${user.name}`,
          path: ids[0] ? `tasks?task=${ids[0]}` : 'tasks?tab=recurring', taskId: ids[0] ?? null,
        }, user.id);
      }
    }
    return { created: made, schedules, recurring: true, to: people.map((id) => names[id]).join(', ') };
  });
}

// ---------------------------------------------------------------- the Recurring tab
const SCHEDULE_SELECT = `
  SELECT s.*, a.name AS assignee_name, c.name AS creator_name, p.name AS patient_name, p.patient_no, cat.name AS category_name, cat.is_medication,
         (SELECT min(due_at) FROM clinic_tasks o WHERE o.schedule_id = s.id AND o.status IN ('open', 'in_progress') AND o.due_at >= now()) AS next_due,
         (SELECT count(*) FROM clinic_tasks o WHERE o.schedule_id = s.id AND o.status = 'done')::int AS done,
         (SELECT count(*) FROM clinic_tasks o WHERE o.schedule_id = s.id AND (o.status = 'not_done' OR (o.status IN ('open', 'in_progress') AND coalesce(o.deadline_at, o.due_at) < now())))::int AS missed
    FROM clinic_task_schedules s
    JOIN clinic_users a ON a.id = s.assigned_to
    JOIN clinic_users c ON c.id = s.created_by
    LEFT JOIN patients p ON p.id = s.patient_id
    LEFT JOIN clinic_task_categories cat ON cat.id = s.category_id`;

function scheduleJson(s, clinic, user, covered) {
  const manage = (s.created_by === user.id || (s.assigned_to !== user.id && mayGiveTasks(user) && (covered === null || covered.includes(s.assigned_to))))
    && (!s.is_medication || mayGiveMedication(user));
  return {
    id: s.id, title: s.title, instructions: s.instructions, priority: s.priority, medication: s.medication ?? null,
    category: s.category_id ? { id: s.category_id, name: s.category_name, medication: !!s.is_medication } : null,
    patient: s.patient_id ? { id: s.patient_id, name: s.patient_name, patientNo: s.patient_no } : null,
    assignedTo: { id: s.assigned_to, name: s.assignee_name, me: s.assigned_to === user.id },
    createdBy: { id: s.created_by, name: s.creator_name, me: s.created_by === user.id },
    rule: describeRule(s),
    freq: s.freq, everyDays: s.every_days, weekdays: s.weekdays, monthDay: s.month_day, times: s.times,
    startsOn: toIso(s.starts_on), endsOn: s.ends_on ? toIso(s.ends_on) : null, durationMin: s.duration_min, remindMin: s.remind_min,
    status: s.status,
    nextDue: s.next_due ? whenText(clinic, s.next_due, false) : null,
    done: s.done, missed: s.missed,
    can: { edit: manage && s.status !== 'ended', pause: manage && s.status === 'active', resume: manage && s.status === 'paused', end: manage && s.status !== 'ended' },
  };
}

/** Schedules for, by, or for people covered by the viewer; ended ones from the last 30 days. */
export async function listSchedules(clinic, user, q = {}) {
  const covered = await coveredIds(clinic, user);
  const params = [clinic.id, user.id];
  let vis = '(s.assigned_to = $2 OR s.created_by = $2';
  if (mayGiveTasks(user)) {
    if (covered === null) vis += ' OR true';
    else { params.push(covered); vis += ` OR s.assigned_to = ANY($${params.length})`; }
  }
  vis += ')';
  let where = `s.clinic_id = $1 AND ${vis} AND (s.status <> 'ended' OR s.updated_at > now() - interval '30 days')`;
  if (q.member && /^[0-9a-f-]{36}$/i.test(q.member)) { params.push(q.member); where += ` AND s.assigned_to = $${params.length}`; }
  if (['active', 'paused', 'ended'].includes(q.status)) { params.push(q.status); where += ` AND s.status = $${params.length}`; }
  const { rows } = await query(`${SCHEDULE_SELECT} WHERE ${where} ORDER BY s.status = 'ended', lower(s.title) LIMIT 300`, params);
  return { schedules: rows.map((s) => scheduleJson(s, clinic, user, covered)) };
}

async function loadSchedule(t, clinic, user, id) {
  const s = (await t.query(`${SCHEDULE_SELECT} WHERE s.clinic_id = $1 AND s.id = $2 FOR UPDATE OF s`, [clinic.id, id])).rows[0];
  if (!s) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that schedule.');
  const covered = await coveredIds(clinic, user, t);
  return { s, json: scheduleJson(s, clinic, user, covered) };
}

/** Cancels the schedule's pending occurrences still to come (started ones stay with the person). */
async function cancelFuture(t, s) {
  const { rowCount } = await t.query(
    `UPDATE clinic_tasks SET status = 'cancelled', updated_at = now() WHERE schedule_id = $1 AND status = 'open' AND due_at > now()`,
    [s.id],
  );
  return rowCount;
}

/** Changes a schedule: what, who, the rule. Its future pending occurrences are made again from the new rule. */
export async function updateSchedule(ctx, id, body) {
  const { clinic, user } = ctx;
  const v = parse(z.object({ ...baseFields, assignedTo: z.string({ message: 'Choose who does it' }).uuid('Choose who does it'), schedule: z.object(ruleFields) }), body);
  return tx(async (t) => {
    const { s, json } = await loadSchedule(t, clinic, user, id);
    if (!json.can.edit) throw new HttpError(403, 'FORBIDDEN', s.status === 'ended' ? 'This schedule has ended.' : 'Only who set it up, or their lead, changes this schedule.');
    const fields = {};
    const rule = checkRule(clinic, v.schedule, fields, 'schedule', { existingStart: toIso(s.starts_on) });
    const { names } = await checkTask(t, clinic, user, v, [v.assignedTo], fields, { keepPatient: s.patient_id, keepCategory: s.category_id });
    if (Object.keys(fields).length) throw validationError(fields);
    raiseChecks(fields, await scheduleChecks(t, clinic, rule, [v.assignedTo], names, v.durationMin), v.confirm);
    const cancelled = await cancelFuture(t, s);
    const next = (await t.query(
      `UPDATE clinic_task_schedules SET title = $2, instructions = $3, category_id = $4, priority = $5, medication = $6, patient_id = $7, assigned_to = $8,
              duration_min = $9, remind_min = $10, freq = $11, every_days = $12, weekdays = $13, month_day = $14, times = $15, starts_on = $16, ends_on = $17,
              generated_through = NULL, status = CASE WHEN status = 'ended' THEN 'active' ELSE status END, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [s.id, v.title, v.instructions, v.categoryId, v.priority, v.medication, v.patientId, v.assignedTo, v.durationMin, v.remindMin,
        rule.freq, rule.every_days, rule.weekdays, rule.month_day, rule.times, rule.starts_on, rule.ends_on],
    )).rows[0];
    const ids = await generate(t, clinic, next, ctx);
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'task_schedule.updated', clinicId: clinic.id, targetType: 'task_schedule', targetId: s.id,
      meta: { title: v.title, to: names[v.assignedTo], rule: describeRule(next), remade: ids.length, cancelled }, ip: ctx.ip,
    }, t);
    const body2 = `${describeRule(next)} · by ${user.name}`;
    if (v.notify) await notify(t, clinic.id, [v.assignedTo], { kind: 'schedule.changed', title: `Repeating task changed: ${v.title}`, body: body2, path: 'tasks?tab=recurring' }, user.id);
    if (s.assigned_to !== v.assignedTo) await notify(t, clinic.id, [s.assigned_to], { kind: 'schedule.changed', title: `Repeating task moved to ${names[v.assignedTo]}: ${v.title}`, body: `By ${user.name}`, path: 'tasks?tab=recurring' }, user.id);
    return { schedule: (await loadSchedule(t, clinic, user, s.id)).json, made: ids.length };
  });
}

/** Pause (its pending occurrences still to come are cancelled), resume (made again from today) or end a schedule. */
export async function setScheduleStatus(ctx, id, body) {
  const { clinic, user } = ctx;
  const { status } = parse(z.object({ status: z.enum(['paused', 'active', 'ended'], { error: 'Choose pause, resume or end' }) }), body);
  return tx(async (t) => {
    const { s, json } = await loadSchedule(t, clinic, user, id);
    const allowed = status === 'paused' ? json.can.pause : status === 'active' ? json.can.resume : json.can.end;
    if (!allowed) {
      if (s.status === status || s.status === 'ended') throw new HttpError(409, 'NOT_CHANGED', s.status === 'ended' ? 'This schedule has ended.' : 'The schedule is already like that.');
      throw new HttpError(403, 'FORBIDDEN', 'Only who set it up, or their lead, changes this schedule.');
    }
    let cancelled = 0;
    let made = 0;
    if (status === 'active') {
      const next = (await t.query(`UPDATE clinic_task_schedules SET status = 'active', generated_through = NULL, updated_at = now() WHERE id = $1 RETURNING *`, [s.id])).rows[0];
      made = (await generate(t, clinic, next, ctx)).length;
    } else {
      cancelled = await cancelFuture(t, s);
      await t.query('UPDATE clinic_task_schedules SET status = $2, updated_at = now() WHERE id = $1', [s.id, status]);
    }
    const verb = { paused: 'paused', active: 'resumed', ended: 'ended' }[status];
    await audit({ actorType: 'clinic_user', actorId: user.id, action: `task_schedule.${verb}`, clinicId: clinic.id, targetType: 'task_schedule', targetId: s.id, meta: { title: s.title, to: s.assignee_name, cancelled, made }, ip: ctx.ip }, t);
    await notify(t, clinic.id, [s.assigned_to], { kind: 'schedule.changed', title: `Repeating task ${verb}: ${s.title}`, body: `By ${user.name}`, path: 'tasks?tab=recurring' }, user.id);
    return { status, cancelled, made };
  });
}

/** A file for every occurrence of a schedule (a prescription). */
export async function uploadScheduleFile(ctx, id, file) {
  const { json } = await tx((t) => loadSchedule(t, ctx.clinic, ctx.user, id));
  if (!json.can.edit) throw new HttpError(403, 'FORBIDDEN', 'Only who set it up, or their lead, adds files to this schedule.');
  return saveTaskFile(ctx, file, { scheduleId: id });
}

// ---------------------------------------------------------------- templates
// A function: tasks.js and this file import each other, so its fields exist only once both are loaded.
const templateSchema = () => z.object({
  name: z.string({ message: 'Name the template' }).trim().min(2, 'Name the template').max(60, 'Use at most 60 characters'),
  title: baseFields.title,
  instructions: baseFields.instructions,
  categoryId: baseFields.categoryId,
  priority: z.enum(PRIORITIES).default('medium'),
  medication: medicationSchema.nullable().default(null),
  durationMin: baseFields.durationMin,
  remindMin: z.coerce.number().int().refine((n) => REMINDERS.includes(n), 'Choose a reminder').nullable().default(null),
});

export async function listTemplates(clinic, user) {
  if (!mayGiveTasks(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t give tasks.');
  const { rows } = await query(
    `SELECT t.*, c.name AS category_name, c.is_medication, u.name AS creator_name FROM clinic_task_templates t
       LEFT JOIN clinic_task_categories c ON c.id = t.category_id LEFT JOIN clinic_users u ON u.id = t.created_by
      WHERE t.clinic_id = $1 ORDER BY lower(t.name)`,
    [clinic.id],
  );
  return {
    templates: rows.map((r) => ({
      ...templateJson(r), category: r.category_name ?? null, medicationCategory: !!r.is_medication, creator: r.creator_name ?? null,
      can: { edit: (r.created_by === user.id || user.canManageSetup) && (!r.is_medication || mayGiveMedication(user)) },
    })),
  };
}

export async function saveTemplate(ctx, id, body) {
  const { clinic, user } = ctx;
  if (!mayGiveTasks(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t give tasks.');
  const v = parse(templateSchema(), body);
  return tx(async (t) => {
    const before = id ? (await t.query('SELECT t.*, c.is_medication FROM clinic_task_templates t LEFT JOIN clinic_task_categories c ON c.id = t.category_id WHERE t.clinic_id = $1 AND t.id = $2 FOR UPDATE OF t', [clinic.id, id])).rows[0] : null;
    if (id && !before) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that template.');
    if (before && before.created_by !== user.id && !user.canManageSetup) throw new HttpError(403, 'FORBIDDEN', 'Only who made this template, or a setup role, changes it.');
    if (before?.is_medication && !mayGiveMedication(user)) throw new HttpError(403, 'FORBIDDEN', 'Only roles that write clinical notes change medication templates.');
    const fields = {};
    const category = v.categoryId ? (await t.query('SELECT * FROM clinic_task_categories WHERE clinic_id = $1 AND id = $2 AND archived_at IS NULL', [clinic.id, v.categoryId])).rows[0] : null;
    if (v.categoryId && !category) fields.categoryId = 'Choose one of the clinic’s categories';
    if (category?.is_medication) {
      if (!mayGiveMedication(user)) fields.categoryId = 'Only roles that write clinical notes make medication templates';
      if (!v.medication) fields['medication.name'] = 'Enter the medicine, dose and route';
    } else v.medication = null;
    const clash = (await t.query('SELECT id FROM clinic_task_templates WHERE clinic_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3', [clinic.id, v.name, id])).rows[0];
    if (clash) fields.name = 'There’s already a template with this name';
    if (Object.keys(fields).length) throw validationError(fields);
    const vals = [v.name, v.title, v.instructions, v.categoryId, v.priority, v.medication, v.durationMin, v.remindMin];
    const row = before
      ? (await t.query(`UPDATE clinic_task_templates SET name = $3, title = $4, instructions = $5, category_id = $6, priority = $7, medication = $8, duration_min = $9, remind_min = $10, updated_at = now() WHERE clinic_id = $1 AND id = $2 RETURNING *`, [clinic.id, id, ...vals])).rows[0]
      : (await t.query(`INSERT INTO clinic_task_templates (clinic_id, created_by, name, title, instructions, category_id, priority, medication, duration_min, remind_min) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`, [clinic.id, user.id, ...vals])).rows[0];
    await audit({ actorType: 'clinic_user', actorId: user.id, action: before ? 'task_template.updated' : 'task_template.created', clinicId: clinic.id, targetType: 'task_template', targetId: row.id, meta: { name: v.name }, ip: ctx.ip }, t);
    return { template: templateJson(row) };
  });
}

export async function removeTemplate(ctx, id) {
  const { clinic, user } = ctx;
  return tx(async (t) => {
    const row = (await t.query('SELECT t.*, c.is_medication FROM clinic_task_templates t LEFT JOIN clinic_task_categories c ON c.id = t.category_id WHERE t.clinic_id = $1 AND t.id = $2 FOR UPDATE OF t', [clinic.id, id])).rows[0];
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that template.');
    if (row.created_by !== user.id && !user.canManageSetup) throw new HttpError(403, 'FORBIDDEN', 'Only who made this template, or a setup role, removes it.');
    if (row.is_medication && !mayGiveMedication(user)) throw new HttpError(403, 'FORBIDDEN', 'Only roles that write clinical notes remove medication templates.');
    await t.query('DELETE FROM clinic_task_templates WHERE id = $1', [id]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'task_template.removed', clinicId: clinic.id, targetType: 'task_template', targetId: id, meta: { name: row.name }, ip: ctx.ip }, t);
    return { removed: true };
  });
}

// ---------------------------------------------------------------- the scheduler
/**
 * One pass for one clinic: make the next occurrences of its schedules, then send reminders (timed tasks coming due),
 * deadline warnings (in the next hour) and overdue notices (once, to the person and who gave it). Safe to run twice:
 * each notice is marked sent in the same transaction.
 */
export async function runTaskSweep(clinic) {
  const out = { generated: 0, reminders: 0, deadlines: 0, overdue: 0 };
  const horizon = addDays(clinicToday(clinic), HORIZON_DAYS);
  const due = (await query(
    `SELECT id FROM clinic_task_schedules WHERE clinic_id = $1 AND status = 'active' AND (generated_through IS NULL OR generated_through < $2::date OR (ends_on IS NOT NULL AND ends_on < $3::date))`,
    [clinic.id, horizon, clinicToday(clinic)],
  )).rows;
  for (const { id } of due) {
    out.generated += await tx(async (t) => {
      const s = (await t.query(`SELECT * FROM clinic_task_schedules WHERE id = $1 AND status = 'active' FOR UPDATE SKIP LOCKED`, [id])).rows[0];
      return s ? (await generate(t, clinic, s)).length : 0;
    });
  }
  await tx(async (t) => {
    const reminders = (await t.query(
      `UPDATE clinic_tasks SET reminded_at = now()
        WHERE clinic_id = $1 AND status IN ('open', 'in_progress') AND remind_min IS NOT NULL AND reminded_at IS NULL AND NOT due_all_day
          AND due_at - make_interval(mins => remind_min) <= now() AND due_at > now() - interval '10 minutes'
        RETURNING id, title, assigned_to, due_at, patient_id`,
      [clinic.id],
    )).rows;
    for (const r of reminders) {
      const patient = r.patient_id ? (await t.query('SELECT name FROM patients WHERE id = $1', [r.patient_id])).rows[0]?.name : null;
      await notify(t, clinic.id, [r.assigned_to], { kind: 'task.reminder', title: `Due at ${whenText(clinic, r.due_at, false).split(', ')[1]}: ${r.title}`, body: patient ?? '', path: `tasks?task=${r.id}`, taskId: r.id });
    }
    out.reminders = reminders.length;
    const deadlines = (await t.query(
      `UPDATE clinic_tasks SET deadline_reminded_at = now()
        WHERE clinic_id = $1 AND status IN ('open', 'in_progress') AND deadline_at IS NOT NULL AND deadline_reminded_at IS NULL
          AND deadline_at - interval '1 hour' <= now() AND deadline_at > now()
        RETURNING id, title, assigned_to, deadline_at`,
      [clinic.id],
    )).rows;
    for (const r of deadlines) {
      await notify(t, clinic.id, [r.assigned_to], { kind: 'task.deadline', title: `Deadline ${whenText(clinic, r.deadline_at, false)}: ${r.title}`, body: 'Finish it, or say why you can’t.', path: `tasks?task=${r.id}`, taskId: r.id });
    }
    out.deadlines = deadlines.length;
    const overdue = (await t.query(
      `UPDATE clinic_tasks SET overdue_notified_at = now()
        WHERE clinic_id = $1 AND status IN ('open', 'in_progress') AND overdue_notified_at IS NULL
          AND coalesce(deadline_at, due_at) < now() AND coalesce(deadline_at, due_at) > now() - interval '2 days'
        RETURNING id, title, assigned_to, created_by, (SELECT name FROM clinic_users WHERE id = assigned_to) AS assignee`,
      [clinic.id],
    )).rows;
    for (const r of overdue) {
      await notify(t, clinic.id, [r.assigned_to], { kind: 'task.overdue', title: `Overdue: ${r.title}`, body: 'Mark it done, or say why it couldn’t be done.', path: `tasks?task=${r.id}`, taskId: r.id });
      if (r.created_by !== r.assigned_to) await notify(t, clinic.id, [r.created_by], { kind: 'task.overdue', title: `Overdue: ${r.title}`, body: `Given to ${r.assignee}`, path: `tasks?task=${r.id}`, taskId: r.id });
    }
    out.overdue = overdue.length;
  });
  return out;
}

let running = false;
async function sweepAll() {
  if (running) return;
  running = true;
  try {
    const { rows } = await pool.query(`SELECT * FROM clinics WHERE status <> 'suspended' AND (EXISTS (SELECT 1 FROM clinic_task_schedules s WHERE s.clinic_id = clinics.id AND s.status = 'active')
                                         OR EXISTS (SELECT 1 FROM clinic_tasks t WHERE t.clinic_id = clinics.id AND t.status IN ('open', 'in_progress')))`);
    for (const c of rows) {
      try {
        await runTaskSweep(c);
      } catch (err) {
        console.error(`[tasks] scheduler for ${c.slug} failed:`, err.message);
      }
    }
  } finally {
    running = false;
  }
}

/** Runs every minute in the API process (off with TASK_SCHEDULER=off). */
export function startTaskScheduler() {
  if (!config.taskScheduler) return null;
  const timer = setInterval(() => sweepAll().catch((e) => console.error('[tasks] scheduler:', e.message)), 60_000);
  timer.unref();
  return timer;
}
