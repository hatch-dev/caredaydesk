// Clinic app (A01): which clinic a request is for, and who of its staff is signed in.
// Every clinic route is under /api/clinic/:slug. A session belongs to one clinic: it is never accepted for another.
import { config, cookiePath } from '../config.js';
import { query } from '../db.js';
import { sha256 } from '../lib/crypto.js';
import { HttpError } from '../lib/http.js';
import { ROLE_LABELS, effectiveSettings, granted, roleKeyOf } from '../lib/clinicRoles.js';

export { ROLE_LABELS };

export const CLINIC_SESSION_COOKIE = 'cdd_clinic';

export const clinicCookieOptions = () => ({
  httpOnly: true,
  sameSite: 'strict',
  secure: config.isProd,
  path: cookiePath,
});

/** Loads the clinic named in the URL into req.clinic. Unknown workspaces are a 404. */
export async function loadClinic(req, _res, next) {
  const slug = String(req.params.slug ?? '').toLowerCase();
  const clinic = /^[a-z0-9-]{3,40}$/.test(slug) ? (await query('SELECT * FROM clinics WHERE slug = $1', [slug])).rows[0] : null;
  if (!clinic) throw new HttpError(404, 'CLINIC_NOT_FOUND', "This clinic workspace doesn't exist. Check the address.");
  req.clinic = clinic;
  next();
}

/** Minutes idle before a session ends: the clinic's choice (A05), else the default. */
export const idleMinutesOf = (clinic) => clinic?.settings?.security?.idleMinutes ?? config.clinicSessionIdleMinutes;

/** The session for this clinic from the cookie: null, { expired: true } or the session row with the user. */
export async function loadClinicSession(req) {
  const token = req.cookies?.[CLINIC_SESSION_COOKIE];
  if (!token) return null;
  const s = (
    await query(
      `SELECT s.*, u.name, u.email, u.role, u.status AS user_status, u.is_practitioner, u.practitioner_type,
              r.name AS role_name, r.settings AS role_settings,
              -- For the menu: do they lead a team, and is there anyone besides them whose tasks they track?
              EXISTS (SELECT 1 FROM clinic_teams t WHERE t.lead_id = u.id) AS leads_team,
              (EXISTS (SELECT 1 FROM clinic_teams t JOIN clinic_team_members m ON m.team_id = t.id WHERE t.lead_id = u.id AND m.member_id <> u.id)
                OR (u.is_practitioner AND EXISTS (SELECT 1 FROM clinic_users n WHERE n.clinic_id = u.clinic_id AND n.role = 'nurse' AND NOT n.is_practitioner
                      AND n.status <> 'disabled' AND (cardinality(n.assists) = 0 OR u.id = ANY(n.assists))))) AS has_team,
              EXISTS (SELECT 1 FROM clinic_users o WHERE o.clinic_id = u.clinic_id AND o.id <> u.id AND o.status <> 'disabled' AND o.department_id = u.department_id) AS has_department
         FROM clinic_sessions s JOIN clinic_users u ON u.id = s.clinic_user_id
         LEFT JOIN clinic_roles r ON r.clinic_id = u.clinic_id AND r.key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END
        WHERE s.token_hash = $1`,
      [sha256(token)],
    )
  ).rows[0];
  // A session from another clinic's workspace is not a session here.
  if (!s || s.clinic_id !== req.clinic.id) return null;
  const now = Date.now();
  const idle = s.stage === 'active' && now - new Date(s.last_seen_at).getTime() > idleMinutesOf(req.clinic) * 60_000;
  if (s.user_status !== 'active' || new Date(s.expires_at).getTime() < now || idle) {
    await query('DELETE FROM clinic_sessions WHERE id = $1', [s.id]);
    return { expired: true };
  }
  return s;
}

/**
 * The signed-in person for the app. `permissions` are their role's settings (see lib/clinicRoles.js); they are read on
 * every request, so a role change or a permission change applies at the person's next action.
 */
export const publicClinicUser = (s) => {
  const permissions = effectiveSettings(roleKeyOf(s.role), s.role_settings);
  const manages = granted(permissions['setup.manage']);
  const tasks = permissions['tasks.assign'];
  return {
    id: s.clinic_user_id, name: s.name, email: s.email, role: s.role,
    roleLabel: s.role === 'admin' ? ROLE_LABELS.admin : s.role_name ?? ROLE_LABELS[s.role] ?? s.role,
    isPractitioner: s.is_practitioner, practitionerType: s.practitioner_type, permissions,
    canManageSetup: manages, canManageStaff: manages,
    // Tasks: leads a team (may edit it); has someone besides themselves to give tasks to and track.
    leadsTeam: granted(tasks) && !!s.leads_team,
    tracksTeam: tasks === 'all' || (tasks === 'department' && (!!s.has_department || !!s.has_team)) || (granted(tasks) && !!s.has_team),
  };
};

function requireClinicStage(stage) {
  return async (req, _res, next) => {
    const s = await loadClinicSession(req);
    if (!s || s.expired || s.stage !== stage) {
      throw new HttpError(
        401,
        s?.expired ? 'SESSION_EXPIRED' : 'UNAUTHENTICATED',
        s?.expired ? `You were signed out after ${idleMinutesOf(req.clinic)} minutes idle. Sign in again.` : 'Sign in to continue.',
      );
    }
    req.clinicSession = s;
    req.clinicUser = publicClinicUser(s);
    if (stage === 'active') await query('UPDATE clinic_sessions SET last_seen_at = now() WHERE id = $1', [s.id]);
    next();
  };
}

export const requireClinicUser = requireClinicStage('active');
export const requireClinicPendingMfa = requireClinicStage('mfa_pending');
export const requireClinicPendingSetup = requireClinicStage('mfa_setup');

/** Changing the clinic's setup: roles with "Clinic setup, staff and roles". Suspended clinics are read-only. */
export function requireSetupRole(req, _res, next) {
  if (!req.clinicUser?.canManageSetup) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include the clinic setup. Ask the owner or a manager.');
  if (req.clinic.status === 'suspended') throw new HttpError(403, 'SUSPENDED', 'This workspace is suspended and read-only. Contact CareDayDesk support.');
  next();
}

/** Staff & roles: roles with "Clinic setup, staff and roles". Suspended clinics are read-only. */
export function requireStaffRole(req, _res, next) {
  if (!req.clinicUser?.canManageStaff) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include Staff & roles. Ask the owner or a manager.');
  if (req.method !== 'GET' && req.clinic.status === 'suspended') {
    throw new HttpError(403, 'SUSPENDED', 'This workspace is suspended and read-only. Contact CareDayDesk support.');
  }
  next();
}
