// In-app notifications for clinic staff: saved with the change they are about, shown under Alerts in the top bar and
// on the Notifications page, and signalled to open screens the moment they are saved (live.js). Who hears of what is
// decided in notifyEvents.js; here each person's role and own preferences are applied.
import { z } from 'zod';
import { query } from '../db.js';
import { PERSON_SETTINGS, personSettings } from '../lib/clinicRoles.js';
import { CATEGORIES, LEVELS, categoriesFor, isCategory, kindOf, levelOf, wants } from '../lib/notificationKinds.js';
import { parse, validationError } from '../lib/http.js';

/**
 * Adds one notification per person who may see its category and wants it. The person who caused it is left out: nobody
 * is told about their own action. Returns how many were added.
 * `db`: a transaction client, so the notification is saved with the change it is about.
 * `broadcast`: sent to everyone in a role rather than to these people themselves; then "important only" and "my
 * department" apply, by `practitionerId`, whose patient it is about (to them it is always personal).
 * `once`: a key that is added at most once per person (for daily checks).
 */
export async function notify(db, clinicId, userIds, { kind, title, body = '', path = null, taskId = null, priority = null, broadcast = false, practitionerId = null, once = null }, actorId = null) {
  const ids = [...new Set(userIds.filter((id) => id && id !== actorId))];
  if (!ids.length) return 0;
  const { category, priority: usual } = kindOf(kind);
  const level = priority ?? usual;
  const people = (await db.query(
    `SELECT u.id, u.role, u.is_practitioner, u.department_id, u.notify_prefs, ${PERSON_SETTINGS} FROM clinic_users u WHERE u.clinic_id = $1 AND u.id = ANY($2) AND u.status <> 'disabled'`,
    [clinicId, ids],
  )).rows;
  const departmentId = practitionerId && broadcast ? (await db.query('SELECT department_id FROM clinic_users WHERE id = $1', [practitionerId])).rows[0]?.department_id : null;
  let added = 0;
  for (const p of people) {
    if (!categoriesFor(personSettings(p)).includes(category)) continue;
    if (!wants(p, { category, priority: level, personal: !broadcast || p.id === practitionerId, departmentId })) continue;
    added += (await db.query(
      `INSERT INTO clinic_notifications (clinic_id, user_id, kind, title, body, path, task_id, priority, category, dedupe_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [clinicId, p.id, kind, title.slice(0, 200), body.slice(0, 500), path, taskId, level, category, once],
    )).rowCount;
  }
  return added;
}

const PER_PAGE = 30;
const FIELDS = 'id, kind, category, priority, title, body, path, read_at, created_at';
const json = (r) => ({ id: r.id, kind: r.kind, category: r.category, priority: r.priority, title: r.title, body: r.body, path: r.path, read: !!r.read_at, at: r.created_at });
/** Only what the person's role covers now: after a change of role, older ones of a part they no longer see stay hidden. */
const MINE = 'clinic_id = $1 AND user_id = $2 AND category = ANY($3)';
const mine = (clinic, user) => [clinic.id, user.id, categoriesFor(user.permissions)];

/** GET /notifications/all?page=&show=unread&category=: every notification of the person, newest first, 30 a page. */
export async function notificationPage(clinic, user, q = {}) {
  const page = Math.max(1, Math.min(1000, Math.trunc(Number(q.page)) || 1));
  const only = q.show === 'unread' ? 'AND read_at IS NULL' : '';
  const category = isCategory(q.category) ? q.category : null;
  const params = mine(clinic, user);
  const { rows } = await query(
    `SELECT ${FIELDS} FROM clinic_notifications WHERE ${MINE} ${only} AND ($5::text IS NULL OR category = $5)
      ORDER BY created_at DESC, id LIMIT ${PER_PAGE + 1} OFFSET $4`,
    [...params, (page - 1) * PER_PAGE, category],
  );
  const n = (await query(`SELECT count(*)::int AS all, count(*) FILTER (WHERE read_at IS NULL)::int AS unread FROM clinic_notifications WHERE ${MINE} AND ($4::text IS NULL OR category = $4)`, [...params, category])).rows[0];
  return {
    page, more: rows.length > PER_PAGE, counts: n, items: rows.slice(0, PER_PAGE).map(json),
    categories: CATEGORIES.filter((c) => params[2].includes(c.key)).map(({ key, label }) => ({ key, label })),
  };
}

/** The person's last 30 notifications and how many are unread. Read ones older than 30 days are left out. */
export async function notificationsFor(clinic, user) {
  const params = mine(clinic, user);
  const { rows } = await query(
    `SELECT ${FIELDS} FROM clinic_notifications WHERE ${MINE} AND (read_at IS NULL OR created_at > now() - interval '30 days')
      ORDER BY created_at DESC, id LIMIT 30`,
    params,
  );
  const unread = (await query(`SELECT count(*)::int AS n FROM clinic_notifications WHERE ${MINE} AND read_at IS NULL`, params)).rows[0].n;
  const prefs = (await query('SELECT notify_prefs FROM clinic_users WHERE id = $1', [user.id])).rows[0]?.notify_prefs;
  return { unread, items: rows.map(json), popups: prefs?.popups !== false };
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

// ---------------------------------------------------------------- what each person wants
/** GET /notifications/settings: the categories their role covers, with how much of each they get. */
export async function notificationSettings(clinic, user) {
  const p = (await query(
    'SELECT u.role, u.notify_prefs, d.name AS department FROM clinic_users u LEFT JOIN clinic_departments d ON d.id = u.department_id WHERE u.id = $1 AND u.clinic_id = $2',
    [user.id, clinic.id],
  )).rows[0];
  const may = categoriesFor(user.permissions);
  return {
    categories: p ? CATEGORIES.filter((c) => may.includes(c.key)).map(({ key, label, hint }) => ({ key, label, hint, level: levelOf(p.role, p.notify_prefs, key) })) : [],
    department: p?.department ?? null, onlyDepartment: p?.notify_prefs?.department === true, popups: p?.notify_prefs?.popups !== false,
  };
}

/** PUT /notifications/settings { categories: { key: level }, onlyDepartment, popups }: what is sent is changed, the rest stays. */
export async function saveNotificationSettings(clinic, user, body) {
  const v = parse(z.object({ categories: z.record(z.string(), z.string()).default({}), onlyDepartment: z.boolean().optional(), popups: z.boolean().optional() }), body ?? {});
  const may = categoriesFor(user.permissions);
  for (const [k, level] of Object.entries(v.categories)) {
    if (!may.includes(k) || !LEVELS.includes(level)) throw validationError({ [`categories.${k}`]: 'Choose one of the options' });
  }
  await query(
    `UPDATE clinic_users SET notify_prefs = notify_prefs || $3::jsonb || jsonb_build_object('categories', coalesce(notify_prefs->'categories', '{}') || $4::jsonb) WHERE id = $1 AND clinic_id = $2`,
    [user.id, clinic.id, JSON.stringify({ ...(v.onlyDepartment === undefined ? {} : { department: v.onlyDepartment }), ...(v.popups === undefined ? {} : { popups: v.popups }) }), JSON.stringify(v.categories)],
  );
  return notificationSettings(clinic, user);
}
