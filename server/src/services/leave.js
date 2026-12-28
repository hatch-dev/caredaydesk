// Leave requests. Anyone on the staff applies for leave (a type, the dates, a note); it waits for approval before it
// counts, and only approved leave blocks bookings (services/availability.js).
//
// Who approves, per role (clinic settings, "Leave settings"):
//   1 level   a manager: anyone whose role has "Clinic setup, staff and roles", other than the person;
//   2 levels  the person's team lead first (someone who has them on their team, or for a nurse a practitioner she
//             assists), then a manager. With no team lead it goes straight to a manager.
// A manager may decide at either level; approving at the team lead's level then settles it. The owner's own leave,
// and leave a manager enters on someone's working hours page, need no approval.
//
// Before deciding, the approver sees who else is off on those dates, the patients booked with the person then, and
// what is left of the person's allowance. Once approved, bookings are blocked and those that no longer fit are listed
// to move or hand to a colleague; the person (and the next approvers) are told by email.
import { z } from 'zod';
import { query, tx } from '../db.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { effectiveSettings, granted, roleKeyOf } from '../lib/clinicRoles.js';
import { sendEmail } from '../lib/messaging.js';
import { renderEmail } from '../lib/emailTemplate.js';
import { clinicAppLink } from '../config.js';
import { clinicToday } from './staff.js';
import { outsideHoursFor } from './affected.js';
import { DAYS } from './clinicWorkspace.js';
import { loadRoles } from './roles.js';
import { leaveAsked, leaveCancelled, leaveDecided } from './notifyEvents.js';

const MAX_DAYS_AT_ONCE = 60;
const DEFAULT_TYPES = [
  { key: 'annual', name: 'Annual leave', days: 12 },
  { key: 'sick', name: 'Sick leave', days: 6 },
  { key: 'unpaid', name: 'Unpaid leave', days: null },
];

/** The clinic's leave types (with their yearly allowance; null: no limit) and approval levels per role key. */
export function leaveSettings(clinic) {
  const s = clinic.settings?.leave ?? {};
  return { types: s.types?.length ? s.types : DEFAULT_TYPES, levels: s.levels ?? {} };
}
const levelsOf = (settings, roleKey) => (settings.levels?.[roleKey] === 2 ? 2 : 1);

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayKeyOf = (iso) => DAYS[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7];
const fmtDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtRange = (a, b) => (a === b ? fmtDay(a) : `${fmtDay(a)} – ${fmtDay(b)}`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

// ---------------------------------------------------------------- the staff, and who approves whom
/** Everyone on the staff who isn't deactivated, with whether their role manages the clinic (setup.manage). */
async function staffOf(clinicId, db = { query }) {
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.email, u.role, u.status, u.is_practitioner, u.assists, u.weekly_schedule, r.settings AS role_settings, r.name AS role_name
       FROM clinic_users u
       LEFT JOIN clinic_roles r ON r.clinic_id = u.clinic_id AND r.key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END
      WHERE u.clinic_id = $1 AND u.status <> 'disabled'`,
    [clinicId],
  );
  return rows.map((r) => ({ ...r, roleKey: roleKeyOf(r.role), manages: r.role === 'owner' || granted(effectiveSettings(roleKeyOf(r.role), r.role_settings)['setup.manage']) }));
}

/** The person's team leads: who has them on their team, and for a nurse the practitioners she assists (all, if none ticked). */
async function leadIdsOf(person, staff, db = { query }) {
  const ids = new Set((await db.query('SELECT t.lead_id FROM clinic_team_members m JOIN clinic_teams t ON t.id = m.team_id WHERE m.member_id = $1 AND t.lead_id IS NOT NULL', [person.id])).rows.map((r) => r.lead_id));
  if (person.role === 'nurse' && !person.is_practitioner) {
    const assists = person.assists ?? [];
    for (const s of staff) if (s.is_practitioner && (!assists.length || assists.includes(s.id))) ids.add(s.id);
  }
  ids.delete(person.id);
  return [...ids].filter((id) => staff.some((s) => s.id === id && s.status === 'active'));
}
const managersFor = (person, staff) => staff.filter((s) => s.manages && s.status === 'active' && s.id !== person.id);

/** Who decides the request now: the team leads at level 1 of a 2-level request, otherwise the managers. */
async function approversOf(row, staff, db) {
  const person = staff.find((s) => s.id === row.clinic_user_id) ?? { id: row.clinic_user_id };
  const stage = (row.approvals ?? []).filter((a) => a.decision === 'approved').length + 1;
  const managers = managersFor(person, staff);
  if (row.levels === 2 && stage === 1) {
    const leads = staff.filter((s) => s.status === 'active' && s.id !== person.id);
    const ids = await leadIdsOf(person, staff, db);
    return { stage, step: 'lead', people: leads.filter((s) => ids.includes(s.id)), managers };
  }
  return { stage, step: 'manager', people: managers, managers };
}
const mayDecide = (who, user) => who.people.some((p) => p.id === user.id) || who.managers.some((p) => p.id === user.id);

// ---------------------------------------------------------------- counting days
/** Days of the range the person works: their weekly hours (practitioners) or the clinic's open days, without clinic holidays. */
async function workingDays(clinic, person, from, to, db = { query }) {
  const closed = new Set((await db.query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS d FROM clinic_holidays WHERE clinic_id = $1 AND day BETWEEN $2::date AND $3::date AND open_from IS NULL`,
    [clinic.id, from, to],
  )).rows.map((r) => r.d));
  const week = (person.is_practitioner && person.weekly_schedule) || clinic.opening_hours || {};
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if ((week[dayKeyOf(d)] ?? []).length && !closed.has(d)) n += 1;
  return n;
}

