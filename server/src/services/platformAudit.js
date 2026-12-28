// The platform admin's audit log: what CareDayDesk's own team did (sign-ins, clinics created, changed, suspended or
// deleted, plans and limits, invites, support access) and the owner's side of invites and support access. Never what
// a clinic does with its patients: a clinic's own entries are in its Audit & data page.
import { query } from '../db.js';
import { addDays, localParts, zonedInstant } from '../lib/zonedTime.js';
import { sharedChange, sharedLabel } from './auditLabels.js';

// Actions only this log shows; the rest are named in auditLabels.js.
const LABELS = {
  'auth.sign_in': 'Admin signed in', 'auth.sign_out': 'Admin signed out', 'auth.failed': 'Admin sign-in failed', 'auth.locked': 'Admin sign-in locked',
  'auth.mfa_enrolled': '2-step sign-in set up', 'auth.mfa_failed': 'Wrong 2-step code', 'auth.mfa_too_many_attempts': 'Too many wrong codes',
  'auth.mfa_reset': '2-step sign-in reset', 'auth.password_reset_requested': 'Password reset requested', 'auth.password_reset': 'Password reset',
  'clinic_draft.started': 'Clinic setup started', 'clinic_draft.discarded': 'Clinic setup discarded', 'clinic.deleted': 'Clinic deleted',
};
const METHOD = { password_only: 'Password only (2-step switched off)', totp: '2-step code', backup_code: 'Backup code' };

const TYPES = {
  sign_in: 'Admin sign-ins', clinics: 'Clinics', plans: 'Plans and limits', invites: 'Invites', support: 'Support access',
};
// First match wins.
const TYPE_PREFIX = [
  ['auth.', 'sign_in'], ['clinic.plan_', 'plans'], ['clinic.trial_', 'plans'], ['clinic.modules_', 'plans'], ['clinic.invite_', 'invites'],
  ['clinic.activity_', 'support'], ['support_access.', 'support'],
];
const typeOf = (action) => TYPE_PREFIX.find(([p]) => action.startsWith(p))?.[1] ?? 'clinics';
const TYPE_SQL = `(CASE ${TYPE_PREFIX.map(([p, t]) => `WHEN starts_with(l.action, '${p}') THEN '${t}'`).join(' ')} ELSE 'clinics' END)`;

// The entries of this log. Keep it the same as the index audit_log_platform (migration 051).
const PLATFORM_SQL = `(l.actor_type = 'admin'
    OR l.action IN ('auth.failed', 'auth.locked', 'auth.mfa_reset', 'support_access.allowed', 'support_access.declined', 'support_access.ended', 'clinic_auth.two_step_reset')
    OR (l.action = 'clinic.invite_accepted' AND l.meta->>'role' = 'owner'))`;
// The password step of a sign-in is followed by the sign-in itself, or by the wrong code.
const LEFT_OUT = `l.action <> 'auth.password_ok'`;

const PERIODS = { today: 0, '7d': 6, '30d': 29, '90d': 89, '365d': 364 };
const PAGE = 50;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (v) => DAY.test(v ?? '') && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const isUuid = (id) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(id ?? ''));

function zoneOf(tz) {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return tz || 'UTC';
  } catch {
    return 'UTC';
  }
}

function detailsOf(r) {
  const m = r.meta ?? {};
  const a = r.action;
  if (a === 'auth.sign_in') return METHOD[m.method] ?? '';
  if (a === 'auth.failed' || a === 'auth.locked') return m.email ? `Email entered: ${m.email}` : '';
  if (a === 'auth.mfa_reset') return m.via === 'cli' ? 'On the server' : '';
  // Only owners are in this log: no need to say the role each time.
  if (a === 'clinic.invite_sent' || a === 'clinic.invite_accepted') return sharedChange(a, { ...m, role: null });
  if (a === 'clinic.deleted') return m.slug ? `Workspace: ${m.slug}` : '';
  // An action this file doesn't know shows its name only, never its raw details.
  return sharedChange(a, m) ?? '';
}

