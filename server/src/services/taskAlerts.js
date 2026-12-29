// Staff tasks that wait for their person: a reminder before the task is due (remind_at), an alert to them and to who
// gave it once it is overdue, and one to the owner and managers when it is still open a day after that. The columns on
// the task say what was sent, so a restart or a second server process repeats nothing.
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { notify } from './notifications.js';
import { makeRepeats } from './taskRepeats.js';
import { SELECT, TODO, dayText, dueText, overseers, pathOf, tell, tellGiver } from './tasks.js';

/** What each alert waits for, what marks it as sent, and who hears it. */
const ALERTS = [
  {
    when: `t.remind_at <= now() AND t.due_at > now()`, mark: 'remind_at = NULL',
    send: (db, ctx, t) => tell(db, ctx, t.assigned_to, 'task.reminder', `Reminder: ${t.title}`, `${dueText(ctx.clinic, t)} · from ${t.by_name}`, pathOf(t.id)),
  },
  {
    when: `t.due_at <= now() AND t.late_told_at IS NULL`, mark: 'late_told_at = now(), remind_at = NULL',
    send: async (db, ctx, t) => {
      const was = `It was due ${dayText(ctx.clinic, t)}`;
      await tell(db, ctx, t.assigned_to, 'task.late', `Overdue: ${t.title}`, `${was} · from ${t.by_name}`, pathOf(t.id));
      await tellGiver(db, ctx, t, 'task.late', `Overdue: ${t.title}`, `${t.to_name} hasn’t finished it. ${was}.`);
    },
  },
  {
    when: `t.late_told_at <= now() - interval '1 day' AND t.escalated_at IS NULL`, mark: 'escalated_at = now()',
    send: async (db, ctx, t) => notify(db, ctx.clinic.id, (await overseers(db, ctx.clinic)).filter((id) => id !== t.assigned_to), {
      kind: 'task.still_late', title: `Still not done: ${t.title}`, body: `${t.to_name} · it was due ${dayText(ctx.clinic, t)}`, path: pathOf(t.id, 'all'),
    }),
  },
];

/** Sends what is due now, in every active clinic (or one: `clinicId`). */
export async function sendTaskAlerts(clinicId = null) {
  for (const a of ALERTS) {
    const waiting = `NOT t.archived AND t.status IN ${TODO} AND ${a.when}`;
    const { rows } = await query(
      `SELECT t.id, t.clinic_id FROM clinic_tasks t JOIN clinics c ON c.id = t.clinic_id AND c.status = 'active' WHERE ${waiting} AND ($1::uuid IS NULL OR t.clinic_id = $1) ORDER BY t.due_at LIMIT 500`,
      [clinicId],
    );
    for (const r of rows) {
      try {
        await tx(async (db) => {
          // Marked first, and only if it still waits: the person may be finishing it at this moment.
          if (!(await db.query(`UPDATE clinic_tasks t SET ${a.mark} WHERE t.id = $1 AND ${waiting}`, [r.id])).rowCount) return;
          const clinic = (await db.query('SELECT * FROM clinics WHERE id = $1', [r.clinic_id])).rows[0];
          await a.send(db, { clinic, user: null }, (await db.query(`${SELECT} WHERE t.id = $1`, [r.id])).rows[0]);
        });
      } catch (err) {
        console.error(`[task alerts] task ${r.id} failed:`, err.message);
      }
    }
  }
}

let running = false;
async function sweep() {
  if (running) return;
  running = true;
  // New ones first: one that is missed isn't told as overdue as well.
  try { await makeRepeats(); await sendTaskAlerts(); } finally { running = false; }
}

/** Every minute: the repeating tasks of a new day, then the alerts. With the message scheduler (off with MESSAGE_SCHEDULER=off). */
export function startTaskAlerts() {
  if (!config.messageScheduler) return null;
  const timer = setInterval(() => sweep().catch((e) => console.error('[task alerts] scheduler:', e.message)), 60_000);
  timer.unref();
  return timer;
}