/** Each type's allowance in a year, the days taken (approved) and waiting (pending) there: leave counts in the year it starts. */
async function balancesOf(clinic, personId, year, db = { query }) {
  const { rows } = await db.query(
    `SELECT leave_type, status, coalesce(sum(days), 0)::int AS days FROM clinic_staff_leave
      WHERE clinic_user_id = $1 AND kind = 'leave' AND status IN ('approved', 'pending') AND leave_type IS NOT NULL
        AND extract(year FROM start_date) = $2 GROUP BY 1, 2`,
    [personId, year],
  );
  return leaveSettings(clinic).types.map((t) => {
    const taken = rows.find((r) => r.leave_type === t.key && r.status === 'approved')?.days ?? 0;
    const waiting = rows.find((r) => r.leave_type === t.key && r.status === 'pending')?.days ?? 0;
    return { key: t.key, name: t.name, year, allowance: t.days, taken, waiting, left: t.days == null ? null : t.days - taken - waiting };
  });
}

// ---------------------------------------------------------------- what the approver checks
const SELECT = `
  SELECT l.*, to_char(l.start_date, 'YYYY-MM-DD') AS from_date, to_char(l.end_date, 'YYYY-MM-DD') AS to_date,
         u.name AS person_name, u.role AS person_role, u.is_practitioner AS person_practitioner, u.email AS person_email
    FROM clinic_staff_leave l JOIN clinic_users u ON u.id = l.clinic_user_id`;

/** Others off (or asking to be) on any of the dates, and the patients booked with the person then. */
async function checksFor(clinic, row) {
  const off = (await query(
    `${SELECT} WHERE l.clinic_id = $1 AND l.clinic_user_id <> $2 AND l.kind = 'leave' AND l.status IN ('approved', 'pending')
        AND l.start_date <= $4::date AND l.end_date >= $3::date ORDER BY l.start_date`,
    [clinic.id, row.clinic_user_id, row.from_date, row.to_date],
  )).rows.map((r) => ({ name: r.person_name, startDate: r.from_date, endDate: r.to_date, status: r.status }));
  const tz = clinic.timezone || 'UTC';
  const booked = row.person_practitioner
    ? (await query(
      `SELECT a.starts_at, p.name AS patient FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id
        WHERE a.clinic_id = $1 AND a.practitioner_id = $2 AND a.status = 'confirmed'
          AND (a.starts_at AT TIME ZONE $5)::date BETWEEN $3::date AND $4::date ORDER BY a.starts_at`,
      [clinic.id, row.clinic_user_id, row.from_date, row.to_date, tz],
    )).rows
    : [];
  const when = (d) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(d)).replace(',', '');
  return {
    alsoOff: off,
    booked: { count: booked.length, first: booked.slice(0, 5).map((a) => ({ when: when(a.starts_at), patient: a.patient ?? 'Patient' })) },
    balance: row.leave_type ? (await balancesOf(clinic, row.clinic_user_id, Number(row.from_date.slice(0, 4)))).find((b) => b.key === row.leave_type) ?? null : null,
  };
}