const whoOf = (r) => {
  if (r.actor_type === 'admin') return r.admin_name ?? 'Former admin';
  if (r.actor_type === 'clinic_user') return r.user_name ? `${r.user_name} (clinic owner)` : 'Clinic owner';
  return r.action === 'auth.failed' || r.action === 'auth.locked' ? 'Not signed in' : 'System';
};

/** One page, newest first (`before`: the last id of the previous page). Days are counted in the admin's time zone. */
export async function platformTrail(q = {}) {
  const tz = zoneOf(q.tz);
  const today = localParts(new Date(), tz).date;
  const custom = q.period === 'custom' && realDay(q.from) && realDay(q.to) && q.from <= q.to;
  const period = custom ? 'custom' : Object.hasOwn(PERIODS, q.period ?? '') ? q.period : '30d';
  const from = custom ? q.from : addDays(today, -PERIODS[period]);
  const to = custom ? q.to : today;

  const params = [zonedInstant(from, '00:00', tz), zonedInstant(addDays(to, 1), '00:00', tz)];
  const where = [PLATFORM_SQL, LEFT_OUT, 'l.created_at >= $1', 'l.created_at < $2'];
  const add = (value, sql) => { params.push(value); where.push(sql(`$${params.length}`)); };
  if (isUuid(q.clinic)) add(q.clinic, (p) => `l.clinic_id = ${p}`);
  if (isUuid(q.admin)) add(q.admin, (p) => `(l.actor_type = 'admin' AND l.actor_id = ${p})`);
  if (Object.hasOwn(TYPES, q.type ?? '')) add(q.type, (p) => `${TYPE_SQL} = ${p}`);
  if (/^\d{1,18}$/.test(q.before ?? '')) add(q.before, (p) => `l.id < ${p}`);

  const [{ rows }, clinics, admins] = await Promise.all([
    query(
      `SELECT l.id, l.created_at, l.action, l.actor_type, l.meta, l.ip, l.clinic_id, l.target_type,
              a.name AS admin_name, coalesce(u.display_name, u.name) AS user_name,
              -- A deleted clinic's entries stay without the link; its name is in the entry of the deletion.
              coalesce(c.display_name,
                       CASE WHEN l.action IN ('clinic.deleted', 'clinic_draft.started') THEN l.meta->>'name' END,
                       CASE WHEN l.clinic_id IS NULL AND l.target_type = 'clinic' THEN
                         (SELECT d.meta->>'name' FROM audit_log d WHERE d.target_type = 'clinic' AND d.target_id = l.target_id AND d.action = 'clinic.deleted' LIMIT 1) END) AS clinic
         FROM audit_log l
         LEFT JOIN clinics c ON c.id = l.clinic_id
         LEFT JOIN admins a ON l.actor_type = 'admin' AND a.id = l.actor_id
         LEFT JOIN clinic_users u ON l.actor_type = 'clinic_user' AND u.id = l.actor_id
        WHERE ${where.join(' AND ')}
        ORDER BY l.id DESC LIMIT ${PAGE + 1}`,
      params,
    ),
    query('SELECT id, display_name AS name FROM clinics ORDER BY lower(display_name)'),
    query('SELECT id, name FROM admins ORDER BY lower(name)'),
  ]);
  return {
    period, from, to,
    rows: rows.slice(0, PAGE).map((r) => ({
      id: String(r.id), at: r.created_at, action: r.action, type: typeOf(r.action),
      label: LABELS[r.action] ?? sharedLabel(r.action, r.actor_type) ?? r.action,
      who: whoOf(r), clinicId: r.clinic_id,
      clinic: r.clinic ?? (/^(clinic|support_access|clinic_auth)\./.test(r.action) ? 'Deleted clinic' : ''),
      details: detailsOf(r), ip: (r.ip ?? '').replace(/^::ffff:/, ''),
    })),
    more: rows.length > PAGE,
    options: { clinics: clinics.rows, admins: admins.rows, types: Object.entries(TYPES).map(([key, label]) => ({ key, label })) },
  };
}
