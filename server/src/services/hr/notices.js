// Announcements: notices, policies, holidays and news for everyone, one role or one department. A policy can ask each
// reader to confirm they have read it. Holidays themselves are the clinic's (Clinic setup, Hours); here they are told.
import { query, tx } from '../../db.js';
import { can, missing, textOf } from '../../lib/records.js';
import { notify } from '../notifications.js';
import { roleOptions } from '../roles.js';
import { clinicToday } from '../staff.js';
import { departmentsOf, dropFile, hrFor, keepFile, log, openStored, optionsOf, throwIf } from './kit.js';

const KINDS = { notice: 'Notice', policy: 'Policy', holiday: 'Holiday', news: 'News' };
/** Is a notice (n) for this person (u)? Clinic admins work as managers. */
const FOR = `(n.role_key = '' OR n.role_key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END) AND (n.department_id IS NULL OR n.department_id = u.department_id)`;

/** GET /hr/notices: everyone reads what is for them; whoever posts also sees the rest, with how many have read each. */
export async function noticesPage(ctx) {
  hrFor(ctx);
  const { clinic, user } = ctx;
  const posts = can(user, 'hr.notices');
  const { rows } = await query(
    `SELECT n.id, n.created_by, n.kind, n.title, n.body, n.confirm, n.file->>'fileName' AS file, n.created_at AS at, coalesce(a.display_name, a.name) AS "by", d.name AS department, r.name AS role, x.read_at, x.confirmed_at, (${FOR}) AS mine,
            CASE WHEN $3 THEN (SELECT count(*)::int FROM clinic_users u WHERE u.clinic_id = n.clinic_id AND u.status = 'active' AND u.id IS DISTINCT FROM n.created_by AND ${FOR}) END AS audience,
            CASE WHEN $3 THEN (SELECT count(*)::int FROM hr_notice_reads y JOIN clinic_users u ON u.id = y.clinic_user_id AND u.status = 'active' AND u.id IS DISTINCT FROM n.created_by WHERE y.notice_id = n.id AND ${FOR} AND (NOT n.confirm OR y.confirmed_at IS NOT NULL)) END AS seen
       FROM hr_notices n JOIN clinic_users u ON u.id = $2 LEFT JOIN clinic_users a ON a.id = n.created_by LEFT JOIN clinic_departments d ON d.id = n.department_id
       LEFT JOIN clinic_roles r ON r.clinic_id = n.clinic_id AND r.key = n.role_key AND n.role_key <> '' LEFT JOIN hr_notice_reads x ON x.notice_id = n.id AND x.clinic_user_id = $2
      WHERE n.clinic_id = $1 AND n.removed_at IS NULL AND ($3 OR (${FOR})) ORDER BY n.created_at DESC LIMIT 200`, [clinic.id, user.id, posts]);
  const holidays = (await query(`SELECT to_char(day, 'YYYY-MM-DD') AS date, name, open_from AS "from", open_to AS "to" FROM clinic_holidays WHERE clinic_id = $1 AND day >= $2::date ORDER BY day LIMIT 10`, [clinic.id, clinicToday(clinic)])).rows;
  return {
    notices: rows.map((n) => ({
      id: n.id, kind: n.kind, kindLabel: KINDS[n.kind], title: n.title, body: n.body, confirm: n.confirm, file: n.file, at: n.at, by: n.by, to: [n.role, n.department].filter(Boolean).join(', ') || 'Everyone',
      mine: n.mine, fresh: n.mine && !n.read_at && n.created_by !== user.id, confirmedAt: n.confirmed_at, needsMe: n.mine && n.confirm && !n.confirmed_at, audience: n.audience, seen: n.seen,
    })),
    holidays, canPost: posts, ...(posts ? { kinds: optionsOf(KINDS), roles: (await roleOptions(clinic.id, user)).map((r) => ({ key: r.key, label: r.label })), departments: await departmentsOf(clinic) } : {}),
  };
}

