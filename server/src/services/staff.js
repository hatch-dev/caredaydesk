// Staff & roles in the clinic app: the staff list, inviting staff (with a practitioner profile or the practitioners a
// nurse assists), changing roles, deactivating, and each practitioner's leave and changed hours.
// Plan limits: practitioners take a practitioner seat; everyone else except the owner takes a staff login.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import { SPECIALTIES, specialtyInfo } from '../catalog.js';
import { pool, query, tx } from '../db.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { accessGroups, accessLines, granted, personSettings, roleKeyOf } from '../lib/clinicRoles.js';
import { decrypt } from '../lib/crypto.js';
import { config, uploadUrl } from '../config.js';
import { verifyTotp } from '../lib/totp.js';
import { loadRole, managesClinic, require2faOf, roleLabelOf, roleOptions } from './roles.js';
import { checkOwnerMobile } from './clinicSetup.js';
import { refuseStaffMobile, staffMobileTaken, staffWithMobile } from './contacts.js';
import { sendOwnerInvite } from './invites.js';
import { sendClinicPasswordReset } from './clinicPasswordReset.js';
import { DAYS, DAY_LABEL, TIME, minutes } from './clinicWorkspace.js';
import { UPLOADS_DIR } from '../routes/drafts.js';
import { assertNoUpcoming } from './affected.js';
import { assertNoTasks, handOver, openTasksOf } from './taskHandover.js';
import { attendanceOn, countedOf, endOpen } from './attendance.js';
import { OFFERED } from '../lib/offered.js';
import { can, moduleOn } from '../lib/records.js';

const SPECIALTY = Object.fromEntries(SPECIALTIES.map((s) => [s.key, s]));
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const text = (max, msg) => z.string({ message: msg }).trim().max(max, `Use at most ${max} characters`);
const PHONE_CHARS = /^\+[0-9 ()-]+$/;

const logStaff = (db, { clinic, user, ip }, action, target, meta = {}) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action, clinicId: clinic.id, targetType: 'clinic_user', targetId: target.id, meta: { name: target.name, ...meta }, ip }, db);

/** The person's role as the roles service sees it (from the clinic_roles columns of STAFF_SELECT). */
const roleRowOf = (u) => ({ key: roleKeyOf(u.role), name: u.role_name, settings: u.role_settings ?? {}, require_2fa: u.role_require_2fa ?? true });
const roleLabel = (u) => roleLabelOf(u.role, u.role_name ? { name: u.role_name } : null);

const notFound = () => new HttpError(404, 'NOT_FOUND', "That person isn't on this clinic's staff.");

/** "Chrome on Windows" from a browser's user agent. */
export function deviceOf(ua = '') {
  if (!ua) return null;
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'A browser';
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : null;
  return os ? `${browser} on ${os}` : browser;
}

/** Today's date in the clinic's time zone, as YYYY-MM-DD. */
/** A practitioner's specialties, main one first (older rows have only the main one). */
export const specialtiesOf = (u) => (u.specialties?.length ? u.specialties : u.specialty ? [u.specialty] : []);
/** "Dentist", or "Dentist, Physiotherapist" for more than one specialty. */
export const practitionerLabelOf = (u) => specialtiesOf(u).map((k) => specialtyInfo(k).practitioner).filter(Boolean).join(', ') || u.practitioner_type;

export const clinicToday = (clinic) => new Intl.DateTimeFormat('en-CA', { timeZone: clinic.timezone || 'UTC' }).format(new Date());

// ---------------------------------------------------------------- seats
/** Practitioner seats and staff logins: used and included in the plan. */
export async function seatUsage(clinicId, db = pool) {
  const { rows: [r] } = await db.query(
    `SELECT s.practitioner_seats AS seats, s.staff_logins_included AS logins,
            (SELECT count(*)::int FROM clinic_users u WHERE u.clinic_id = $1 AND u.is_practitioner AND u.status <> 'disabled') AS practitioners,
            (SELECT count(*)::int FROM clinic_users u WHERE u.clinic_id = $1 AND NOT u.is_practitioner AND u.role <> 'owner' AND u.status <> 'disabled') AS staff
       FROM clinic_subscriptions s WHERE s.clinic_id = $1`,
    [clinicId],
  );
  // Without seat limits (SEAT_LIMITS off) there's no total: nothing to run out of.
  const total = (n) => (config.seatLimits ? n ?? 0 : null);
  return { practitioners: { used: r?.practitioners ?? 0, total: total(r?.seats) }, staffLogins: { used: r?.staff ?? 0, total: total(r?.logins) } };
}

/** The message when one more practitioner (or staff login) doesn't fit the plan, else null. */
function seatProblem(usage, isPractitioner) {
  if (isPractitioner) {
    const { used, total } = usage.practitioners;
    return total != null && used >= total ? `All ${plural(total, 'practitioner seat')} on your plan are in use. Deactivate a practitioner, or ask CareDayDesk to add seats.` : null;
  }
  const { used, total } = usage.staffLogins;
  if (total == null || used < total) return null;
  return total === 0
    ? 'Your plan has no staff logins besides practitioners. Ask CareDayDesk to change the plan.'
    : `Your plan includes ${plural(total, 'staff login')} (besides practitioners) and ${total === 1 ? 'it is' : 'all are'} in use. Deactivate someone, or ask CareDayDesk to change the plan.`;
}

/** Locks the clinic's subscription row so two invites can't both take the last seat. */
async function checkSeat(t, clinicId, isPractitioner, field = 'role') {
  await t.query('SELECT 1 FROM clinic_subscriptions WHERE clinic_id = $1 FOR UPDATE', [clinicId]);
  const problem = seatProblem(await seatUsage(clinicId, t), isPractitioner);
  if (problem) throw validationError({ [field]: problem }, problem);
}

// ---------------------------------------------------------------- the staff list
const STAFF_SELECT = `
  SELECT u.*, i.created_at AS invite_sent_at, i.expires_at AS invite_expires_at,
         r.name AS role_name, r.settings AS role_settings, r.require_2fa AS role_require_2fa, r.is_system AS role_system
    FROM clinic_users u
    LEFT JOIN clinic_roles r ON r.clinic_id = u.clinic_id AND r.key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END
    LEFT JOIN LATERAL (
      SELECT created_at, expires_at FROM clinic_invites
       WHERE clinic_user_id = u.id AND accepted_at IS NULL AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1
    ) i ON true`;

const staffJson = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  mobile: u.mobile,
  role: u.role,
  roleLabel: roleLabel(u),
  customRole: u.role_system === false,
  status: u.status,
  twoStep: u.totp_enabled,
  lastLoginAt: u.last_login_at,
  isPractitioner: u.is_practitioner,
  specialty: u.specialty,
  specialties: specialtiesOf(u),
  practitionerLabel: practitionerLabelOf(u),
  photoUrl: u.photo_path ? uploadUrl(u.photo_path) : null,
  deactivatedAt: u.deactivated_at,
  deactivationReason: u.deactivation_reason ?? null,
  invite: u.status === 'invited' && u.invite_sent_at
    ? { sentAt: u.invite_sent_at, expiresAt: u.invite_expires_at, expired: new Date(u.invite_expires_at) < new Date() }
    : null,
});

