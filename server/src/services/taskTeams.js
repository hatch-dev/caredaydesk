// Teams, departments and who covers whom, for tasks.
//
// A clinic sets up departments (its own names) and teams: a team has a name, an optional department and a lead. A lead
// can be a member of another team, which makes the reporting line: the lead of a team covers its members, and the
// members of every team those members lead, down the line.
//
// The role's "Give and track tasks" permission (tasks.assign) says whom a person covers:
//   own         their teams (and the teams under them); a practitioner also covers the nurses who assist them;
//   department  everyone in their department, and their teams;
//   all         everyone on the staff;
//   none        nobody.
// Covering someone means giving them tasks, tracking theirs, and changing, reassigning or cancelling them. Everyone,
// whatever their role, sees and updates the tasks given to them. Roles with "Clinic setup, staff and roles" set up the
// departments, teams, people's departments and job titles, and the task categories.
import { z } from 'zod';
import { query, tx } from '../db.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { effectiveSettings, granted, roleKeyOf } from '../lib/clinicRoles.js';

export const scopeOf = (user) => user.permissions?.['tasks.assign'] ?? 'none';
export const mayGiveTasks = (user) => granted(scopeOf(user));
export const coversEveryone = (user) => scopeOf(user) === 'all';
/** Medication tasks: given and changed only by roles that write clinical notes and plans. */
export const mayGiveMedication = (user) => mayGiveTasks(user) && granted(user.permissions?.['clinical.write']);

const ROLE_NAME = `(SELECT name FROM clinic_roles r WHERE r.clinic_id = u.clinic_id AND r.key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END)`;
const ROLE_SETTINGS = `(SELECT settings FROM clinic_roles r WHERE r.clinic_id = u.clinic_id AND r.key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END)`;
/** Who may carry out a medication task: someone whose role writes notes or records vitals. `r`: a row with role and role_settings. */
export const clinicalOf = (r) => {
  const p = r.role === 'owner' ? { 'clinical.write': true } : effectiveSettings(roleKeyOf(r.role), r.role_settings);
  return granted(p['clinical.write']) || granted(p['clinical.vitals']);
};

/** People a lead covers through teams: the members of the teams they lead, and of the teams those members lead, and so on. */
async function teamCovered(db, clinicId, userId) {
  const { rows } = await db.query(
    `WITH RECURSIVE led (team_id, depth) AS (
       SELECT id, 0 FROM clinic_teams WHERE clinic_id = $1 AND lead_id = $2
       UNION
       SELECT t.id, led.depth + 1 FROM led
         JOIN clinic_team_members m ON m.team_id = led.team_id
         JOIN clinic_teams t ON t.lead_id = m.member_id AND t.clinic_id = $1
        WHERE led.depth < 8
     )
     SELECT DISTINCT m.member_id AS id FROM led JOIN clinic_team_members m ON m.team_id = led.team_id`,
    [clinicId, userId],
  );
  return rows.map((r) => r.id);
}

/** Nurses who assist this practitioner (a nurse with nobody ticked assists every practitioner). */
async function assistingNurses(db, clinicId, userId) {
  const { rows } = await db.query(
    `SELECT u.id FROM clinic_users u JOIN clinic_users lead ON lead.id = $2 AND lead.clinic_id = $1 AND lead.is_practitioner
      WHERE u.clinic_id = $1 AND u.role = 'nurse' AND NOT u.is_practitioner AND ($2 = ANY(u.assists) OR cardinality(u.assists) = 0)`,
    [clinicId, userId],
  );
  return rows.map((r) => r.id);
}

/**
 * The ids of the people this person covers (see the top of the file), deactivated people left out, the person included
 * when they may give tasks at all. Returns null for "everyone".
 */