function requestJson(row, clinic, user, who = null) {
  const types = leaveSettings(clinic).types;
  const mine = row.clinic_user_id === user.id;
  const pending = row.status === 'pending';
  return {
    id: row.id,
    person: { id: row.clinic_user_id, name: row.person_name, me: mine, practitioner: !!row.person_practitioner },
    type: row.leave_type ? { key: row.leave_type, name: types.find((t) => t.key === row.leave_type)?.name ?? row.leave_type } : null,
    startDate: row.from_date,
    endDate: row.to_date,
    days: row.days,
    note: row.note ?? '',
    status: row.status,
    levels: row.levels,
    approvals: (row.approvals ?? []).map((a) => ({ level: a.level, name: a.name, decision: a.decision, note: a.note ?? '', at: a.at })),
    waitingFor: pending && who ? (who.step === 'lead' ? `Team lead: ${who.people.map((p) => p.name).join(', ')}` : 'A manager') : null,
    createdAt: row.created_at,
    can: {
      decide: pending && !!who && !mine && mayDecide(who, user),
      cancel: (pending || (row.status === 'approved' && row.to_date >= clinicToday(clinic))) && (mine || user.canManageStaff),
    },
  };
}

// ---------------------------------------------------------------- the page
/** The Leave page: my requests and balances, requests waiting for me, who is off in the next 30 days, and the settings. */
export async function leavePage(clinic, user) {
  const today = clinicToday(clinic);
  const staff = await staffOf(clinic.id);
  const mineRows = (await query(
    `${SELECT} WHERE l.clinic_id = $1 AND l.clinic_user_id = $2 AND l.kind = 'leave' AND (l.end_date >= $3::date - 365) ORDER BY l.start_date DESC LIMIT 100`,
    [clinic.id, user.id, today],
  )).rows;
  const pendingRows = (await query(`${SELECT} WHERE l.clinic_id = $1 AND l.status = 'pending' ORDER BY l.start_date`, [clinic.id])).rows;
  const whoById = new Map();
  for (const r of [...mineRows.filter((x) => x.status === 'pending'), ...pendingRows]) if (!whoById.has(r.id)) whoById.set(r.id, await approversOf(r, staff));
  const toApprove = [];
  for (const r of pendingRows) {
    const who = whoById.get(r.id);
    if (r.clinic_user_id !== user.id && mayDecide(who, user)) toApprove.push({ ...requestJson(r, clinic, user, who), checks: await checksFor(clinic, r) });
  }
  // Who leads anyone, or manages: they see who is off; managers see everyone, team leads their team.
  const me = staff.find((s) => s.id === user.id);
  const teamIds = [];
  for (const s of staff) if (s.id !== user.id && (await leadIdsOf(s, staff)).includes(user.id)) teamIds.push(s.id);
  const approver = !!me?.manages || teamIds.length > 0;
  const offSoon = approver
    ? (await query(
      `${SELECT} WHERE l.clinic_id = $1 AND l.kind = 'leave' AND l.status IN ('approved', 'pending') AND l.end_date >= $2::date AND l.start_date <= $2::date + 30
          ${me?.manages ? '' : 'AND l.clinic_user_id = ANY($3)'} ORDER BY l.start_date`,
      me?.manages ? [clinic.id, today] : [clinic.id, today, teamIds],
    )).rows.map((r) => ({ id: r.id, name: r.person_name, startDate: r.from_date, endDate: r.to_date, days: r.days, status: r.status }))
    : null;
  const settings = leaveSettings(clinic);
  return {
    today,
    types: settings.types,
    mine: mineRows.map((r) => requestJson(r, clinic, user, whoById.get(r.id))),
    balances: await balancesOf(clinic, user.id, Number(today.slice(0, 4))),
    // Leave next year counts against next year's allowance: shown once some is asked for.
    balancesNext: mineRows.some((r) => ['approved', 'pending'].includes(r.status) && Number(r.from_date.slice(0, 4)) > Number(today.slice(0, 4)))
      ? await balancesOf(clinic, user.id, Number(today.slice(0, 4)) + 1)
      : null,
    toApprove,
    offSoon,
    ownerNoApproval: user.role === 'owner',
    settings: user.canManageSetup ? await settingsJson(clinic) : null,
  };
}

