// Notifications in the patient portal (the bell, /my/notifications): what the clinic did that the patient would want to
// know. They come on top of the WhatsApp, SMS and email messages, and say no more than those do.
import { z } from 'zod';
import { query } from '../db.js';
import { PATIENT_GROUPS } from '../lib/notificationKinds.js';
import { parse } from '../lib/http.js';

/**
 * Adds one for the account the patient belongs to; nothing for a patient without one. About a family member, it
 * starts with their name. `priority` 'high' arrives even when the group is turned off (moved, cancelled, your turn).
 */
export async function notifyPatient(db, clinicId, patientId, { kind, category, title, body = '', path = '/my', priority = 'normal' }) {
  if (!patientId) return 0;
  const p = (await db.query(
    'SELECT p.account_id, p.name, p.relation, a.notify_off FROM patients p JOIN patient_accounts a ON a.id = p.account_id WHERE p.id = $1 AND p.removed_at IS NULL', [patientId],
  )).rows[0];
  if (!p || (priority === 'normal' && p.notify_off.includes(category))) return 0;
  const text = [p.relation && p.relation !== 'self' ? `For ${p.name}` : '', body].filter(Boolean).join(' · ');
  return (await db.query(
    'INSERT INTO patient_notifications (account_id, patient_id, clinic_id, kind, category, priority, title, body, path) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
    [p.account_id, patientId, clinicId, kind, category, priority, title.slice(0, 200), text.slice(0, 500), path],
  )).rowCount;
}

const PER_PAGE = 30;
/** GET /portal/notifications?page=. */
export async function patientNotifications(account, q = {}) {
  const page = Math.max(1, Math.min(1000, Math.trunc(Number(q.page)) || 1));
  const { rows } = await query(
    `SELECT n.*, c.display_name AS clinic FROM patient_notifications n JOIN clinics c ON c.id = n.clinic_id WHERE n.account_id = $1 ORDER BY n.created_at DESC, n.id LIMIT ${PER_PAGE + 1} OFFSET $2`,
    [account.id, (page - 1) * PER_PAGE],
  );
  const unread = (await query('SELECT count(*)::int AS n FROM patient_notifications WHERE account_id = $1 AND read_at IS NULL', [account.id])).rows[0].n;
  return {
    page, more: rows.length > PER_PAGE, unread,
    items: rows.slice(0, PER_PAGE).map((r) => ({ id: r.id, kind: r.kind, category: r.category, priority: r.priority, title: r.title, body: r.body, path: r.path, clinic: r.clinic, read: !!r.read_at, at: r.created_at })),
    groups: PATIENT_GROUPS.map((g) => ({ ...g, on: !(account.notify_off ?? []).includes(g.key) })),
  };
}

export async function markPatientRead(account, body) {
  const v = parse(z.object({ ids: z.array(z.string().uuid()).max(100).optional(), all: z.boolean().default(false) }), body ?? {});
  const { rowCount } = await query(
    `UPDATE patient_notifications SET read_at = now() WHERE account_id = $1 AND read_at IS NULL ${v.all ? '' : 'AND id = ANY($2)'}`, v.all ? [account.id] : [account.id, v.ids ?? []],
  );
  return { marked: rowCount };
}

/** PUT /portal/notifications/settings { off: [group] }. */
export async function savePatientGroups(account, body) {
  const v = parse(z.object({ off: z.array(z.string()).max(10) }), body ?? {});
  const off = PATIENT_GROUPS.map((g) => g.key).filter((k) => v.off.includes(k));
  await query('UPDATE patient_accounts SET notify_off = $2, updated_at = now() WHERE id = $1', [account.id, off]);
  return { groups: PATIENT_GROUPS.map((g) => ({ ...g, on: !off.includes(g.key) })) };
}
