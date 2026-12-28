// In-app notifications for clinic staff: a task given to them, changed, reassigned, cancelled, coming due, overdue or
// done, and changes to a recurring schedule. Shown under Alerts in the top bar; each leads to the task.
import { z } from 'zod';
import { query } from '../db.js';
import { parse } from '../lib/http.js';

/**
 * Adds one notification per person (the person who caused it is left out: nobody is told about their own action).
 * `db`: a transaction client, so the notification is saved with the change it is about.
 */
export async function notify(db, clinicId, userIds, { kind, title, body = '', path = null, taskId = null }, actorId = null) {
  const ids = [...new Set(userIds.filter((id) => id && id !== actorId))];
  for (const id of ids) {
    await db.query(
      'INSERT INTO clinic_notifications (clinic_id, user_id, kind, title, body, path, task_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [clinicId, id, kind, title.slice(0, 200), body.slice(0, 500), path, taskId],
    );
  }
  return ids.length;
}

const PER_PAGE = 30;
const json = (r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, path: r.path, read: !!r.read_at, at: r.created_at });
/** GET /notifications/all?page=&show=unread: every notification of the person, newest first, 30 a page. */
export async function notificationPage(clinic, user, q = {}) {
  const page = Math.max(1, Math.min(1000, Math.trunc(Number(q.page)) || 1));
  const only = q.show === 'unread' ? 'AND read_at IS NULL' : '';
  const { rows } = await query(
    `SELECT id, kind, title, body, path, read_at, created_at FROM clinic_notifications WHERE clinic_id = $1 AND user_id = $2 ${only}
      ORDER BY created_at DESC, id LIMIT ${PER_PAGE + 1} OFFSET $3`,
    [clinic.id, user.id, (page - 1) * PER_PAGE],
  );
  const n = (await query('SELECT count(*)::int AS all, count(*) FILTER (WHERE read_at IS NULL)::int AS unread FROM clinic_notifications WHERE clinic_id = $1 AND user_id = $2', [clinic.id, user.id])).rows[0];
  return { page, more: rows.length > PER_PAGE, counts: n, items: rows.slice(0, PER_PAGE).map(json) };
}

/** The person's last 30 notifications and how many are unread. Read ones older than 30 days are left out. */
export async function notificationsFor(clinic, user) {
  const { rows } = await query(
    `SELECT id, kind, title, body, path, read_at, created_at FROM clinic_notifications
      WHERE clinic_id = $1 AND user_id = $2 AND (read_at IS NULL OR created_at > now() - interval '30 days')
      ORDER BY created_at DESC LIMIT 30`,
    [clinic.id, user.id],
  );
  const unread = (await query('SELECT count(*)::int AS n FROM clinic_notifications WHERE clinic_id = $1 AND user_id = $2 AND read_at IS NULL', [clinic.id, user.id])).rows[0].n;
  return { unread, items: rows.map(json) };
}

/** Marks some (`ids`) or all of the person's notifications read. */
export async function markRead(clinic, user, body) {
  const v = parse(z.object({ ids: z.array(z.string().uuid()).max(100).optional(), all: z.boolean().default(false) }), body ?? {});
  const { rowCount } = await query(
    `UPDATE clinic_notifications SET read_at = now() WHERE clinic_id = $1 AND user_id = $2 AND read_at IS NULL ${v.all ? '' : 'AND id = ANY($3)'}`,
    v.all ? [clinic.id, user.id] : [clinic.id, user.id, v.ids ?? []],
  );
  return { marked: rowCount };
}