export async function coveredIds(clinic, user, db = { query }) {
  if (!mayGiveTasks(user)) return [];
  if (coversEveryone(user)) return null;
  const ids = new Set([user.id, ...(await teamCovered(db, clinic.id, user.id)), ...(await assistingNurses(db, clinic.id, user.id))]);
  if (scopeOf(user) === 'department') {
    const { rows } = await db.query(
      `SELECT u.id FROM clinic_users u JOIN clinic_users me ON me.id = $2 WHERE u.clinic_id = $1 AND me.department_id IS NOT NULL AND u.department_id = me.department_id`,
      [clinic.id, user.id],
    );
    rows.forEach((r) => ids.add(r.id));
  }
  const { rows } = await db.query(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND status <> 'disabled' AND id = ANY($2)`, [clinic.id, [...ids]]);
  return rows.map((r) => r.id);
}

/** Does this person cover `memberId`? */
export async function covers(clinic, user, memberId, db = { query }) {
  if (!mayGiveTasks(user)) return false;
  const ids = await coveredIds(clinic, user, db);
  return ids === null ? true : ids.includes(memberId);
}

/**
 * The people this person may give a task to, the person first ("Me"), with their role, department, teams, and whether
 * their role may carry out medication tasks.
 */
export async function assignees(clinic, user, db = { query }) {
  if (!mayGiveTasks(user)) return [];
  const ids = await coveredIds(clinic, user, db);
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.status, u.role, u.job_title, u.department_id, d.name AS department, ${ROLE_NAME} AS role_name, ${ROLE_SETTINGS} AS role_settings,
            coalesce((SELECT array_agg(t.id) FROM clinic_team_members m JOIN clinic_teams t ON t.id = m.team_id WHERE m.member_id = u.id), '{}') AS team_ids
       FROM clinic_users u LEFT JOIN clinic_departments d ON d.id = u.department_id
      WHERE u.clinic_id = $1 AND u.status <> 'disabled' ${ids === null ? '' : 'AND u.id = ANY($3)'}
      ORDER BY u.id = $2 DESC, lower(u.name)`,
    ids === null ? [clinic.id, user.id] : [clinic.id, user.id, ids],
  );
  return rows.map((r) => ({
    id: r.id, name: r.name, role: r.role_name ?? '', jobTitle: r.job_title, departmentId: r.department_id, department: r.department,
    teamIds: r.team_ids, me: r.id === user.id, invited: r.status === 'invited', clinical: clinicalOf(r),
  }));
}

/** Whether a person's role lets them carry out medication tasks. */
export async function isClinical(db, clinicId, userId) {
  const r = (await db.query(`SELECT u.role, ${ROLE_SETTINGS} AS role_settings FROM clinic_users u WHERE u.clinic_id = $1 AND u.id = $2`, [clinicId, userId])).rows[0];
  return !!r && clinicalOf(r);
}

// ---------------------------------------------------------------- categories
const DEFAULT_CATEGORIES = [
  { name: 'Medication', medication: true },
  { name: 'Treatment', medication: false },
  { name: 'General', medication: false },
  { name: 'Administrative', medication: false },
];

/** The clinic's task categories, with the four starting ones added the first time they're asked for. */
export async function categoriesOf(clinic, { archived = false } = {}, db = { query }) {
  let { rows } = await db.query(
    `SELECT c.*, d.name AS department FROM clinic_task_categories c LEFT JOIN clinic_departments d ON d.id = c.department_id
      WHERE c.clinic_id = $1 ORDER BY c.archived_at IS NOT NULL, c.created_at, lower(c.name)`,
    [clinic.id],
  );
  if (!rows.length) {
    for (const c of DEFAULT_CATEGORIES) {
      await db.query('INSERT INTO clinic_task_categories (clinic_id, name, is_medication) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [clinic.id, c.name, c.medication]);
    }
    return categoriesOf(clinic, { archived }, db);
  }
  if (!archived) rows = rows.filter((r) => !r.archived_at);
  return rows.map((r) => ({ id: r.id, name: r.name, medication: r.is_medication, departmentId: r.department_id, department: r.department, archived: !!r.archived_at }));
}

const requireSetup = (user) => {
  if (!user.canManageSetup) throw new HttpError(403, 'FORBIDDEN', 'Only roles with “Clinic setup, staff and roles” change this.');
};
const name = (max, msg) => z.string({ message: msg }).trim().min(2, msg).max(max, `Use at most ${max} characters`);

async function checkDepartment(db, clinic, id, fields, key = 'departmentId') {
  if (!id) return null;
  const d = (await db.query('SELECT id, name FROM clinic_departments WHERE clinic_id = $1 AND id = $2', [clinic.id, id])).rows[0];
  if (!d) fields[key] = 'Choose one of the clinic’s departments';
  return d ?? null;
}

const log = (db, { clinic, user, ip }, action, targetType, targetId, meta) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action, clinicId: clinic.id, targetType, targetId, meta, ip }, db);

