// In-app notifications for clinic staff: a task given to them, changed, reassigned, cancelled, coming due, overdue or
// done, and changes to a recurring schedule. Shown under Alerts in the top bar; each leads to the task.
import { z } from 'zod';
import { query } from '../db.js';
import { parse } from '../lib/http.js';
import { addDays } from '../lib/zonedTime.js';
import { clinicNow } from './availability.js';
import { whoMay } from './ownScope.js';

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

/**
 * What a patient did online that the desk could miss: a booking, move or cancellation for today or tomorrow. Later ones
 * wait under "New online bookings" on Today. Told: whoever manages that practitioner's appointments.
 * `what`: 'booked' | 'moved' | 'cancelled'.
 */
export async function notifyOnlineChange(t, appointmentId, what) {
  const a = (await t.query(
    `SELECT a.clinic_id, a.practitioner_id, a.starts_at, o.starts_at AS old_at, coalesce(a.service_label, s.name) AS service, coalesce(p.name, 'A patient') AS patient,
            coalesce(u.display_name, u.name) AS practitioner, c.timezone
       FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinics c ON c.id = a.clinic_id JOIN clinic_users u ON u.id = a.practitioner_id
       LEFT JOIN patients p ON p.id = a.patient_id LEFT JOIN appointments o ON o.id = a.rescheduled_from WHERE a.id = $1`,
    [appointmentId],
  )).rows[0];
  if (!a) return;
  const timeZone = a.timezone || 'UTC';
  const dateOf = (at) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
  const say = (at) => new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(at));
  const until = addDays(clinicNow({ timezone: timeZone }).date, 1);
  if (![a.starts_at, what === 'moved' && a.old_at].filter(Boolean).some((at) => dateOf(at) <= until)) return;
  await notify(t, a.clinic_id, await whoMay(t, a.clinic_id, 'appointments.manage', [a.practitioner_id]), {
    kind: `online.${what}`,
    title: { booked: `${a.patient} booked online`, moved: `${a.patient} moved their booking`, cancelled: `${a.patient} cancelled` }[what],
    body: `${a.service} with ${a.practitioner}, ${what === 'moved' && a.old_at ? `${say(a.old_at)}, now ${say(a.starts_at)}` : say(a.starts_at)}`,
    path: `calendar?date=${dateOf(a.starts_at)}`,
  });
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
