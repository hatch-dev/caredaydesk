// Roles & permissions (A03.8–A03.10): the clinic's roles, what each may do, custom roles.
//
// Who may change a role: anyone with "Clinic setup, staff and roles", except that
//   - the owner role never changes;
//   - nobody but the owner changes the role they have themselves, or a role that manages the clinic (setup.manage);
//   - nobody but the owner gives more than they have themselves (e.g. a manager without the audit log can't grant it).
import crypto from 'node:crypto';
import { z } from 'zod';
import { pool, tx } from '../db.js';
import { config } from '../config.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import {
  ALWAYS_2FA, PERMISSIONS, PERMISSION_ITEMS, PERMISSION_KEYS, ROLE_LABELS, SYSTEM_ROLE, SYSTEM_ROLES,
  defaultSettings, effectiveSettings, granted, permissionLabel, rank, roleKeyOf, validSetting, valueLabel,
} from '../lib/clinicRoles.js';

const MAX_CUSTOM_ROLES = 20;
const SYSTEM_ORDER = SYSTEM_ROLES.map((r) => r.key);

/** Adds any system role the clinic is missing (clinics made before roles existed, or without the starter roles). */
export async function ensureRoles(clinicId, db = pool) {
  const have = new Set((await db.query('SELECT key FROM clinic_roles WHERE clinic_id = $1', [clinicId])).rows.map((r) => r.key));
  for (const r of SYSTEM_ROLES) {
    if (have.has(r.key)) continue;
    await db.query(
      `INSERT INTO clinic_roles (clinic_id, key, name, description, require_2fa, bookable, is_system)
       VALUES ($1, $2, $3, $4, $5, $6, true) ON CONFLICT DO NOTHING`,
      [clinicId, r.key, r.name, r.description, r.require2fa, r.bookable],
    );
  }
}

/** The clinic's roles, system roles first in their usual order, then custom roles as they were made. */
export async function loadRoles(clinicId, db = pool) {
  await ensureRoles(clinicId, db);
  const { rows } = await db.query('SELECT * FROM clinic_roles WHERE clinic_id = $1 ORDER BY created_at, lower(name)', [clinicId]);
  const order = (r) => (r.is_system && SYSTEM_ORDER.includes(r.key) ? SYSTEM_ORDER.indexOf(r.key) : 100);
  return rows.sort((a, b) => order(a) - order(b));
}

export async function loadRole(clinicId, key, db = pool) {
  await ensureRoles(clinicId, db);
  return (await db.query('SELECT * FROM clinic_roles WHERE clinic_id = $1 AND key = $2', [clinicId, key])).rows[0] ?? null;
}

/** Must people with this role use 2-step sign-in? Owners and managers always; other roles as the clinic set them. */
export async function roleRequires2fa(clinicId, role, db = pool) {
  if (!config.clinicTwoStep) return false;
  const key = roleKeyOf(role);
  if (key === 'owner' || ALWAYS_2FA.includes(key)) return true;
  const row = await loadRole(clinicId, key, db);
  return row ? row.require_2fa : true;
}

const settingsOf = (row) => effectiveSettings(row.key, row.settings);
/** Does the role run the clinic (setup, staff and roles)? Only the owner gives or takes away such roles. */
export const managesClinic = (row) => row.key === 'owner' || granted(settingsOf(row)['setup.manage']);
export const require2faOf = (row) => ALWAYS_2FA.includes(row.key) || row.require_2fa;

/** The name of a person's role: clinic admins keep their own label; custom roles their clinic's name. */
export const roleLabelOf = (userRole, row) => (userRole === 'admin' ? ROLE_LABELS.admin : row?.name ?? ROLE_LABELS[userRole] ?? userRole);

async function peopleCounts(clinicId, db = pool) {
  const { rows } = await db.query(
    `SELECT CASE WHEN role = 'admin' THEN 'manager' ELSE role END AS key, count(*)::int AS n
       FROM clinic_users WHERE clinic_id = $1 AND status <> 'disabled' GROUP BY 1`,
    [clinicId],
  );
  return Object.fromEntries(rows.map((r) => [r.key, r.n]));
}