export async function listStaff(clinicId) {
  const { rows } = await query(
    `${STAFF_SELECT} WHERE u.clinic_id = $1
      ORDER BY u.role = 'owner' DESC, CASE u.status WHEN 'active' THEN 0 WHEN 'invited' THEN 1 ELSE 2 END, lower(u.name)`,
    [clinicId],
  );
  return rows.map(staffJson);
}

async function loadStaff(clinicId, id, db = pool) {
  const u = (await db.query(`${STAFF_SELECT} WHERE u.id = $1 AND u.clinic_id = $2`, [id, clinicId])).rows[0];
  if (!u) throw notFound();
  return u;
}

// ---------------------------------------------------------------- invite: step 1, the person and their role
const detailsSchema = z.object({
  name: text(100, 'Enter their full name').min(2, 'Enter their full name'),
  email: z.string({ message: 'Enter their work email' }).trim().toLowerCase().email('Enter their work email').max(254),
  mobile: z.string({ message: 'Enter their mobile number' }).trim().min(1, 'Enter their mobile number').max(30),
  mobileCountry: z.string().optional(),
  role: z.string({ message: 'Choose a role' }).trim().min(1, 'Choose a role'),
});

/** Why this email can't be invited to the clinic, or null. Clinic staff sign in by email, so it must be unique. */
async function emailProblem(clinic, email) {
  const { rows } = await query('SELECT name, clinic_id, status FROM clinic_users WHERE lower(email) = $1', [email]);
  const here = rows.find((r) => r.clinic_id === clinic.id);
  if (here?.status === 'disabled') return `${here.name} used this email and is deactivated. Reactivate them from their profile instead.`;
  if (here) return `${here.name} already uses this email here.`;
  if (rows.some((r) => r.status !== 'disabled')) return 'This email already belongs to another clinic workspace. Use a different email.';
  if ((await query('SELECT 1 FROM admins WHERE lower(email) = $1', [email])).rowCount) return 'This email belongs to a CareDayDesk admin. Use a different email.';
  return null;
}

/**
 * Step 1 of the invite: name, email, mobile and role, the email free and a seat for the role. Returns the cleaned values
 * with `roleInfo` (the role: bookable, label). Only the owner invites people whose role manages the clinic.
 */
export async function checkDetails(clinic, body, viewer) {
  const fields = {};
  let v;
  const r = detailsSchema.safeParse(body ?? {});
  if (r.success) v = r.data;
  else {
    for (const issue of r.error.issues) fields[issue.path.join('.') || '_'] ??= issue.message;
    v = { ...body, email: typeof body?.email === 'string' ? body.email.trim().toLowerCase() : body?.email };
  }
  if (typeof v.mobile === 'string' && v.mobile.trim()) {
    if (!v.mobile.trim().startsWith('+')) fields.mobile ??= 'Include the country code, starting with +';
    else if (!PHONE_CHARS.test(v.mobile.trim())) fields.mobile ??= 'Use digits, spaces, brackets and dashes only';
    else if (!fields.mobile) checkOwnerMobile(v, fields);
    const who = fields.mobile ? null : await staffWithMobile({ query }, clinic.id, v.mobile);
    if (who) fields.mobile = staffMobileTaken(who);
  }
  if (!fields.email && typeof v.email === 'string') {
    const problem = await emailProblem(clinic, v.email);
    if (problem) fields.email = problem;
  }
  let roleInfo = null;
  if (!fields.role) {
    roleInfo = (await roleOptions(clinic.id, viewer)).find((o) => o.key === v.role) ?? null;
    if (v.role === 'owner') fields.role = 'The owner can’t be invited: a clinic has one owner.';
    else if (!roleInfo) fields.role = 'Choose a role';
    else if (!roleInfo.allowed) fields.role = 'Only the owner can invite people whose role manages the clinic.';
    else {
      const problem = seatProblem(await seatUsage(clinic.id), roleInfo.bookable);
      if (problem) fields.role = problem;
    }
  }
  if (Object.keys(fields).length) throw validationError(fields);
  delete v.mobileCountry;
  return { ...v, roleInfo };
}

// ---------------------------------------------------------------- invite: step 2, practitioner profile / who a nurse assists
const profileSchema = z.object({
  displayName: text(100, 'Enter the name patients see').min(2, 'Enter the name patients see'),
  // Their specialties, main one first.
  specialties: z.array(z.string().trim().min(1), { error: 'Choose a specialty' }).min(1, 'Choose a specialty').max(5, 'Up to 5 specialties'),
  qualifications: text(120).default(''),
  registrationNo: text(60, 'Enter the registration number').min(1, 'Enter the registration number'),
  languages: z.array(z.string().trim().min(1).max(30, 'Keep each language under 30 characters')).max(10, 'Up to 10 languages').default([]),
  serviceIds: z.array(z.string().uuid()).max(200).default([]),
  showOnline: z.boolean().default(true),
  choosableByName: z.boolean().default(true),
});

/** A practitioner profile, checked against the clinic's specialties and services. */
async function checkProfile(clinic, body) {
  // "specialty" (just one) is still accepted for "specialties".
  const input = body ?? {};
  const v = parse(profileSchema, input.specialties === undefined && input.specialty ? { ...input, specialties: [input.specialty] } : input);
  const fields = {};
  v.specialties = [...new Set(v.specialties)];
  if (v.specialties.some((s) => !clinic.specialties.includes(s))) fields.specialties = 'Choose the clinic’s specialties';
  v.specialty = v.specialties[0];
  const services = (await query(`SELECT id FROM clinic_services WHERE clinic_id = $1 AND specialty = ANY($2) AND is_active AND kind = 'regular'`, [clinic.id, v.specialties])).rows.map((r) => r.id);
  v.serviceIds = [...new Set(v.serviceIds)];
  if (fields.specialties) { /* the services follow once the specialties are right */ } else if (v.serviceIds.some((id) => !services.includes(id))) fields.serviceIds = 'Choose services of their specialty. Reload the page if the list changed.';
  else if (v.showOnline && !v.serviceIds.length) {
    fields.serviceIds = services.length
      ? 'Tick the services patients can book them for, or take them off the booking page.'
      : 'The clinic has no services in this specialty yet. Add them in Clinic setup, or take them off the booking page for now.';
  }
  if (!v.showOnline) v.choosableByName = false;
  // One of each language, as first written ("English, english" → English).
  v.languages = v.languages.filter((l, i) => v.languages.findIndex((x) => x.toLowerCase() === l.toLowerCase()) === i);
  if (Object.keys(fields).length) throw validationError(fields);
  return v;
}