async function settingsJson(clinic) {
  const s = leaveSettings(clinic);
  const roles = (await loadRoles(clinic.id)).filter((r) => r.key !== 'owner');
  return { types: s.types, roles: roles.map((r) => ({ key: r.key, name: r.name, levels: levelsOf(s, r.key) })) };
}

/** For the top bar: requests waiting for this person's decision. */
export async function waitingForMe(clinic, user) {
  const rows = (await query(`${SELECT} WHERE l.clinic_id = $1 AND l.status = 'pending' AND l.clinic_user_id <> $2`, [clinic.id, user.id])).rows;
  if (!rows.length) return 0;
  const staff = await staffOf(clinic.id);
  let n = 0;
  for (const r of rows) if (mayDecide(await approversOf(r, staff), user)) n += 1;
  return n;
}

// ---------------------------------------------------------------- emails
async function tell(clinic, people, { subject, heading, lines, button = 'Open Leave' }) {
  for (const p of people) {
    if (!p.email) continue;
    const { text, html } = renderEmail({
      subject,
      preheader: lines[0],
      heading,
      greeting: `Hi ${p.name},`,
      paragraphs: lines,
      button: { label: button, url: clinicAppLink(clinic.slug, '/leave') },
      footer: `You're receiving this because you're on the staff of ${clinic.display_name}.`,
    });
    await sendEmail({ to: p.email, subject, text, html, clinicId: clinic.id, template: 'staff.leave' });
  }
}
const describe = (r, typeName) => `${typeName ?? 'Leave'}, ${fmtRange(r.from_date, r.to_date)} (${plural(r.days ?? 0, 'working day')})`;

// ---------------------------------------------------------------- applying, deciding, cancelling
const applySchema = z.object({
  type: z.string({ message: 'Choose the type of leave' }).min(1, 'Choose the type of leave'),
  startDate: z.string({ message: 'Enter the first day' }).refine(validDate, 'Enter the first day'),
  endDate: z.string({ message: 'Enter the last day' }).refine(validDate, 'Enter the last day'),
  note: z.string().trim().max(300, 'Use at most 300 characters').default(''),
});