const isOwner = (viewer) => viewer.role === 'owner';

/** Why the viewer can't change this role, or null. */
function editProblem(row, viewer) {
  if (row.key === 'owner') return 'The owner role always has every permission.';
  if (isOwner(viewer)) return null;
  if (roleKeyOf(viewer.role) === row.key) return 'You can’t change the role you have yourself. Ask the owner.';
  if (managesClinic(row)) return 'Only the owner can change roles that manage the clinic.';
  return null;
}

const roleJson = (row, people = 0, viewer = null) => ({
  key: row.key,
  name: row.name,
  description: row.description ?? '',
  custom: !row.is_system,
  people,
  require2fa: require2faOf(row),
  require2faLocked: ALWAYS_2FA.includes(row.key),
  bookable: row.bookable,
  assists: row.key === 'nurse',
  managesClinic: managesClinic(row),
  ...(viewer ? { editProblem: editProblem(row, viewer) } : {}),
});

/** The roles list (A03.8). */
export async function listRoles(clinic, viewer) {
  const [rows, counts] = [await loadRoles(clinic.id), await peopleCounts(clinic.id)];
  return { roles: rows.map((r) => roleJson(r, counts[r.key] ?? 0, viewer)), canCreate: true };
}

/** Roles a person can be invited with or moved to: every role but the owner's. */
export async function roleOptions(clinicId, viewer) {
  const rows = (await loadRoles(clinicId)).filter((r) => r.key !== 'owner');
  return rows.map((r) => {
    const j = roleJson(r);
    return { ...j, label: r.name, desc: j.description, allowed: isOwner(viewer) || !j.managesClinic };
  });
}

/** One role on the permission editor (A03.9), with the sidebar of all roles. */
export async function roleDetail(clinic, key, viewer) {
  const rows = await loadRoles(clinic.id);
  const row = rows.find((r) => r.key === key);
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'That role doesn’t exist. It may have been deleted.');
  const counts = await peopleCounts(clinic.id);
  const settings = settingsOf(row);
  const defaults = row.is_system ? defaultSettings(row.key) : null;
  return {
    role: {
      ...roleJson(row, counts[row.key] ?? 0, viewer),
      settings,
      defaults,
      changed: defaults ? PERMISSION_KEYS.filter((k) => defaults[k] !== settings[k]) : [],
      updatedAt: row.updated_at,
    },
    roles: rows.map((r) => ({ key: r.key, name: r.name, people: counts[r.key] ?? 0, custom: !r.is_system })),
    groups: PERMISSIONS,
    // The most a non-owner may give, per permission: their own value.
    limits: isOwner(viewer) ? null : viewer.permissions,
  };
}

// ---------------------------------------------------------------- changes
const settingsSchema = z.record(z.string(), z.union([z.string(), z.boolean(), z.number()]));
const nameSchema = z.string({ message: 'Enter a name for the role' }).trim().min(2, 'Enter a name for the role').max(40, 'Use at most 40 characters');
const descSchema = z.string().trim().max(120, 'Use at most 120 characters').default('');

/** The new settings checked: known permissions, allowed values, and within what the viewer has. */
function checkSettings(row, current, body, viewer) {
  const next = { ...current };
  const fields = {};
  for (const [k, v] of Object.entries(body ?? {})) {
    if (!PERMISSION_KEYS.includes(k)) continue;
    if (!validSetting(k, v)) { fields[`settings.${k}`] = 'Choose one of the options'; continue; }
    next[k] = v;
  }
  if (!isOwner(viewer)) {
    for (const k of PERMISSION_KEYS) {
      if (rank(k, next[k]) > rank(k, current[k]) && rank(k, next[k]) > rank(k, viewer.permissions[k])) {
        fields[`settings.${k}`] = `You can’t give more than your own role has (${valueLabel(k, viewer.permissions[k])}).`;
      }
    }
    if (granted(next['setup.manage']) && !granted(current['setup.manage'])) fields['settings.setup.manage'] = 'Only the owner can let a role manage the clinic.';
  }
  if (Object.keys(fields).length) throw validationError(fields, 'Check the highlighted permissions.');
  return next;
}