/** The practitioners a nurse or assistant works with: practitioners of this clinic who aren't deactivated. */
async function checkAssists(clinic, body) {
  const ids = parse(z.object({ assists: z.array(z.string().uuid()).max(100).default([]) }), body ?? {}).assists;
  const unique = [...new Set(ids)];
  const valid = (await query(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND is_practitioner AND status <> 'disabled'`, [clinic.id])).rows.map((r) => r.id);
  if (unique.some((id) => !valid.includes(id))) throw validationError({ assists: 'Choose practitioners of this clinic. Reload the page if the list changed.' });
  return unique;
}

/** What step 2 of the invite needs: the clinic's specialties with their services, and its practitioners. */
export async function inviteForm(clinic, viewer) {
  const services = (await query(`SELECT id, specialty, name, duration_min FROM clinic_services WHERE clinic_id = $1 AND is_active AND kind = 'regular' AND ${OFFERED()} ORDER BY created_at, name`, [clinic.id])).rows;
  const practitioners = (
    await query(`SELECT id, name, specialty, specialties, practitioner_type, status FROM clinic_users WHERE clinic_id = $1 AND is_practitioner AND status <> 'disabled' ORDER BY role = 'owner' DESC, lower(name)`, [clinic.id])
  ).rows;
  return {
    specialties: clinic.specialties.map((key) => ({
      key,
      label: SPECIALTY[key]?.label ?? key,
      practitioner: SPECIALTY[key]?.practitioner ?? key,
      services: services.filter((s) => s.specialty === key).map((s) => ({ id: s.id, name: s.name, durationMin: s.duration_min })),
    })),
    practitioners: practitioners.map((p) => ({ id: p.id, name: p.name, label: practitionerLabelOf(p), status: p.status })),
    seats: await seatUsage(clinic.id),
    roles: await roleOptions(clinic.id, viewer),
  };
}

/** Invites a member of staff: creates them (status "invited") and emails their one-time link. */
export async function inviteStaff(ctx, body) {
  const { clinic, user, ip } = ctx;
  const d = await checkDetails(clinic, body, user);
  // Roles patients can book (Practitioner, or a custom role marked bookable) come with a practitioner profile.
  const isPractitioner = d.roleInfo.bookable;
  const profile = isPractitioner ? await checkProfile(clinic, body?.practitioner) : null;
  const assists = d.role === 'nurse' ? await checkAssists(clinic, body) : [];
  const created = await tx(async (t) => {
    await checkSeat(t, clinic.id, isPractitioner);
    await refuseStaffMobile(t, clinic.id, d.mobile);
    const row = (
      await t.query(
        `INSERT INTO clinic_users (clinic_id, name, email, mobile, role, is_practitioner, practitioner_type, specialty, display_name, qualifications,
                                   registration_no, languages, service_ids, show_online, choosable_by_name, assists, invited_by, specialties)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING *`,
        [
          clinic.id, d.name, d.email, d.mobile || null, d.role, isPractitioner, profile ? specialtyInfo(profile.specialty).practitioner : null,
          profile?.specialty ?? null, profile?.displayName ?? null, profile?.qualifications || null, profile?.registrationNo ?? null,
          profile?.languages ?? [], profile?.serviceIds ?? [], profile?.showOnline ?? true, profile?.choosableByName ?? true, assists, user.id,
          profile?.specialties ?? [],
        ],
      ).catch((err) => {
        if (err.code === '23505') throw validationError({ email: 'Someone here already uses this email.' });
        throw err;
      })
    ).rows[0];
    await logStaff(t, ctx, 'staff.invited', row, { role: d.roleInfo.label });
    return row;
  });
  const sent = await sendOwnerInvite(created.id, null, { ip, byUser: { id: user.id, name: user.name } });
  return { staff: staffJson(await loadStaff(clinic.id, created.id)), invite: inviteJson(sent) };
}

/** What the inviter sees about an invite just sent (A03.3): how it went out, and the link to copy. */
const inviteJson = (sent) => ({ status: sent.status, expiresAt: sent.expiresAt, email: sent.email?.status, sms: sent.sms?.status ?? null, link: sent.link });

/** The link of someone's open invite, to copy and pass on (A03.3). */
export async function inviteLink(clinic, id, user) {
  const u = await loadStaff(clinic.id, id);
  // The link sets the password of the account, so the same people may copy it as may send it.
  if (managesClinic(roleRowOf(u)) && user.role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Only the owner can copy the invite of someone who manages the clinic.');
  if (u.status !== 'invited') throw new HttpError(409, 'NOT_INVITED', u.status === 'active' ? 'They have already joined.' : 'Reactivate them first.');
  const inv = (
    await query(
      `SELECT token_enc, expires_at FROM clinic_invites WHERE clinic_user_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      [u.id],
    )
  ).rows[0];
  if (!inv?.token_enc || new Date(inv.expires_at) < new Date()) {
    throw new HttpError(409, 'NO_OPEN_INVITE', 'There is no open invite to copy. Resend it to make a new link.');
  }
  return { link: `${config.clinicAppUrl}/invite/${decrypt(inv.token_enc)}`, expiresAt: inv.expires_at };
}

// ---------------------------------------------------------------- one person
const sessionsOf = async (userId) =>
  (await query(`SELECT user_agent, last_seen_at FROM clinic_sessions WHERE clinic_user_id = $1 AND stage = 'active' ORDER BY last_seen_at DESC`, [userId])).rows;

/** A practitioner's weekly hours as one line: "Mon–Sat, Wed mornings only" is too much; "Mon–Sat" or "Mon, Wed, Fri". */
function workDays(schedule) {
  if (!schedule) return null;
  const on = DAYS.filter((d) => schedule[d]?.length);
  if (!on.length) return 'No working days';
  const short = (d) => DAY_LABEL[d].slice(0, 3);
  const idx = on.map((d) => DAYS.indexOf(d));
  const consecutive = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  return consecutive && on.length > 2 ? `${short(on[0])}–${short(on[on.length - 1])}` : on.map(short).join(', ');
}

const leaveJson = (l) => ({ id: l.id, startDate: l.start_date, endDate: l.end_date, kind: l.kind, sessions: l.sessions, note: l.note ?? '' });
// Only approved leave counts here; requests still waiting are in leave.js.
const LEAVE_SELECT = `SELECT id, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, kind, sessions, note
                        FROM clinic_staff_leave`;
const LIVE = `status = 'approved'`;

/** Leave and changed hours that haven't ended yet, soonest first. */
export async function upcomingLeave(clinic, userId) {
  const { rows } = await query(`${LEAVE_SELECT} WHERE clinic_user_id = $1 AND ${LIVE} AND end_date >= $2::date ORDER BY start_date`, [userId, clinicToday(clinic)]);
  return rows.map(leaveJson);
}