/** Applies for leave. The owner's own is approved at once; everyone else's waits for their approvers. */
export async function applyForLeave(ctx, body) {
  const { clinic, user, ip } = ctx;
  const v = parse(applySchema, body);
  const settings = leaveSettings(clinic);
  const type = settings.types.find((t) => t.key === v.type);
  const fields = {};
  const today = clinicToday(clinic);
  if (!type) fields.type = 'Choose the type of leave';
  if (v.startDate < today) fields.startDate = 'Start today or later';
  else if (v.endDate < v.startDate) fields.endDate = 'The last day is before the first';
  else if ((Date.parse(v.endDate) - Date.parse(v.startDate)) / 86_400_000 + 1 > MAX_DAYS_AT_ONCE) fields.endDate = `Up to ${MAX_DAYS_AT_ONCE} days at a time`;
  return tx(async (t) => {
    const staff = await staffOf(clinic.id, t);
    const person = staff.find((s) => s.id === user.id);
    if (!Object.keys(fields).length) {
      const clash = (await t.query(
        `SELECT to_char(start_date, 'YYYY-MM-DD') AS s, to_char(end_date, 'YYYY-MM-DD') AS e, kind, status FROM clinic_staff_leave
          WHERE clinic_user_id = $1 AND status IN ('approved', 'pending') AND start_date <= $3::date AND end_date >= $2::date ORDER BY start_date LIMIT 1`,
        [user.id, v.startDate, v.endDate],
      )).rows[0];
      if (clash) fields.startDate = `Overlaps ${fmtRange(clash.s, clash.e)} (${clash.kind === 'hours' ? 'changed hours' : clash.status === 'pending' ? 'leave waiting for approval' : 'leave'})`;
    }
    let days = 0;
    if (!Object.keys(fields).length) {
      days = await workingDays(clinic, person, v.startDate, v.endDate, t);
      if (!days) fields.endDate = 'You don’t work on any of these days';
    }
    if (!Object.keys(fields).length && type.days != null) {
      const bal = (await balancesOf(clinic, user.id, Number(v.startDate.slice(0, 4)), t)).find((b) => b.key === type.key);
      if (days > bal.left) fields.endDate = `That’s ${plural(days, 'working day')}; ${plural(Math.max(bal.left, 0), 'day')} of ${type.name.toLowerCase()} left ${v.startDate.slice(0, 4) === today.slice(0, 4) ? 'this year' : `in ${v.startDate.slice(0, 4)}`}${bal.waiting ? ` (${bal.waiting} waiting for approval)` : ''}`;
    }
    if (Object.keys(fields).length) throw validationError(fields);

    const owner = user.role === 'owner';
    const levels = owner ? 0 : levelsOf(settings, person.roleKey);
    const leads = levels === 2 ? await leadIdsOf(person, staff, t) : [];
    const needs = owner ? 0 : levels === 2 && leads.length ? 2 : 1;
    const managers = managersFor(person, staff);
    // Nobody to approve it (no other manager): it stands approved.
    const status = needs && (needs === 2 || managers.length) ? 'pending' : 'approved';
    const row = (await t.query(
      `INSERT INTO clinic_staff_leave (clinic_id, clinic_user_id, start_date, end_date, kind, note, created_by, status, leave_type, days, levels, decided_at)
       VALUES ($1, $2, $3, $4, 'leave', $5, $2, $6, $7, $8, $9, $10) RETURNING id`,
      [clinic.id, user.id, v.startDate, v.endDate, v.note || null, status, type.key, days, status === 'pending' ? needs : 0, status === 'approved' ? new Date() : null],
    )).rows[0];
    const saved = (await t.query(`${SELECT} WHERE l.id = $1`, [row.id])).rows[0];
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'leave.requested', clinicId: clinic.id, targetType: 'clinic_user', targetId: user.id,
      meta: { leave: describe(saved, type.name), status }, ip,
    }, t);
    const who = status === 'pending' ? await approversOf(saved, staff, t) : null;
    if (who) await leaveAsked(t, clinic, who.people, { name: saved.person_name, leave: describe(saved, type.name), actorId: user.id });
    return { saved, who, type };
  }).then(async ({ saved, who, type: tp }) => {
    if (who) {
      await tell(clinic, who.people, {
        subject: `Leave request from ${saved.person_name}`,
        heading: `${saved.person_name} asked for leave`,
        lines: [`${describe(saved, tp.name)}.`, ...(saved.note ? [`Note: ${saved.note}`] : []), 'Open Leave to see who else is off and the patients booked then, and approve or turn it down.'],
        button: 'Review the request',
      });
    }
    return {
      request: requestJson(saved, clinic, user, who),
      message: saved.status === 'approved' ? 'Leave added.' : `Leave requested. It’s waiting for ${who.step === 'lead' ? 'your team lead' : 'a manager'}.`,
    };
  });
}

async function loadRequest(t, clinic, id) {
  const r = (await t.query(`${SELECT} WHERE l.clinic_id = $1 AND l.id = $2 AND l.kind = 'leave' FOR UPDATE OF l`, [clinic.id, id])).rows[0];
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that leave request.');
  return r;
}