const changeLines = (before, after) =>
  PERMISSION_KEYS.filter((k) => before[k] !== after[k]).map((k) => `${permissionLabel(k)}: ${valueLabel(k, before[k])} → ${valueLabel(k, after[k])}`);

const logRole = (db, { clinic, user, ip }, action, row, meta = {}) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action, clinicId: clinic.id, targetType: 'clinic_role', targetId: row.id, meta: { role: row.name, ...meta }, ip }, db);

async function editable(clinic, key, viewer, db) {
  const row = (await db.query('SELECT * FROM clinic_roles WHERE clinic_id = $1 AND key = $2 FOR UPDATE', [clinic.id, key])).rows[0];
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'That role doesn’t exist. It may have been deleted.');
  const problem = editProblem(row, viewer);
  if (problem) throw new HttpError(403, 'FORBIDDEN', problem);
  return row;
}

/** Saves the permission editor: settings, 2-step, and for custom roles the name, description and bookable. */
export async function updateRole(ctx, key, body) {
  const { clinic, user } = ctx;
  const v = parse(
    z.object({
      settings: settingsSchema.default({}),
      require2fa: z.boolean().optional(),
      name: nameSchema.optional(),
      // No default here: leaving it out keeps the description.
      description: z.string().trim().max(120, 'Use at most 120 characters').optional(),
      bookable: z.boolean().optional(),
    }),
    body ?? {},
  );
  await ensureRoles(clinic.id);
  const changed = await tx(async (t) => {
    const row = await editable(clinic, key, user, t);
    const before = settingsOf(row);
    const after = checkSettings(row, before, v.settings, user);
    const lines = changeLines(before, after);
    const req2fa = ALWAYS_2FA.includes(row.key) ? true : v.require2fa ?? row.require_2fa;
    if (req2fa !== row.require_2fa) lines.push(`2-step sign-in: ${req2fa ? 'Required' : 'Optional'}`);
    let { name, description, bookable } = row;
    if (!row.is_system) {
      if (v.name !== undefined && v.name !== row.name) {
        await nameFree(t, clinic.id, v.name, row.key);
        lines.push(`Name: ${row.name} → ${v.name}`);
        name = v.name;
      }
      if (v.description !== undefined && v.description !== (row.description ?? '')) {
        lines.push('Description');
        description = v.description || null;
      }
      if (v.bookable !== undefined && v.bookable !== row.bookable) {
        lines.push(`Bookable by patients: ${v.bookable ? 'Yes' : 'No'}`);
        bookable = v.bookable;
      }
    }
    if (!lines.length) return [];
    // System roles store their full settings (empty again after "Reset to default"); custom roles always do.
    await t.query('UPDATE clinic_roles SET settings = $2, require_2fa = $3, name = $4, description = $5, bookable = $6 WHERE id = $1', [
      row.id, JSON.stringify(after), req2fa, name, description, bookable,
    ]);
    await logRole(t, ctx, 'role.updated', { ...row, name }, { changed: lines });
    return lines;
  });
  return { changed, ...(await roleDetail(clinic, key, user)) };
}

/** System roles back to their default permissions and 2-step setting. */
export async function resetRole(ctx, key) {
  const { clinic, user } = ctx;
  await ensureRoles(clinic.id);
  const changed = await tx(async (t) => {
    const row = await editable(clinic, key, user, t);
    if (!row.is_system) throw new HttpError(409, 'CUSTOM', 'Custom roles have no default to go back to.');
    const before = settingsOf(row);
    const after = checkSettings(row, before, defaultSettings(row.key), user);
    const lines = changeLines(before, after);
    const req2fa = SYSTEM_ROLE[row.key].require2fa;
    if (req2fa !== row.require_2fa) lines.push(`2-step sign-in: ${req2fa ? 'Required' : 'Optional'}`);
    if (!lines.length) return [];
    await t.query(`UPDATE clinic_roles SET settings = '{}', require_2fa = $2 WHERE id = $1`, [row.id, req2fa]);
    await logRole(t, ctx, 'role.reset', row, { changed: lines });
    return lines;
  });
  return { changed, ...(await roleDetail(clinic, key, user)) };
}