export async function staffDetail(clinic, id, viewer) {
  const u = await loadStaff(clinic.id, id);
  const sessions = u.status === 'active' ? await sessionsOf(u.id) : [];
  const services = u.service_ids.length
    ? (await query(`SELECT id, name FROM clinic_services WHERE clinic_id = $1 AND id = ANY($2) AND kind = 'regular' ORDER BY created_at, name`, [clinic.id, u.service_ids])).rows
    : [];
  const assists = u.assists.length
    ? (await query('SELECT id, name, status FROM clinic_users WHERE clinic_id = $1 AND id = ANY($2) ORDER BY lower(name)', [clinic.id, u.assists])).rows
    : [];
  const invitedBy = u.invited_by ? (await query('SELECT name FROM clinic_users WHERE id = $1', [u.invited_by])).rows[0]?.name : null;
  const isOwner = u.role === 'owner';
  const isSelf = u.id === viewer.id;
  const perms = personSettings({ ...u, practitioner_settings: (await query("SELECT settings FROM clinic_roles WHERE clinic_id = $1 AND key = 'practitioner'", [clinic.id])).rows[0]?.settings });
  // People whose role manages the clinic are changed by the owner only.
  const ownerOnly = managesClinic(roleRowOf(u)) && viewer.role !== 'owner';
  // HR sees and invites staff; roles, passwords and booking profiles stay with those who manage the clinic.
  const manages = viewer.canManageStaff;
  return {
    staff: {
      ...staffJson(u),
      invitedBy,
      // What their role lets them do, in words.
      access: accessLines(perms),
      accessGroups: accessGroups(perms),
      roleKey: roleKeyOf(u.role),
      twoStepRequired: config.clinicTwoStep && (isOwner || require2faOf(roleRowOf(u))),
      createdAt: u.created_at,
      activatedAt: u.activated_at,
      device: deviceOf(sessions[0]?.user_agent),
      signedInDevices: sessions.length,
      practitioner: u.is_practitioner
        ? {
            displayName: u.display_name || u.name,
            specialty: u.specialty,
            specialties: specialtiesOf(u),
            specialtyLabel: specialtiesOf(u).map((k) => SPECIALTY[k]?.label ?? k).join(', ') || null,
            qualifications: u.qualifications ?? '',
            registrationNo: u.registration_no ?? '',
            languages: u.languages,
            serviceIds: u.service_ids,
            services: services.map((s) => s.name),
            showOnline: u.show_online,
            choosableByName: u.choosable_by_name,
            workDays: workDays(u.weekly_schedule ?? clinic.opening_hours),
            // false: they work the clinic's opening hours until hours of their own are saved.
            hoursSet: !!u.weekly_schedule,
            leave: await upcomingLeave(clinic, u.id),
          }
        : null,
      assists: u.role === 'nurse' ? assists.map((a) => ({ id: a.id, name: a.name, status: a.status })) : null,
      // Attendance (when the clinic keeps it): the hours they are expected, and whether they can be late or absent.
      attendance: attendanceOn(clinic) || moduleOn(clinic, 'hr')
        ? {
            counted: countedOf(u), workDays: workDays((u.is_practitioner ? u.weekly_schedule : u.work_hours) ?? clinic.opening_hours),
            hoursSet: !!(u.is_practitioner ? u.weekly_schedule : u.work_hours), leave: await upcomingLeave(clinic, u.id),
          }
        : null,
    },
    // What the viewer may do to this person (the page shows only these buttons).
    can: {
      changeRole: manages && !isOwner && !isSelf && !ownerOnly && u.status !== 'disabled',
      deactivate: !isOwner && !isSelf && !ownerOnly && u.status !== 'disabled',
      reactivate: u.status === 'disabled' && !ownerOnly,
      auditLog: granted(viewer.permissions?.['audit.view']),
      resendInvite: u.status === 'invited' && !ownerOnly,
      cancelInvite: u.status === 'invited' && !isOwner && !ownerOnly,
      passwordReset: manages && u.status === 'active' && !isSelf && !ownerOnly,
      signOut: manages && u.status === 'active' && !isSelf && !ownerOnly && sessions.length > 0,
      editProfile: manages && u.is_practitioner && u.status !== 'disabled' && (isSelf || !ownerOnly),
      editAssists: manages && u.role === 'nurse' && u.status !== 'disabled',
      attendanceCounted: u.status !== 'disabled' && (viewer.role === 'owner' || (!isSelf && !ownerOnly && !isOwner)),
    },
    ownerOnly,
    deactivationReasons: DEACTIVATION_REASONS,
  };
}

// ---------------------------------------------------------------- changes to one person
function guardOther(u, viewer, what) {
  if (u.role === 'owner') throw new HttpError(409, 'OWNER', `The owner's ${what} can't be changed here.`);
  if (u.id === viewer.id) throw new HttpError(409, 'SELF', `You can't change your own ${what}. Ask another manager or the owner.`);
  if (managesClinic(roleRowOf(u)) && viewer.role !== 'owner') {
    throw new HttpError(403, 'OWNER_ONLY', `Only the owner can change the ${what} of someone who manages the clinic.`);
  }
}

/** Whether someone can be late or absent. The owner decides it for themself and for those who manage the clinic. */
export async function setAttendanceCounted(ctx, id, body) {
  const { clinic, user } = ctx;
  const u = await loadStaff(clinic.id, id);
  if (user.role !== 'owner') guardOther(u, user, 'attendance');
  const v = parse(z.object({ counted: z.boolean({ error: 'Choose yes or no' }) }), body ?? {});
  if (countedOf(u) === v.counted) return { changed: [] };
  const changed = v.counted ? 'Attendance counted' : 'Attendance not counted';
  await tx(async (t) => {
    await t.query('UPDATE clinic_users SET attendance_counted = $2 WHERE id = $1', [u.id, v.counted]);
    await logStaff(t, ctx, 'staff.updated', u, { changed });
  });
  return { changed: [changed] };
}

/** The account and profile of someone who manages the clinic are the owner's (and their own) to change. */
function guardAbove(u, viewer, what) {
  if (u.id !== viewer.id && managesClinic(roleRowOf(u)) && viewer.role !== 'owner') {
    throw new HttpError(403, 'OWNER_ONLY', `Only the owner can ${what} of someone who manages the clinic.`);
  }
}