export async function saveCategory(ctx, id, body) {
  const { clinic, user } = ctx;
  requireSetup(user);
  const v = parse(z.object({
    name: name(40, 'Name the category'),
    medication: z.boolean().default(false),
    departmentId: z.string().uuid().nullable().default(null),
    archived: z.boolean().default(false),
  }), body);
  return tx(async (t) => {
    const fields = {};
    await checkDepartment(t, clinic, v.departmentId, fields);
    const clash = (await t.query('SELECT id FROM clinic_task_categories WHERE clinic_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3', [clinic.id, v.name, id])).rows[0];
    if (clash) fields.name = 'There’s already a category with this name';
    if (Object.keys(fields).length) throw validationError(fields);
    let row;
    if (id) {
      row = (await t.query(
        `UPDATE clinic_task_categories SET name = $3, is_medication = $4, department_id = $5, archived_at = CASE WHEN $6 THEN coalesce(archived_at, now()) END
          WHERE clinic_id = $1 AND id = $2 RETURNING *`,
        [clinic.id, id, v.name, v.medication, v.departmentId, v.archived],
      )).rows[0];
      if (!row) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that category.');
    } else {
      row = (await t.query('INSERT INTO clinic_task_categories (clinic_id, name, is_medication, department_id) VALUES ($1, $2, $3, $4) RETURNING *', [clinic.id, v.name, v.medication, v.departmentId])).rows[0];
    }
    await log(t, ctx, id ? 'task_category.updated' : 'task_category.created', 'task_category', row.id, { name: v.name, medication: v.medication, archived: v.archived });
    return { category: { id: row.id, name: row.name, medication: row.is_medication, departmentId: row.department_id, archived: !!row.archived_at } };
  });
}

// ---------------------------------------------------------------- departments
export async function saveDepartment(ctx, id, body) {
  const { clinic, user } = ctx;
  requireSetup(user);
  const v = parse(z.object({ name: name(60, 'Name the department') }), body);
  return tx(async (t) => {
    const clash = (await t.query('SELECT id FROM clinic_departments WHERE clinic_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3', [clinic.id, v.name, id])).rows[0];
    if (clash) throw validationError({ name: 'There’s already a department with this name' });
    const row = id
      ? (await t.query('UPDATE clinic_departments SET name = $3 WHERE clinic_id = $1 AND id = $2 RETURNING *', [clinic.id, id, v.name])).rows[0]
      : (await t.query('INSERT INTO clinic_departments (clinic_id, name) VALUES ($1, $2) RETURNING *', [clinic.id, v.name])).rows[0];
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that department.');
    await log(t, ctx, id ? 'department.updated' : 'department.created', 'department', row.id, { name: v.name });
    return { department: { id: row.id, name: row.name } };
  });
}

/** Removes a department: its people, teams and categories keep working without one. */
export async function removeDepartment(ctx, id) {
  const { clinic, user } = ctx;
  requireSetup(user);
  return tx(async (t) => {
    const row = (await t.query('DELETE FROM clinic_departments WHERE clinic_id = $1 AND id = $2 RETURNING name', [clinic.id, id])).rows[0];
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that department.');
    await log(t, ctx, 'department.removed', 'department', id, { name: row.name });
    return { removed: true };
  });
}

/** A person's department and job title ("Senior nurse"). */
export async function savePerson(ctx, id, body) {
  const { clinic, user } = ctx;
  requireSetup(user);
  const v = parse(z.object({
    departmentId: z.string().uuid().nullable().default(null),
    jobTitle: z.string().trim().max(60, 'Use at most 60 characters').default(''),
  }), body);
  return tx(async (t) => {
    const fields = {};
    const dept = await checkDepartment(t, clinic, v.departmentId, fields);
    if (Object.keys(fields).length) throw validationError(fields);
    const before = (await t.query('SELECT name, department_id, job_title FROM clinic_users WHERE clinic_id = $1 AND id = $2 FOR UPDATE', [clinic.id, id])).rows[0];
    if (!before) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that person.');
    const changed = [];
    if (before.department_id !== v.departmentId) changed.push('Department');
    if (before.job_title !== v.jobTitle) changed.push('Job title');
    if (!changed.length) return { changed };
    await t.query('UPDATE clinic_users SET department_id = $3, job_title = $4 WHERE clinic_id = $1 AND id = $2', [clinic.id, id, v.departmentId, v.jobTitle]);
    await log(t, ctx, 'staff.team_details', 'clinic_user', id, { name: before.name, changed, department: dept?.name ?? null, jobTitle: v.jobTitle });
    return { changed };
  });
}

// ---------------------------------------------------------------- teams
/**
 * The Teams page. Setup roles see and change every team; a lead sees the teams they lead and may change who is on
 * them, and anyone who gives tasks may start a team of their own.
 */