async function nameFree(db, clinicId, name, exceptKey = null) {
  const clash = (await db.query('SELECT key FROM clinic_roles WHERE clinic_id = $1 AND lower(name) = lower($2) AND key IS DISTINCT FROM $3', [clinicId, name, exceptKey])).rows[0];
  if (clash || name.toLowerCase() === 'owner' || name.toLowerCase() === ROLE_LABELS.admin.toLowerCase()) {
    throw validationError({ name: 'A role with this name already exists. Choose another name.' });
  }
}

/** A custom role (A03.10), copying the permissions of another role. */
export async function createRole(ctx, body) {
  const { clinic, user } = ctx;
  const v = parse(
    z.object({
      name: nameSchema,
      description: descSchema,
      copyFrom: z.string({ message: 'Choose a role to copy' }).min(1, 'Choose a role to copy'),
      require2fa: z.boolean().default(true),
      bookable: z.boolean().default(false),
    }),
    body ?? {},
  );
  if (v.copyFrom === 'owner') throw validationError({ copyFrom: 'Custom roles can’t include ownership. Copy another role.' });
  await ensureRoles(clinic.id);
  const key = await tx(async (t) => {
    await t.query('SELECT 1 FROM clinics WHERE id = $1 FOR UPDATE', [clinic.id]);
    const source = (await t.query('SELECT * FROM clinic_roles WHERE clinic_id = $1 AND key = $2', [clinic.id, v.copyFrom])).rows[0];
    if (!source) throw validationError({ copyFrom: 'Choose a role to copy' });
    const custom = (await t.query('SELECT count(*)::int AS n FROM clinic_roles WHERE clinic_id = $1 AND NOT is_system', [clinic.id])).rows[0].n;
    if (custom >= MAX_CUSTOM_ROLES) throw validationError({ name: `A clinic can have up to ${MAX_CUSTOM_ROLES} custom roles. Delete one you don’t use.` });
    await nameFree(t, clinic.id, v.name);
    const settings = settingsOf(source);
    if (!isOwner(user)) {
      if (granted(settings['setup.manage'])) throw validationError({ copyFrom: 'Only the owner can create roles that manage the clinic. Copy another role.' });
      const over = PERMISSION_ITEMS.find((i) => rank(i.key, settings[i.key]) > rank(i.key, user.permissions[i.key]));
      if (over) throw validationError({ copyFrom: `${source.name} can do more than your own role (${over.label}). Copy another role.` });
    }
    const k = `c_${crypto.randomBytes(5).toString('hex')}`;
    const row = (
      await t.query(
        `INSERT INTO clinic_roles (clinic_id, key, name, description, settings, require_2fa, bookable, is_system)
         VALUES ($1, $2, $3, $4, $5, $6, $7, false) RETURNING *`,
        [clinic.id, k, v.name, v.description || null, JSON.stringify(settings), v.require2fa, v.bookable],
      )
    ).rows[0];
    await logRole(t, ctx, 'role.created', row, { copiedFrom: source.name });
    return k;
  });
  return { key };
}

/** Custom roles nobody has (even deactivated people) can be deleted. */
export async function deleteRole(ctx, key) {
  const { clinic, user } = ctx;
  await tx(async (t) => {
    const row = await editable(clinic, key, user, t);
    if (row.is_system) throw new HttpError(409, 'SYSTEM', 'System roles can’t be deleted. Change their permissions instead.');
    const n = (await t.query('SELECT count(*)::int AS n FROM clinic_users WHERE clinic_id = $1 AND role = $2', [clinic.id, key])).rows[0].n;
    if (n) throw new HttpError(409, 'IN_USE', `${n === 1 ? '1 person has' : `${n} people have`} this role (deactivated people too). Give them another role first.`);
    await t.query('DELETE FROM clinic_roles WHERE id = $1', [row.id]);
    await logRole(t, ctx, 'role.deleted', row);
  });
  return { ok: true };
}