/** The signed-in person's own authenticator code, to confirm a sensitive change. Each code works once. */
export async function checkOwnCode(t, userId, code) {
  // Counted outside the caller's transaction, which a wrong code undoes.
  const key = `code:${userId}`;
  const tries = (await query(
    `INSERT INTO login_throttle (email, failed_count, updated_at) VALUES ($1, 1, now())
     ON CONFLICT (email) DO UPDATE SET updated_at = CASE WHEN login_throttle.failed_count >= $3 AND login_throttle.updated_at > now() - make_interval(mins => $2) THEN login_throttle.updated_at ELSE now() END,
       failed_count = CASE WHEN login_throttle.updated_at > now() - make_interval(mins => $2) THEN login_throttle.failed_count + 1 ELSE 1 END
     RETURNING failed_count`,
    [key, config.lockMinutes, config.maxMfaFailures],
  )).rows[0].failed_count;
  if (tries > config.maxMfaFailures) throw validationError({ code: `Too many wrong codes. Wait ${config.lockMinutes} minutes, then try again.` });
  const me = (await t.query('SELECT totp_enabled, totp_secret_enc, totp_last_counter FROM clinic_users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
  if (!me?.totp_enabled || !me.totp_secret_enc) throw validationError({ code: 'Turn on 2-step sign-in for your own account first.' });
  const counter = /^\d{6}$/.test(code ?? '') ? verifyTotp(decrypt(me.totp_secret_enc), code, { lastCounter: me.totp_last_counter }) : null;
  if (counter == null) throw validationError({ code: "That code didn't work. Codes change every 30 seconds." });
  await t.query('UPDATE clinic_users SET totp_last_counter = $2 WHERE id = $1', [userId, counter]);
  await t.query('DELETE FROM login_throttle WHERE email = $1', [key]);
}

/** The signed-in person confirms their own change with their code; nothing to enter while 2-step is off on this server. */
export async function confirmOwn(t, userId, code) {
  if (config.clinicTwoStep) await checkOwnCode(t, userId, code);
}

const changeRoleSchema = z.object({
  role: z.string({ message: 'Choose a role' }).trim().min(1, 'Choose a role'),
  specialty: z.string().optional(),
  // Leaving a bookable role: stay bookable (keep the practitioner profile and calendar) or not.
  keepProfile: z.boolean().default(true),
  reason: z.string({ message: 'Say why the role is changing' }).trim().min(3, 'Say why the role is changing').max(200, 'Use at most 200 characters'),
  code: z.string().trim().optional(),
});

/**
 * A new role (A03.6), with the reason for the audit log. Roles that manage the clinic are given or taken away by the
 * owner only, confirmed with the owner's 2-step code.
 */
export async function changeRole(ctx, id, body) {
  const { clinic, user } = ctx;
  const u = await loadStaff(clinic.id, id);
  guardOther(u, user, 'role');
  if (u.status === 'disabled') throw new HttpError(409, 'DEACTIVATED', 'Reactivate them before changing their role.');
  const v = parse(changeRoleSchema, body ?? {});
  if (v.role === 'owner') throw validationError({ role: 'To hand over the clinic, the owner uses Transfer ownership on their own profile.' });
  const next = await loadRole(clinic.id, v.role);
  if (!next) throw validationError({ role: 'Choose a role' });
  if (v.role === u.role) throw validationError({ role: `They already have this role (${roleLabel(u)}).` });
  const toManages = managesClinic(next);
  if (toManages && user.role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Only the owner can give a role that manages the clinic.');
  const needsCode = config.clinicTwoStep && (toManages || managesClinic(roleRowOf(u)));
  if (needsCode && !v.code) throw validationError({ code: 'Enter the 6-digit code from your authenticator app' });

  const toPractitioner = next.bookable || (u.is_practitioner && v.keepProfile);
  const becoming = toPractitioner && !u.is_practitioner;
  const specialty = becoming ? (u.specialty && clinic.specialties.includes(u.specialty) && !v.specialty ? u.specialty : v.specialty) : u.specialty;
  if (becoming && !clinic.specialties.includes(specialty)) throw validationError({ specialty: 'Choose their specialty' });
  // No longer bookable: their upcoming appointments are moved or cancelled first (A03.6).
  if (u.is_practitioner && !toPractitioner) await assertNoUpcoming(clinic, u, 'changing their role');
  await tx(async (t) => {
    if (needsCode) await confirmOwn(t, user.id, v.code);
    if (toPractitioner !== u.is_practitioner) await checkSeat(t, clinic.id, toPractitioner);
    await t.query(
      `UPDATE clinic_users SET role = $2, is_practitioner = $3, specialty = $4, practitioner_type = $5,
              display_name = COALESCE(display_name, CASE WHEN $3 THEN name END),
              service_ids = CASE WHEN $3 AND cardinality(service_ids) = 0
                                 THEN COALESCE((SELECT array_agg(s.id ORDER BY s.created_at) FROM clinic_services s WHERE s.clinic_id = $6 AND s.specialty = $4 AND s.is_active AND s.kind = 'regular'), '{}')
                                 ELSE service_ids END
        WHERE id = $1`,
      [u.id, v.role, toPractitioner, specialty ?? null, becoming ? specialtyInfo(specialty).practitioner : u.practitioner_type, clinic.id],
    );
    // A former practitioner no longer assists anyone's list.
    if (!toPractitioner && u.is_practitioner) await t.query('UPDATE clinic_users SET assists = array_remove(assists, $2) WHERE clinic_id = $1', [clinic.id, u.id]);
    await logStaff(t, ctx, 'staff.role_changed', u, {
      from: roleLabel(u), to: next.name, reason: v.reason,
      ...(u.is_practitioner && !next.bookable ? { practitionerProfile: toPractitioner ? 'kept' : 'removed' } : {}),
      ...(needsCode ? { confirmedWith: '2-step code' } : {}),
    });
  });
  return { changed: [`Role: ${next.name}`] };
}

export async function updateProfile(ctx, id, body) {
  const { clinic } = ctx;
  const u = await loadStaff(clinic.id, id);
  guardAbove(u, ctx.user, 'change the profile');
  if (!u.is_practitioner) throw new HttpError(409, 'NOT_PRACTITIONER', 'Only practitioners have a profile for patients.');
  const p = await checkProfile(clinic, body);
  const before = {
    displayName: u.display_name || u.name, specialties: specialtiesOf(u), qualifications: u.qualifications ?? '', registrationNo: u.registration_no ?? '',
    languages: u.languages, serviceIds: u.service_ids, showOnline: u.show_online, choosableByName: u.choosable_by_name,
  };
  const LABEL = {
    displayName: 'Display name', specialties: 'Specialty', qualifications: 'Qualifications', registrationNo: 'Registration no.', languages: 'Languages',
    serviceIds: 'Services', showOnline: 'Booking page', choosableByName: 'Choose by name',
  };
  const same = (a, b, k) => (k === 'specialties' ? a.join() === b.join() : Array.isArray(a) ? [...a].sort().join() === [...b].sort().join() : a === b);
  const changed = Object.keys(LABEL).filter((k) => !same(before[k], p[k], k)).map((k) => LABEL[k]);
  if (!changed.length) return { changed: [] };
  await tx(async (t) => {
    await t.query(
      `UPDATE clinic_users SET display_name = $2, specialty = $3, practitioner_type = $4, qualifications = $5, registration_no = $6, languages = $7,
              service_ids = $8, show_online = $9, choosable_by_name = $10, specialties = $11 WHERE id = $1`,
      [u.id, p.displayName, p.specialty, specialtyInfo(p.specialty).practitioner, p.qualifications || null, p.registrationNo, p.languages, p.serviceIds, p.showOnline, p.choosableByName, p.specialties],
    );
    await logStaff(t, ctx, 'staff.updated', u, { changed: changed.join(', ') });
  });
  return { changed };
}

export async function updateAssists(ctx, id, body) {
  const { clinic } = ctx;
  const u = await loadStaff(clinic.id, id);
  if (u.role !== 'nurse') throw new HttpError(409, 'NOT_NURSE', 'Only nurses and assistants assist practitioners.');
  const assists = await checkAssists(clinic, body);
  if ([...assists].sort().join() === [...u.assists].sort().join()) return { changed: [] };
  await tx(async (t) => {
    await t.query('UPDATE clinic_users SET assists = $2 WHERE id = $1', [u.id, assists]);
    await logStaff(t, ctx, 'staff.updated', u, { changed: 'Practitioners they assist' });
  });
  return { changed: ['Practitioners they assist'] };
}

export const DEACTIVATION_REASONS = [
  { key: 'left', label: 'Left the clinic' },
  { key: 'leave', label: 'On long leave' },
  { key: 'role', label: 'No longer needs access' },
  { key: 'security', label: 'Security concern' },
  { key: 'other', label: 'Other' },
];
const REASON = Object.fromEntries(DEACTIVATION_REASONS.map((r) => [r.key, r.label]));

/** Someone's open tasks, for whoever may deactivate them. */
export async function staffTasks(ctx, id) {
  const u = await loadStaff(ctx.clinic.id, id);
  guardOther(u, ctx.user, 'access');
  return openTasksOf(ctx, u);
}
export async function handOverTask(ctx, id, taskId, body) {
  const u = await loadStaff(ctx.clinic.id, id);
  guardOther(u, ctx.user, 'access');
  return handOver(ctx, u, taskId, body);
}

/**
 * Deactivates someone (A03.7): signed out at once, their open invite and reset links stop working, their seat is freed
 * and they leave the booking page; their records stay. A security concern also clears their password and 2-step
 * sign-in, so coming back takes a fresh invite.
 */
export async function deactivate(ctx, id, body) {
  const { clinic, user } = ctx;
  const u = await loadStaff(clinic.id, id);
  guardOther(u, user, 'access');
  if (u.status === 'disabled') return { changed: [] };
  const v = parse(
    z.object({
      reason: z.enum(DEACTIVATION_REASONS.map((r) => r.key), { error: 'Choose a reason' }),
      note: z.string().trim().max(200, 'Use at most 200 characters').default(''),
    }),
    body ?? {},
  );
  if (v.reason === 'other' && !v.note) throw validationError({ note: 'Say why they are being deactivated' });
  const security = v.reason === 'security';
  const reason = [REASON[v.reason], v.note].filter(Boolean).join(': ');
  // Every upcoming appointment is moved to someone else or cancelled first (A03.7).
  if (u.is_practitioner) await assertNoUpcoming(clinic, u, 'deactivating them');
  await tx(async (t) => {
    await t.query(`UPDATE clinic_users SET status = 'disabled', deactivated_at = now(), deactivation_reason = $2 WHERE id = $1`, [u.id, reason]);
    // Asked after the change, so a task given to them at the same moment is found too.
    await assertNoTasks(t, clinic, u);
    // Still checked in to work: their day ends here.
    await endOpen(t, u.id);
    if (security) {
      await t.query('UPDATE clinic_users SET password_hash = NULL, totp_enabled = false, totp_secret_enc = NULL, totp_last_counter = NULL WHERE id = $1', [u.id]);
      await t.query('DELETE FROM clinic_user_backup_codes WHERE clinic_user_id = $1', [u.id]);
    }
    await t.query('UPDATE clinic_invites SET revoked_at = now(), token_enc = NULL WHERE clinic_user_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL', [u.id]);
    await t.query('DELETE FROM clinic_sessions WHERE clinic_user_id = $1', [u.id]);
    await t.query('DELETE FROM clinic_trusted_devices WHERE clinic_user_id = $1', [u.id]);
    await t.query('UPDATE clinic_password_resets SET used_at = now() WHERE clinic_user_id = $1 AND used_at IS NULL', [u.id]);
    await logStaff(t, ctx, 'staff.deactivated', u, { role: roleLabel(u), reason, ...(security ? { reset: 'password and 2-step sign-in' } : {}) });
  });
  return { changed: ['Deactivated', ...(security ? ['Password and 2-step sign-in cleared'] : [])] };
}

/**
 * Transfer ownership (A03.11): the owner hands the clinic to an active clinic manager, confirmed with the owner's own
 * 2-step code. The old owner becomes a clinic manager. The new owner must already use 2-step sign-in (owners need it).
 */
export async function transferOwnership(ctx, body) {
  const { clinic, user } = ctx;
  if (user.role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Only the owner can transfer ownership.');
  const toId = String(body?.to ?? '');
  const fields = {};
  const u = /^[0-9a-f-]{36}$/i.test(toId) ? (await query('SELECT * FROM clinic_users WHERE id = $1 AND clinic_id = $2', [toId, clinic.id])).rows[0] : null;
  if (!u || roleKeyOf(u.role) !== 'manager' || u.status !== 'active') fields.to = 'Choose an active clinic manager';
  else if (config.clinicTwoStep && !u.totp_enabled) fields.to = `${u.name} has to turn on 2-step sign-in first: owners need it.`;
  if (config.clinicTwoStep && !body?.code) fields.code = 'Enter the 6-digit code from your authenticator app';
  if (Object.keys(fields).length) throw validationError(fields);
  await tx(async (t) => {
    await confirmOwn(t, user.id, String(body.code ?? '').trim());
    await t.query(`UPDATE clinic_users SET role = 'manager' WHERE id = $1 AND role = 'owner'`, [user.id]);
    await t.query(`UPDATE clinic_users SET role = 'owner' WHERE id = $1`, [u.id]);
    await logStaff(t, ctx, 'staff.ownership_transferred', u, { from: user.name, to: u.name, ...(config.clinicTwoStep ? { confirmedWith: '2-step code' } : {}) });
  });
  return { owner: { id: u.id, name: u.name } };
}

/** Who the owner can hand the clinic to. */
export async function transferCandidates(clinic, user) {
  if (user.role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Only the owner can transfer ownership.');
  const { rows } = await query(`SELECT id, name, email, role, totp_enabled FROM clinic_users WHERE clinic_id = $1 AND status = 'active' AND role IN ('manager', 'admin') ORDER BY lower(name)`, [clinic.id]);
  return { managers: rows.map((r) => ({ id: r.id, name: r.name, email: r.email, twoStep: r.totp_enabled || !config.clinicTwoStep })) };
}

export async function reactivate(ctx, id) {
  const { clinic } = ctx;
  const u = await loadStaff(clinic.id, id);
  if (managesClinic(roleRowOf(u)) && ctx.user.role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Only the owner can reactivate someone who manages the clinic.');
  if (u.status !== 'disabled') return { changed: [] };
  const elsewhere = await query(`SELECT 1 FROM clinic_users WHERE lower(email) = lower($1) AND id <> $2 AND status <> 'disabled'`, [u.email, u.id]);
  if (elsewhere.rowCount) throw new HttpError(409, 'EMAIL_IN_USE', 'Their email now belongs to another clinic workspace, so they can’t be reactivated. Invite them with a different email.');
  // People without a password (never set one, or cleared for a security concern) go back to "invited": resend the link.
  const status = u.password_hash ? 'active' : 'invited';
  await tx(async (t) => {
    await checkSeat(t, clinic.id, u.is_practitioner, '_');
    await t.query('UPDATE clinic_users SET status = $2, deactivated_at = NULL, deactivation_reason = NULL WHERE id = $1', [u.id, status]);
    await logStaff(t, ctx, 'staff.reactivated', u, { role: roleLabel(u) });
  });
  return { changed: ['Reactivated'], status };
}

export async function resendInvite(ctx, id) {
  const { clinic, user, ip } = ctx;
  const u = await loadStaff(clinic.id, id);
  if (u.status !== 'invited') throw new HttpError(409, 'NOT_INVITED', u.status === 'active' ? 'They have already set up their account.' : 'Reactivate them first.');
  if (managesClinic(roleRowOf(u)) && user.role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Only the owner can resend the invite of someone who manages the clinic.');
  const sent = await sendOwnerInvite(u.id, null, { ip, byUser: { id: user.id, name: user.name } });
  return { invite: inviteJson(sent) };
}

/** An invite that was never accepted: the person is removed altogether (their seat is freed). */
export async function cancelInvite(ctx, id) {
  const { clinic } = ctx;
  const u = await loadStaff(clinic.id, id);
  if (u.role === 'owner') throw new HttpError(409, 'OWNER', "The owner's invite can't be cancelled.");
  if (managesClinic(roleRowOf(u)) && ctx.user.role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Only the owner can cancel the invite of someone who manages the clinic.');
  if (u.status !== 'invited') throw new HttpError(409, 'NOT_INVITED', 'Only invites that were never accepted can be cancelled. Deactivate them instead.');
  await tx(async (t) => {
    await t.query(`DELETE FROM clinic_users WHERE id = $1 AND status = 'invited'`, [u.id]);
    await logStaff(t, ctx, 'staff.invite_cancelled', u, { email: u.email });
  });
  return { ok: true };
}

export async function sendPasswordReset(ctx, id) {
  const { clinic, user, ip } = ctx;
  const u = await loadStaff(clinic.id, id);
  if (u.status !== 'active') throw new HttpError(409, 'NOT_ACTIVE', 'They haven’t set up their account yet. Resend the invite instead.');
  guardAbove(u, user, 'reset the password');
  if (u.id === user.id) throw new HttpError(409, 'SELF', 'Use “Forgot password?” on the sign-in page to reset your own password.');
  const result = await sendClinicPasswordReset({ clinic, user: u, by: user, ip });
  return { email: u.email, status: result.status };
}

export async function signOutEverywhere(ctx, id) {
  const { clinic, user } = ctx;
  const u = await loadStaff(clinic.id, id);
  if (u.id === user.id) throw new HttpError(409, 'SELF', 'Use Sign out in the menu to sign yourself out.');
  guardAbove(u, user, 'end the sign-ins');
  const { rowCount } = await query('DELETE FROM clinic_sessions WHERE clinic_user_id = $1', [u.id]);
  await query('DELETE FROM clinic_trusted_devices WHERE clinic_user_id = $1', [u.id]);
  if (rowCount) await logStaff(pool, ctx, 'staff.signed_out', u, { sessions: rowCount });
  return { sessions: rowCount };
}

// ---------------------------------------------------------------- practitioner photo
const PHOTO_DIR = 'photos';
export function sniffPhoto(buf) {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

export async function setPhoto(ctx, id, file) {
  const { clinic } = ctx;
  const u = await loadStaff(clinic.id, id);
  guardAbove(u, ctx.user, 'change the photo');
  if (!u.is_practitioner) throw new HttpError(409, 'NOT_PRACTITIONER', 'Only practitioners have a photo for patients.');
  if (!file) throw new HttpError(400, 'NO_FILE', 'Choose a JPG, PNG or WebP photo.');
  const ext = sniffPhoto(file.buffer);
  if (!ext) throw new HttpError(400, 'BAD_FILE_TYPE', 'The photo must be a JPG, PNG or WebP file.');
  const rel = `${PHOTO_DIR}/${crypto.randomUUID()}.${ext}`;
  fs.mkdirSync(path.join(UPLOADS_DIR, PHOTO_DIR), { recursive: true });
  fs.writeFileSync(path.join(UPLOADS_DIR, rel), file.buffer);
  await tx(async (t) => {
    await t.query('UPDATE clinic_users SET photo_path = $2 WHERE id = $1', [u.id, rel]);
    await logStaff(t, ctx, 'staff.updated', u, { changed: u.photo_path ? 'Photo replaced' : 'Photo added' });
  });
  if (u.photo_path) fs.rm(path.join(UPLOADS_DIR, u.photo_path), { force: true }, () => {});
  return { photoUrl: uploadUrl(rel) };
}

export async function removePhoto(ctx, id) {
  const { clinic } = ctx;
  const u = await loadStaff(clinic.id, id);
  guardAbove(u, ctx.user, 'change the photo');
  if (!u.photo_path) return { photoUrl: null };
  await tx(async (t) => {
    await t.query('UPDATE clinic_users SET photo_path = NULL WHERE id = $1', [u.id]);
    await logStaff(t, ctx, 'staff.updated', u, { changed: 'Photo removed' });
  });
  fs.rm(path.join(UPLOADS_DIR, u.photo_path), { force: true }, () => {});
  return { photoUrl: null };
}

// ---------------------------------------------------------------- leave and changed hours
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s) => DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const dayKeyOf = (iso) => DAYS[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7];
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const fmtDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtRange = (a, b) => (a === b ? fmtDay(a) : `${fmtDay(a)} – ${fmtDay(b)}`);
const MAX_LEAVE_DAYS = 366;

const leaveSchema = z.object({
  startDate: z.string({ message: 'Enter the first date' }).refine(validDate, 'Enter the first date'),
  endDate: z.string({ message: 'Enter the last date' }).refine(validDate, 'Enter the last date'),
  kind: z.enum(['leave', 'hours'], { error: 'Choose leave or changed hours' }),
  sessions: z.array(z.object({ from: z.string(), to: z.string() })).max(3, 'Up to 3 sessions a day').default([]),
  note: text(200).default(''),
});

async function checkLeave(clinic, practitioner, body, exceptId = null) {
  const v = parse(leaveSchema, body ?? {});
  const fields = {};
  const today = clinicToday(clinic);
  if (v.endDate < v.startDate) fields.endDate = 'The last date is before the first';
  else if (v.endDate < today) fields.endDate = 'These dates are in the past';
  // New entries start today or later; an entry already under way keeps its start date.
  else if (!exceptId && v.startDate < today) fields.startDate = 'Start today or later';
  else if ((Date.parse(v.endDate) - Date.parse(v.startDate)) / 86_400_000 + 1 > MAX_LEAVE_DAYS) fields.endDate = 'Up to a year at a time';

  if (v.kind === 'leave') v.sessions = [];
  else {
    const sessions = [];
    for (const s of v.sessions) {
      if (!TIME.test(s.from) || !TIME.test(s.to)) { fields.sessions = 'Enter a start and end time for each session'; break; }
      if (minutes(s.to) <= minutes(s.from)) { fields.sessions = `${s.from}–${s.to} ends before it starts`; break; }
      sessions.push({ from: s.from, to: s.to });
    }
    sessions.sort((a, b) => minutes(a.from) - minutes(b.from));
    for (let i = 1; i < sessions.length && !fields.sessions; i++) {
      if (minutes(sessions[i].from) < minutes(sessions[i - 1].to)) fields.sessions = `${sessions[i - 1].from}–${sessions[i - 1].to} and ${sessions[i].from}–${sessions[i].to} overlap`;
    }
    if (!sessions.length && !fields.sessions) fields.sessions = 'Add the hours they work on these dates, or choose leave';
    // Bookable hours must fit the clinic's opening hours on every open day in the range.
    if (practitioner.is_practitioner && !fields.sessions && !fields.endDate && !fields.startDate) {
      const hours = clinic.opening_hours ?? {};
      let open = 0;
      for (let d = v.startDate; d <= v.endDate && !fields.sessions; d = addDays(d, 1)) {
        const day = hours[dayKeyOf(d)] ?? [];
        if (!day.length) continue;
        open++;
        const out = sessions.find((s) => !day.some((o) => minutes(o.from) <= minutes(s.from) && minutes(s.to) <= minutes(o.to)));
        if (out) fields.sessions = `${out.from}–${out.to} is outside clinic hours on ${fmtDay(d)} (${day.map((o) => `${o.from}–${o.to}`).join(', ')})`;
      }
      if (!open && !fields.sessions) fields.sessions = 'The clinic is closed on these dates';
    }
    v.sessions = sessions;
  }
  if (!Object.keys(fields).length) {
    const clash = (
      await query(
        `${LEAVE_SELECT} WHERE clinic_user_id = $1 AND ${LIVE} AND id IS DISTINCT FROM $2 AND start_date <= $4::date AND end_date >= $3::date ORDER BY start_date LIMIT 1`,
        [practitioner.id, exceptId, v.startDate, v.endDate],
      )
    ).rows[0];
    if (clash) {
      fields.startDate = `Overlaps ${fmtRange(clash.start_date, clash.end_date)} (${clash.kind === 'leave' ? 'leave' : 'changed hours'}). Change that one instead.`;
    }
  }
  if (Object.keys(fields).length) throw validationError(fields);
  return v;
}

/** Practitioners have hours and leave for their bookings; everyone else only where the clinic keeps attendance. */
async function loadWorker(clinic, id) {
  const u = await loadStaff(clinic.id, id);
  if (!u.is_practitioner && !attendanceOn(clinic) && !moduleOn(clinic, 'hr')) throw new HttpError(409, 'NOT_PRACTITIONER', 'Working hours and leave are for practitioners, unless the clinic keeps attendance or uses the HR portal.');
  return u;
}

/** Where the clinic uses the HR portal, everyone but the owner asks for their own leave there: nobody approves their own. Changed hours stay theirs to set. */
function ownLeaveProblem({ clinic, user }, p, ...kinds) {
  if (user.id === p.id && kinds.includes('leave') && moduleOn(clinic, 'hr') && user.role !== 'owner') {
    throw new HttpError(403, 'APPLY_FOR_LEAVE', 'Ask for leave in HR: it goes to whoever approves it.');
  }
}

const leaveSummary = (v) => `${fmtRange(v.startDate, v.endDate)}: ${v.kind === 'leave' ? 'leave' : v.sessions.map((s) => `${s.from}–${s.to}`).join(', ')}`;

export async function addLeave(ctx, id, body) {
  const { clinic, user } = ctx;
  const p = await loadWorker(clinic, id);
  ownLeaveProblem(ctx, p, body?.kind);
  const v = await checkLeave(clinic, p, body);
  const row = await tx(async (t) => {
    const r = (
      await t.query(
        `INSERT INTO clinic_staff_leave (clinic_id, clinic_user_id, start_date, end_date, kind, sessions, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [clinic.id, p.id, v.startDate, v.endDate, v.kind, JSON.stringify(v.sessions), v.note || null, user.id],
      )
    ).rows[0];
    await logStaff(t, ctx, 'staff.leave_added', p, { dates: leaveSummary(v) });
    return r;
  });
  return { id: row.id, leave: await upcomingLeave(clinic, p.id), changed: [leaveSummary(v)] };
}

export async function updateLeave(ctx, id, leaveId, body) {
  const { clinic } = ctx;
  const p = await loadWorker(clinic, id);
  const existing = (await query(`${LEAVE_SELECT} WHERE id = $1 AND clinic_user_id = $2 AND ${LIVE}`, [leaveId, p.id])).rows[0];
  if (!existing) throw new HttpError(404, 'NOT_FOUND', 'That leave was already removed.');
  ownLeaveProblem(ctx, p, body?.kind, existing.kind);
  const v = await checkLeave(clinic, p, body, leaveId);
  await tx(async (t) => {
    await t.query('UPDATE clinic_staff_leave SET start_date = $2, end_date = $3, kind = $4, sessions = $5, note = $6 WHERE id = $1', [
      leaveId, v.startDate, v.endDate, v.kind, JSON.stringify(v.sessions), v.note || null,
    ]);
    await logStaff(t, ctx, 'staff.leave_changed', p, { dates: leaveSummary(v) });
  });
  return { leave: await upcomingLeave(clinic, p.id), changed: [leaveSummary(v)] };
}

export async function deleteLeave(ctx, id, leaveId) {
  const { clinic } = ctx;
  const p = await loadWorker(clinic, id);
  const existing = (await query(`${LEAVE_SELECT} WHERE id = $1 AND clinic_user_id = $2`, [leaveId, p.id])).rows[0];
  if (existing) ownLeaveProblem(ctx, p, existing.kind);
  await tx(async (t) => {
    const r = (await t.query(`DELETE FROM clinic_staff_leave WHERE id = $1 AND clinic_user_id = $2 AND ${LIVE} RETURNING to_char(start_date, 'YYYY-MM-DD') AS s, to_char(end_date, 'YYYY-MM-DD') AS e, kind`, [leaveId, p.id])).rows[0];
    if (!r) throw new HttpError(404, 'NOT_FOUND', 'That leave was already removed.');
    await logStaff(t, ctx, 'staff.leave_removed', p, { dates: fmtRange(r.s, r.e) });
  });
  return { leave: await upcomingLeave(clinic, p.id) };
}

/** The working hours page: weekly hours, the clinic's hours and rooms, the services (for the slot preview), leave. */
export async function hoursPage(clinic, id) {
  const p = await loadWorker(clinic, id);
  const services = p.service_ids.length
    ? (await query('SELECT id, name, duration_min, buffer_min FROM clinic_services WHERE clinic_id = $1 AND id = ANY($2) AND is_active ORDER BY created_at, name', [clinic.id, p.service_ids])).rows
    : [];
  const rooms = (await query('SELECT id, name FROM clinic_rooms WHERE clinic_id = $1 AND (is_active OR out_until IS NOT NULL) ORDER BY lower(name)', [clinic.id])).rows;
  return {
    practitioner: {
      id: p.id, name: p.name, displayName: p.display_name || p.name, practitionerLabel: practitionerLabelOf(p),
      specialtyLabel: specialtiesOf(p).map((k) => SPECIALTY[k]?.label ?? k).join(', ') || null, status: p.status,
      bookable: p.is_practitioner, roleLabel: roleLabel(p), schedule: p.is_practitioner ? p.weekly_schedule : p.work_hours,
    },
    hours: clinic.opening_hours,
    rooms,
    services: services.map((s) => ({ id: s.id, name: s.name, durationMin: s.duration_min, bufferMin: s.buffer_min })),
    leave: await upcomingLeave(clinic, p.id),
    // The clinic's holidays and closures (A02.2): closed days have no slots; shorter days cut the sessions.
    holidays: (await query(`SELECT to_char(day, 'YYYY-MM-DD') AS date, name, open_from AS "from", open_to AS "to" FROM clinic_holidays WHERE clinic_id = $1 AND day >= $2::date ORDER BY day`, [clinic.id, clinicToday(clinic)])).rows,
    today: clinicToday(clinic),
  };
}