/** Approves (moves a 2-level request on to the managers, or settles it) or turns down a request, with a note. */
export async function decideLeave(ctx, id, decision, body) {
  const { clinic, user, ip } = ctx;
  const { note } = parse(z.object({ note: z.string().trim().max(300, 'Use at most 300 characters').default('') }), body);
  if (decision === 'rejected' && !note) throw validationError({ note: 'Say why, so they can plan around it' });
  const types = leaveSettings(clinic).types;
  const out = await tx(async (t) => {
    const r = await loadRequest(t, clinic, id);
    if (r.status !== 'pending') throw new HttpError(409, 'NOT_PENDING', r.status === 'cancelled' ? 'This request was cancelled.' : 'This request was already decided.');
    if (r.clinic_user_id === user.id) throw new HttpError(403, 'FORBIDDEN', 'You can’t decide your own leave.');
    const staff = await staffOf(clinic.id, t);
    const who = await approversOf(r, staff, t);
    if (!mayDecide(who, user)) throw new HttpError(403, 'FORBIDDEN', who.step === 'lead' ? 'Waiting for their team lead or a manager.' : 'Waiting for a manager.');
    const byManager = who.managers.some((p) => p.id === user.id);
    const approvals = [...(r.approvals ?? []), { level: who.stage, by: user.id, name: user.name, decision, note, at: new Date().toISOString() }];
    const settled = decision === 'rejected' || byManager || who.stage >= r.levels;
    const status = decision === 'rejected' ? 'rejected' : settled ? 'approved' : 'pending';
    await t.query(`UPDATE clinic_staff_leave SET approvals = $2, status = $3, decided_at = CASE WHEN $3 = 'pending' THEN NULL ELSE now() END WHERE id = $1`, [r.id, JSON.stringify(approvals), status]);
    const typeName = types.find((x) => x.key === r.leave_type)?.name;
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: decision === 'rejected' ? 'leave.rejected' : status === 'approved' ? 'leave.approved' : 'leave.approved_by_lead',
      clinicId: clinic.id, targetType: 'clinic_user', targetId: r.clinic_user_id, meta: { person: r.person_name, leave: describe(r, typeName), ...(note ? { note } : {}) }, ip,
    }, t);
    const saved = (await t.query(`${SELECT} WHERE l.id = $1`, [r.id])).rows[0];
    const next = status === 'pending' ? await approversOf(saved, staff, t) : null;
    if (next) await leaveAsked(t, clinic, next.people, { name: saved.person_name, leave: `${describe(saved, typeName)}. ${user.name} approved it`, actorId: user.id });
    else await leaveDecided(t, clinic, saved.clinic_user_id, { approved: status === 'approved', body: [describe(saved, typeName), note].filter(Boolean).join(' · '), actorId: user.id });
    return { saved, typeName, next, person: staff.find((s) => s.id === r.clinic_user_id) };
  });
  const { saved, typeName, next, person } = out;
  if (saved.status === 'pending') {
    await tell(clinic, next.people, {
      subject: `Leave request from ${saved.person_name}`,
      heading: `${saved.person_name}'s leave needs your approval`,
      lines: [`${describe(saved, typeName)}. ${user.name} (team lead) approved it.`, 'Open Leave to approve it or turn it down.'],
      button: 'Review the request',
    });
  } else if (person) {
    const ok = saved.status === 'approved';
    await tell(clinic, [person], {
      subject: ok ? 'Your leave is approved' : 'Your leave request was turned down',
      heading: ok ? 'Your leave is approved' : 'Your leave request was turned down',
      lines: [`${describe(saved, typeName)}: ${ok ? 'approved' : 'turned down'} by ${user.name}.`, ...(note ? [`Note: ${note}`] : [])],
    });
  }
  // Approved for a practitioner: the bookings that no longer fit, to move or hand to a colleague.
  const outside = saved.status === 'approved' && saved.person_practitioner ? await outsideHoursFor(clinic, ctx.user, { practitionerId: saved.clinic_user_id }) : [];
  const message = saved.status === 'pending' ? `Approved. It now goes to a manager.` : saved.status === 'approved' ? `Approved ${saved.person_name}'s leave.` : `Turned down ${saved.person_name}'s leave.`;
  return { request: requestJson(saved, clinic, user, next), message, outside };
}

