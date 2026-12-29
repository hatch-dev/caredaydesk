// Someone who is deactivated first hands over their open tasks: each is given to someone else or cancelled, by whoever
// deactivates them (services/staff.js checks that they may). Work they finished that still waits for a check stays with
// who gave it.
import { query, tx } from '../db.js';
import { HttpError, validationError } from '../lib/http.js';
import { isUuid } from '../lib/records.js';
import { endRule, giveRule, repeatText, rulesOf } from './taskRepeats.js';
import { AFRESH, SELECT, TODO, activePeople, dueText, holdPerson, log, nameOf, opensPatient, pathOf, tell, tellGiver } from './tasks.js';

// A function: this file and tasks.js load each other (through staff.js), so TODO may not exist yet when this line runs.
const theirs = () => `t.clinic_id = $1 AND t.assigned_to = $2 AND NOT t.archived AND t.status IN ${TODO}`;

/** Stops the change while they still have open tasks. */
export async function assertNoTasks(db, clinic, u) {
  const n = (await db.query(`SELECT count(*)::int AS n FROM clinic_tasks t WHERE ${theirs()}`, [clinic.id, u.id])).rows[0].n + (await rulesOf(db, clinic.id, u.id)).length;
  if (n) throw new HttpError(409, 'HAS_TASKS', `${u.name} has ${n} open task${n === 1 ? '' : 's'}. Give each one to someone else or cancel it before deactivating them.`);
}

/** GET /staff/:id/tasks: their open tasks, and who else could do them (not whoever gave the task). */
export async function openTasksOf({ clinic, user }, u) {
  const [tasks, rules, people] = await Promise.all([
    query(`${SELECT} WHERE ${theirs()} ORDER BY t.due_at, t.created_at`, [clinic.id, u.id]),
    rulesOf({ query }, clinic.id, u.id),
    activePeople(clinic, u.id),
  ]);
  return {
    tasks: [...rules.map((r) => ({ id: r.id, title: r.title, repeats: repeatText(r), by: { id: r.created_by, name: r.by_name } })), ...tasks.rows.map((t) => ({ id: t.id, title: t.title, due: dueText(clinic, t), overdue: new Date(t.due_at) < new Date(), high: t.priority === 'high', by: { id: t.created_by, name: t.by_name } }))],
    people: people.filter((p) => p.id !== user.id).map(({ id, name, role }) => ({ id, name, role })),
  };
}

/** A repeating task: from the next one on. */
async function handRule(db, ctx, u, r, body) {
  if (body.action === 'cancel') { await endRule(db, ctx, r); return `“${r.title}” no longer repeats.`; }
  const to = (await activePeople(ctx.clinic, u.id, db)).find((p) => p.id === body.to && p.id !== ctx.user.id && p.id !== r.created_by);
  if (!to) throw validationError({ to: 'Choose who does it now' });
  await giveRule(db, ctx, r, to);
  await tellGiver(db, ctx, r, 'task.moved', `Now with ${to.name}: ${r.title}`, `${r.to_name} is leaving`, 'tasks?tab=given&show=repeats');
  return `Gave “${r.title}” to ${to.name}.`;
}

/** POST /staff/:id/tasks/:taskId { action: 'give', to } or { action: 'cancel' }. */
export async function handOver(ctx, u, taskId, body) {
  const { clinic, user } = ctx;
  if (!['give', 'cancel'].includes(body?.action)) throw validationError({ action: 'Choose to give it to someone or cancel it' });
  const done = await tx(async (db) => {
    const t = isUuid(taskId) && (await db.query(`${SELECT} WHERE ${theirs()} AND t.id = $3 FOR UPDATE OF t`, [clinic.id, u.id, taskId])).rows[0];
    const r = !t && isUuid(taskId) ? (await rulesOf(db, clinic.id, u.id, taskId))[0] : null;
    if (r) return handRule(db, ctx, u, r, body);
    if (!t) throw new HttpError(404, 'NOT_FOUND', 'That task was already handed over or closed.');
    if (body.action === 'cancel') {
      await db.query(`UPDATE clinic_tasks SET status = 'cancelled', updated_at = now() WHERE id = $1`, [t.id]);
      await log(db, ctx, 'cancelled', t, { note: `${t.to_name} is leaving` });
      await tellGiver(db, ctx, t, 'task.cancelled', `Cancelled: ${t.title}`, `by ${nameOf(user)} · ${t.to_name} is leaving`);
      return `Cancelled “${t.title}”.`;
    }
    const to = (await activePeople(clinic, u.id, db)).find((p) => p.id === body.to && p.id !== user.id && p.id !== t.created_by);
    if (!to) throw validationError({ to: 'Choose who does it now' });
    if (t.patient_id && !(await opensPatient(clinic, to, t.patient_id, db))) throw validationError({ to: `${to.name} can’t open the record of the patient on this task. Choose someone else.` });
    await holdPerson(db, to.id);
    // The reminder stays if it is still to come. Past its time already: they hear of it now, so not of "overdue" too.
    await db.query(`UPDATE clinic_tasks SET ${AFRESH}, assigned_to = $2, late_told_at = CASE WHEN due_at < now() THEN now() END, escalated_at = NULL, updated_at = now() WHERE id = $1`, [t.id, to.id]);
    await log(db, ctx, 'reassigned', t, { from: t.to_name, to: to.name });
    await tell(db, ctx, to.id, 'task.given', `New task: ${t.title}`, `${dueText(clinic, t)} · from ${t.by_name}`, pathOf(t.id), t.priority === 'high' ? 'high' : null);
    await tellGiver(db, ctx, t, 'task.moved', `Now with ${to.name}: ${t.title}`, `${t.to_name} is leaving`);
    return `Gave “${t.title}” to ${to.name}.`;
  });
  return { ...(await openTasksOf(ctx, u)), done };
}