export async function teamsPage(clinic, user) {
  const setup = user.canManageSetup;
  if (!setup && !mayGiveTasks(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t give tasks, so it has no team.');
  const teams = (await query(
    `SELECT t.*, d.name AS department, l.name AS lead_name, l.status AS lead_status
       FROM clinic_teams t JOIN clinic_users l ON l.id = t.lead_id LEFT JOIN clinic_departments d ON d.id = t.department_id
      WHERE t.clinic_id = $1 ${setup ? '' : 'AND t.lead_id = $2'}
      ORDER BY d.name NULLS LAST, lower(t.name)`,
    setup ? [clinic.id] : [clinic.id, user.id],
  )).rows;
  const members = teams.length ? (await query(
    `SELECT m.team_id, u.id, u.name, u.status, u.job_title, ${ROLE_NAME} AS role_name FROM clinic_team_members m JOIN clinic_users u ON u.id = m.member_id
      WHERE m.team_id = ANY($1) ORDER BY lower(u.name)`,
    [teams.map((t) => t.id)],
  )).rows : [];
  const people = (await query(
    `SELECT u.id, u.name, u.status, u.job_title, u.department_id, ${ROLE_NAME} AS role_name, u.is_practitioner, u.role, u.assists
       FROM clinic_users u WHERE u.clinic_id = $1 AND u.status <> 'disabled' ORDER BY lower(u.name)`,
    [clinic.id],
  )).rows;
  const departments = (await query(
    `SELECT d.id, d.name, (SELECT count(*) FROM clinic_users u WHERE u.department_id = d.id AND u.status <> 'disabled')::int AS people
       FROM clinic_departments d WHERE d.clinic_id = $1 ORDER BY lower(d.name)`,
    [clinic.id],
  )).rows;
  const assisting = user.isPractitioner
    ? people.filter((p) => p.role === 'nurse' && !p.is_practitioner && (p.assists.includes(user.id) || !p.assists.length)).map((p) => ({ id: p.id, name: p.name }))
    : [];
  return {
    canManage: setup,
    canStart: mayGiveTasks(user),
    me: user.id,
    teams: teams.map((t) => ({
      id: t.id, name: t.name, departmentId: t.department_id, department: t.department,
      lead: { id: t.lead_id, name: t.lead_name, invited: t.lead_status === 'invited', disabled: t.lead_status === 'disabled' },
      members: members.filter((m) => m.team_id === t.id).map((m) => ({ id: m.id, name: m.name, role: m.role_name ?? '', jobTitle: m.job_title, disabled: m.status === 'disabled' })),
      mine: t.lead_id === user.id,
    })),
    // Nurses who assist the viewer: on their team through their staff profile.
    assisting,
    departments,
    people: people.map((p) => ({ id: p.id, name: p.name, role: p.role_name ?? '', jobTitle: p.job_title, departmentId: p.department_id, invited: p.status === 'invited' })),
    categories: setup ? await categoriesOf(clinic, { archived: true }) : [],
  };
}

const teamSchema = z.object({
  name: name(60, 'Name the team'),
  departmentId: z.string().uuid().nullable().default(null),
  leadId: z.string().uuid('Choose who leads it').nullable().default(null),
  members: z.array(z.string().uuid()).max(200).default([]),
});

/** Creates or changes a team. Leads who aren't setup roles change only the name and people of their own teams. */
export async function saveTeam(ctx, id, body) {
  const { clinic, user } = ctx;
  const setup = user.canManageSetup;
  if (!setup && !mayGiveTasks(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t give tasks, so it has no team.');
  const v = parse(teamSchema, body);
  return tx(async (t) => {
    const before = id ? (await t.query('SELECT * FROM clinic_teams WHERE clinic_id = $1 AND id = $2 FOR UPDATE', [clinic.id, id])).rows[0] : null;
    if (id && !before) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that team. It may have been removed.');
    if (!setup && before && before.lead_id !== user.id) throw new HttpError(403, 'FORBIDDEN', 'Only the team’s lead or a setup role changes this team.');
    const leadId = setup ? v.leadId ?? before?.lead_id ?? user.id : before?.lead_id ?? user.id;
    const departmentId = setup ? v.departmentId : before ? before.department_id : (await t.query('SELECT department_id FROM clinic_users WHERE id = $1', [user.id])).rows[0].department_id;
    const fields = {};
    await checkDepartment(t, clinic, departmentId, fields);
    const lead = (await t.query(`SELECT id, name FROM clinic_users WHERE clinic_id = $1 AND id = $2 AND status <> 'disabled'`, [clinic.id, leadId])).rows[0];
    if (!lead) fields.leadId = 'Choose someone on the staff';
    const memberIds = [...new Set(v.members)].filter((m) => m !== leadId);
    const valid = (await t.query(`SELECT id, name FROM clinic_users WHERE clinic_id = $1 AND status <> 'disabled' AND id = ANY($2)`, [clinic.id, memberIds])).rows;
    if (valid.length !== memberIds.length) fields.members = 'Choose people on this clinic’s staff. Reload the page if the list changed.';
    const clash = (await t.query('SELECT id FROM clinic_teams WHERE clinic_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3', [clinic.id, v.name, id])).rows[0];
    if (clash) fields.name = 'There’s already a team with this name';
    if (Object.keys(fields).length) throw validationError(fields);

    let team;
    const changed = [];
    if (before) {
      team = (await t.query('UPDATE clinic_teams SET name = $2, department_id = $3, lead_id = $4, updated_at = now() WHERE id = $1 RETURNING *', [id, v.name, departmentId, leadId])).rows[0];
      if (before.name !== v.name) changed.push(`Renamed to ${v.name}`);
      if (before.lead_id !== leadId) changed.push(`Lead: ${lead.name}`);
      if (before.department_id !== departmentId) changed.push('Department');
    } else {
      team = (await t.query('INSERT INTO clinic_teams (clinic_id, name, department_id, lead_id) VALUES ($1, $2, $3, $4) RETURNING *', [clinic.id, v.name, departmentId, leadId])).rows[0];
    }
    const had = (await t.query('SELECT m.member_id AS id, u.name FROM clinic_team_members m JOIN clinic_users u ON u.id = m.member_id WHERE m.team_id = $1', [team.id])).rows;
    const hadIds = new Set(had.map((r) => r.id));
    const want = new Set(memberIds);
    const added = valid.filter((r) => !hadIds.has(r.id));
    const removed = had.filter((r) => !want.has(r.id));
    if (removed.length) await t.query('DELETE FROM clinic_team_members WHERE team_id = $1 AND member_id = ANY($2)', [team.id, removed.map((r) => r.id)]);
    for (const r of added) await t.query('INSERT INTO clinic_team_members (clinic_id, team_id, member_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [clinic.id, team.id, r.id]);
    changed.push(...added.map((r) => `Added ${r.name}`), ...removed.map((r) => `Removed ${r.name}`));
    if (before && !changed.length) return { team: { id: team.id }, changed };
    await log(t, ctx, before ? 'team.updated' : 'team.created', 'team', team.id, { name: v.name, lead: lead.name, changed });
    return { team: { id: team.id }, changed };
  });
}

export async function removeTeam(ctx, id) {
  const { clinic, user } = ctx;
  return tx(async (t) => {
    const team = (await t.query('SELECT * FROM clinic_teams WHERE clinic_id = $1 AND id = $2 FOR UPDATE', [clinic.id, id])).rows[0];
    if (!team) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that team. It may have been removed.');
    if (!user.canManageSetup && team.lead_id !== user.id) throw new HttpError(403, 'FORBIDDEN', 'Only the team’s lead or a setup role removes this team.');
    await t.query('DELETE FROM clinic_teams WHERE id = $1', [id]);
    await log(t, ctx, 'team.removed', 'team', id, { name: team.name });
    return { removed: true };
  });
}

/** The teams and departments for the task filters: setup roles and "To anyone" roles see all; others the ones they lead or belong to. */
export async function filterLists(clinic, user) {
  const all = user.canManageSetup || coversEveryone(user);
  const teams = (await query(
    `SELECT t.id, t.name, t.department_id FROM clinic_teams t WHERE t.clinic_id = $1
       ${all ? '' : 'AND (t.lead_id = $2 OR EXISTS (SELECT 1 FROM clinic_team_members m WHERE m.team_id = t.id AND m.member_id = $2))'}
      ORDER BY lower(t.name)`,
    all ? [clinic.id] : [clinic.id, user.id],
  )).rows;
  const departments = (await query('SELECT id, name FROM clinic_departments WHERE clinic_id = $1 ORDER BY lower(name)', [clinic.id])).rows;
  return { teams: teams.map((t) => ({ id: t.id, name: t.name, departmentId: t.department_id })), departments };
}