/** Cancels a request, or approved leave not over yet: the person themselves, or a staff manager. */
export async function cancelLeave(ctx, id) {
  const { clinic, user, ip } = ctx;
  const types = leaveSettings(clinic).types;
  return tx(async (t) => {
    const r = await loadRequest(t, clinic, id);
    if (!requestJson(r, clinic, user).can.cancel) {
      throw new HttpError(r.status === 'pending' || r.status === 'approved' ? 403 : 409, 'CANNOT_CANCEL',
        r.status === 'pending' || r.status === 'approved' ? 'Only they or a staff manager can cancel this leave.' : 'This leave is already settled.');
    }
    await t.query(`UPDATE clinic_staff_leave SET status = 'cancelled', decided_at = now() WHERE id = $1`, [r.id]);
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'leave.cancelled', clinicId: clinic.id, targetType: 'clinic_user', targetId: r.clinic_user_id,
      meta: { person: r.person_name, leave: describe(r, types.find((x) => x.key === r.leave_type)?.name), was: r.status }, ip,
    }, t);
    await leaveCancelled(t, clinic, {
      userId: r.clinic_user_id, name: r.person_name, people: (await approversOf(r, await staffOf(clinic.id, t), t)).people, leave: describe(r, types.find((x) => x.key === r.leave_type)?.name), actorId: user.id,
    });
    return { message: r.status === 'approved' ? 'Leave cancelled. Those days are bookable again.' : 'Request cancelled.' };
  });
}

// ---------------------------------------------------------------- settings
const settingsSchema = z.object({
  types: z.array(z.object({
    key: z.string().max(40).optional(),
    name: z.string({ message: 'Enter a name' }).trim().min(2, 'Enter a name').max(40, 'Use at most 40 characters'),
    days: z.number().int('Whole days').min(0, 'Enter 0 to 365').max(365, 'Enter 0 to 365').nullable(),
  })).min(1, 'Keep at least one type of leave').max(10, 'Up to 10 types'),
  levels: z.record(z.string(), z.union([z.literal(1), z.literal(2)])).default({}),
});

/** Saves the leave types (a type keeps its key, so past requests keep their type) and the approval levels per role. */
export async function saveLeaveSettings(ctx, body) {
  const { clinic, user, ip } = ctx;
  if (!user.canManageSetup) throw new HttpError(403, 'FORBIDDEN', 'Only roles with Clinic setup change the leave settings.');
  const v = parse(settingsSchema, body);
  const before = leaveSettings(clinic);
  const fields = {};
  const names = new Set();
  const types = v.types.map((tp, i) => {
    const lower = tp.name.toLowerCase();
    if (names.has(lower)) fields[`types.${i}.name`] = 'Another type has this name';
    names.add(lower);
    const key = before.types.some((b) => b.key === tp.key) ? tp.key : lower.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || `type_${i + 1}`;
    return { key, name: tp.name, days: tp.days };
  });
  if (new Set(types.map((tp) => tp.key)).size !== types.length) types.forEach((tp, i) => { if (types.findIndex((x) => x.key === tp.key) !== i) tp.key = `${tp.key}_${i + 1}`; });
  const roleRows = (await query('SELECT key, name FROM clinic_roles WHERE clinic_id = $1', [clinic.id])).rows;
  const roleKeys = roleRows.map((r) => r.key);
  const levels = Object.fromEntries(Object.entries(v.levels).filter(([k]) => roleKeys.includes(k) && k !== 'owner'));
  if (Object.keys(fields).length) throw validationError(fields);
  const changed = [];
  for (const tp of types) {
    const b = before.types.find((x) => x.key === tp.key);
    if (!b) changed.push(`Added ${tp.name}`);
    else if (b.name !== tp.name || b.days !== tp.days) changed.push(`${tp.name}: ${tp.days == null ? 'no limit' : `${tp.days} days`}`);
  }
  for (const b of before.types) if (!types.some((tp) => tp.key === b.key)) changed.push(`Removed ${b.name}`);
  for (const [k, n] of Object.entries(levels)) if (levelsOf(before, k) !== n) changed.push(`${roleRows.find((r) => r.key === k)?.name ?? k}: ${n === 2 ? 'team lead, then a manager' : 'a manager'}`);
  await tx(async (t) => {
    await t.query(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{leave}', $2::jsonb) WHERE id = $1`, [clinic.id, JSON.stringify({ types, levels: { ...before.levels, ...levels } })]);
    if (changed.length) await audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, meta: { section: 'Leave', changed }, ip }, t);
  });
  return { changed, settings: await settingsJson((await query('SELECT * FROM clinics WHERE id = $1', [clinic.id])).rows[0]) };
}