export async function postNotice(ctx, body, file) {
  hrFor(ctx, 'hr.notices', 'announcements');
  const { clinic, user } = ctx;
  const e = {};
  const v = { title: textOf(body?.title, 120, 'title', e, 'Enter a title'), body: textOf(body?.body, 5000, 'body', e, 'Write the announcement') };
  const [kind, role, dept] = [body?.kind, body?.role || '', body?.departmentId || null];
  if (!KINDS[kind]) e.kind = 'Choose one';
  if (role && !(await roleOptions(clinic.id, user)).some((r) => r.key === role)) e.role = 'Choose a role';
  if (dept && !(await departmentsOf(clinic)).some((d) => d.id === dept)) e.departmentId = 'Choose a department';
  throwIf(e);
  const confirm = String(body?.confirm) === 'true';
  const save = (f) => tx(async (t) => {
    const { rows: [n] } = await t.query('INSERT INTO hr_notices (clinic_id, kind, title, body, role_key, department_id, confirm, file, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id', [clinic.id, kind, v.title, v.body, role, dept, confirm, f && JSON.stringify(f), user.id]);
    const to = (await t.query(`SELECT u.id FROM clinic_users u JOIN hr_notices n ON n.id = $1 WHERE u.clinic_id = n.clinic_id AND u.status = 'active' AND ${FOR}`, [n.id])).rows.map((r) => r.id);
    await log(t, ctx, 'notice_posted', null, { title: v.title });
    await notify(t, clinic.id, to, { kind: confirm ? 'notice.confirm' : 'notice', title: v.title, body: confirm ? 'Please read it and confirm.' : v.body, path: 'my-hr?tab=notices' }, user.id);
    return { id: n.id };
  });
  return file ? keepFile(file, save) : save(null);
}
async function mine(ctx, id) {
  const n = (await query(`SELECT n.*, (${FOR}) AS mine FROM hr_notices n JOIN clinic_users u ON u.id = $3 WHERE n.id = $1 AND n.clinic_id = $2 AND n.removed_at IS NULL`, [id, ctx.clinic.id, ctx.user.id])).rows[0];
  if (!n || (!n.mine && !can(ctx.user, 'hr.notices'))) throw missing('announcement');
  return n;
}
/** Read (opening the page), or confirmed as read. */
export async function readNotice(ctx, id, body) {
  hrFor(ctx);
  const n = await mine(ctx, id);
  if (!n.mine) return { ok: true };
  await query(`INSERT INTO hr_notice_reads (notice_id, clinic_user_id, confirmed_at) VALUES ($1, $2, CASE WHEN $3 THEN now() END)
    ON CONFLICT (notice_id, clinic_user_id) DO UPDATE SET confirmed_at = coalesce(hr_notice_reads.confirmed_at, EXCLUDED.confirmed_at)`, [n.id, ctx.user.id, n.confirm && body?.confirm === true]);
  return { ok: true };
}
export async function whoRead(ctx, id) {
  hrFor(ctx, 'hr.notices', 'announcements');
  const n = await mine(ctx, id);
  const { rows } = await query(
    `SELECT coalesce(u.display_name, u.name) AS name, x.read_at AS "readAt", x.confirmed_at AS "confirmedAt" FROM hr_notices n JOIN clinic_users u ON u.clinic_id = n.clinic_id AND u.status = 'active' AND u.id IS DISTINCT FROM n.created_by AND ${FOR}
       LEFT JOIN hr_notice_reads x ON x.notice_id = n.id AND x.clinic_user_id = u.id WHERE n.id = $1 ORDER BY x.confirmed_at IS NOT NULL, x.read_at IS NOT NULL, lower(u.name)`, [n.id]);
  return { title: n.title, confirm: n.confirm, people: rows };
}
export async function removeNotice(ctx, id) {
  hrFor(ctx, 'hr.notices', 'announcements');
  const n = await mine(ctx, id);
  await query('UPDATE hr_notices SET removed_at = now(), file = NULL WHERE id = $1', [n.id]);
  dropFile(n.file);
  await log({ query }, ctx, 'notice_removed', null, { title: n.title });
  return { ok: true };
}
export async function openNoticeFile(ctx, id) {
  hrFor(ctx);
  return openStored((await mine(ctx, id)).file);
}
/** Announcements this person hasn't read, or has yet to confirm. */
export const noticesWaiting = async (clinic, user) => (await query(
  `SELECT count(*)::int AS n FROM hr_notices n JOIN clinic_users u ON u.id = $2 LEFT JOIN hr_notice_reads x ON x.notice_id = n.id AND x.clinic_user_id = u.id
    WHERE n.clinic_id = $1 AND n.removed_at IS NULL AND n.created_by IS DISTINCT FROM u.id AND ${FOR} AND (x.read_at IS NULL OR (n.confirm AND x.confirmed_at IS NULL)) AND n.created_at >= u.created_at`, [clinic.id, user.id])).rows[0].n;
