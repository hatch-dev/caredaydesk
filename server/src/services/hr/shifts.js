// Shifts and the weekly schedule. A day planned here takes the place of someone's usual hours that day: attendance expects
// them then, and online booking offers a practitioner's planned times (availability.js, plannedDays). Days nobody planned
// follow the hours on their Working hours page. Staff ask for a change; a swap is agreed by the colleague first.
import { query, tx } from '../../db.js';
import { HttpError, validationError } from '../../lib/http.js';
import { can, deny, isDay, isUuid, missing, staffWho, textOf } from '../../lib/records.js';
import { addDays, dayKeyOf, mins } from '../../lib/zonedTime.js';
import { PEOPLE, dayName, expectedOn, loadCalendar, plannedOn, roleOf, spanOf } from '../attendance.js';
import { outsideHoursFor } from '../affected.js';
import { periodOf } from '../attendanceCalendar.js';
import { TIME } from '../clinicWorkspace.js';
import { notify } from '../notifications.js';
import { clinicToday } from '../staff.js';
import { hrFor, log, throwIf, wrong } from './kit.js';

const KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const mondayOf = (day) => addDays(day, -KEYS.indexOf(dayKeyOf(day)));
const shiftsOf = async (clinic, db = { query }) => (await db.query('SELECT id, name, starts AS "from", ends AS "to" FROM hr_shifts WHERE clinic_id = $1 AND archived_at IS NULL ORDER BY starts, lower(name)', [clinic.id])).rows;
const timesOf = (sessions) => (sessions.length ? sessions.map((s) => `${s.from}–${s.to}`).join(', ') : 'Day off');
const workers = async (clinic, db = { query }) => (await db.query(`${PEOPLE} WHERE u.clinic_id = $1 AND u.status <> 'disabled' ORDER BY lower(coalesce(u.display_name, u.name))`, [clinic.id])).rows;
const planners = (clinic, db) => staffWho(clinic.id, (s) => s['hr.shifts'] === true, db);

/** GET /hr/schedule?view=day|week|month&date=: everyone's working times, or only the person's own (`mine`). `week`: a day of the week shown. */
export async function planOf(ctx, q = {}, mine = false) {
  hrFor(ctx, mine ? null : 'hr.shifts', 'planning shifts');
  const { clinic, user } = ctx;
  const today = clinicToday(clinic);
  const view = ['day', 'month'].includes(q.view) ? q.view : 'week';
  const { from, to } = periodOf(view, [q.date, q.week].find(isDay) ?? today);
  const [all, cal, planned, shifts, teams] = await Promise.all([
    workers(clinic), loadCalendar(clinic, from, to), query(`SELECT clinic_user_id, to_char(day, 'YYYY-MM-DD') AS day, shift_id FROM hr_rota WHERE clinic_id = $1 AND day BETWEEN $2::date AND $3::date`, [clinic.id, from, to]), shiftsOf(clinic),
    query('SELECT u.id, d.name FROM clinic_users u JOIN clinic_departments d ON d.id = u.department_id WHERE u.clinic_id = $1', [clinic.id]),
  ]);
  const teamOf = new Map(teams.rows.map((r) => [r.id, r.name]));
  const by = new Map(planned.rows.map((r) => [`${r.clinic_user_id} ${r.day}`, r]));
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const people = all.filter((p) => !mine || p.id === user.id);
  return {
    today, view, from, to, days: days.map((date) => ({ date, holiday: cal.holidays.get(date)?.open_from ? null : cal.holidays.get(date)?.name ?? null })), shifts,
    people: people.map((p) => {
      const cells = days.map((date) => {
        const e = expectedOn(cal, p, date);
        const r = by.get(`${p.id} ${date}`);
        return { date, kind: e.kind, sessions: e.expected, planned: !!r, shiftId: r?.shift_id ?? null, shift: shifts.find((s) => s.id === r?.shift_id)?.name ?? null };
      });
      return { id: p.id, name: p.name, role: roleOf(p), department: teamOf.get(p.id) ?? null, days: cells, minutes: cells.reduce((n, c) => n + c.sessions.reduce((m, s) => m + spanOf(s), 0), 0) };
    }),
    colleagues: mine ? all.filter((p) => p.id !== user.id && p.status === 'active').map((p) => ({ id: p.id, name: p.name })) : [],
    requests: await requestsOf(ctx, mine),
  };
}

/** The person's own next days: when they work, or why not. */
export async function myNextDays({ clinic, user }, count) {
  const today = clinicToday(clinic);
  const days = Array.from({ length: count }, (_, i) => addDays(today, i));
  const [p, cal] = [(await workers(clinic)).find((x) => x.id === user.id), await loadCalendar(clinic, today, days.at(-1))];
  if (!p) return [];
  return days.map((date) => { const e = expectedOn(cal, p, date); return { date, kind: e.kind, sessions: e.expected, holiday: e.kind === 'holiday' ? cal.holidays.get(date)?.name : null }; });
}

/** Saves the days changed on the schedule, all together, and tells each person once. `set`: a shift's id, "off", or "usual". */
export async function savePlan(ctx, body) {
  hrFor(ctx, 'hr.shifts', 'planning shifts');
  const { clinic, user } = ctx;
  const list = (Array.isArray(body?.changes) ? body.changes : []).map((x) => ({ person: x?.person, day: x?.day, set: x?.set }));
  if (!list.length) throw validationError({ changes: 'Nothing to save' });
  if (list.length > 1500) throw validationError({ changes: 'Save up to 1,500 changes at a time' });
  const today = clinicToday(clinic);
  const told = await tx((t) => planDays(t, ctx, list, today));
  return { ...told, outside: (await outsideHoursFor(clinic, user, {})).length };
}

/** `quiet`: the person hears of it another way. */
async function planDays(t, ctx, list, today, quiet = false) {
  const { clinic, user } = ctx;
  const people = new Map((await workers(clinic, t)).map((p) => [p.id, p]));
  const shifts = new Map((await shiftsOf(clinic, t)).map((s) => [s.id, s]));
  const changed = new Map();
  for (const c of list) {
    const p = people.get(c?.person);
    if (!p) throw missing('person');
    if (!isDay(c.day) || c.day < today) throw new HttpError(422, 'PAST', 'Only today and later can be planned.');
    if (c.day > addDays(today, 366)) throw new HttpError(422, 'FAR', 'Plan up to a year ahead.');
    let words = 'your usual hours';
    if (c.set === 'usual') await t.query('DELETE FROM hr_rota WHERE clinic_user_id = $1 AND day = $2', [p.id, c.day]);
    else {
      const s = c.set === 'off' ? null : shifts.get(c.set);
      if (c.set !== 'off' && !s) throw missing('shift');
      const sessions = c.sessions ?? (s ? [{ from: s.from, to: s.to }] : []);
      if (p.is_practitioner && sessions.length) checkPractitioner(clinic, p, c.day, sessions);
      await t.query(
        `INSERT INTO hr_rota (clinic_user_id, day, clinic_id, shift_id, sessions, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (clinic_user_id, day) DO UPDATE SET shift_id = EXCLUDED.shift_id, sessions = EXCLUDED.sessions, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [p.id, c.day, clinic.id, s?.id ?? null, JSON.stringify(sessions), user.id]);
      words = s ? `${s.name}, ${timesOf(sessions)}` : timesOf(sessions).toLowerCase();
    }
    changed.set(p.id, [...(changed.get(p.id) ?? []), `${dayName(c.day)}: ${words}`]);
  }
  for (const [id, lines] of changed) {
    const p = people.get(id);
    await log(t, ctx, 'shifts_planned', p, { days: lines });
    if (!quiet) await notify(t, clinic.id, [id], { kind: 'shift.changed', title: lines.length === 1 ? 'Your shift changed' : `Your shifts changed on ${lines.length} days`, body: lines.length > 7 ? `${lines.slice(0, 3).join(' · ')} · and ${lines.length - 3} more` : lines.join(' · '), path: `my-hr?tab=shifts&week=${mondayOf(list.find((c) => c.person === id).day)}` }, user.id);
  }
  return { people: changed.size, days: list.length };
}

/** Patients book practitioners inside opening hours only, and nobody is booked overnight. */
function checkPractitioner(clinic, p, day, sessions) {
  if (sessions.some((s) => mins(s.to) <= mins(s.from))) throw new HttpError(422, 'NIGHT', `${p.name} sees patients, so a night shift can’t be planned for them.`);
  const open = clinic.opening_hours?.[dayKeyOf(day)];
  if (open && !sessions.some((s) => open.some((o) => mins(o.from) < mins(s.to) && mins(s.from) < mins(o.to)))) throw new HttpError(422, 'CLOSED', `The clinic isn’t open then on ${dayName(day)}, so ${p.name} can’t be booked. Change the opening hours first.`);
}

// ---------------------------------------------------------------- the shifts themselves
export async function saveShift(ctx, id, body) {
  hrFor(ctx, 'hr.shifts', 'planning shifts');
  const e = {};
  const name = textOf(body?.name, 40, 'name', e, 'Enter a name');
  if (!TIME.test(body?.from ?? '')) e.from = 'Enter a time';
  if (!TIME.test(body?.to ?? '')) e.to = 'Enter a time';
  else if (body.to === body.from) e.to = 'The same as the start';
  throwIf(e);
  try {
    const { rows: [s] } = id
      ? await query('UPDATE hr_shifts SET name = $3, starts = $4, ends = $5 WHERE id = $1 AND clinic_id = $2 AND archived_at IS NULL RETURNING id', [id, ctx.clinic.id, name, body.from, body.to])
      : await query('INSERT INTO hr_shifts (clinic_id, name, starts, ends) VALUES ($1, $2, $3, $4) RETURNING id', [ctx.clinic.id, name, body.from, body.to]);
    if (!s) throw missing('shift');
    await log({ query }, ctx, 'shift_saved', null, { name, times: `${body.from}–${body.to}` });
    return { id: s.id };
  } catch (err) {
    if (err.code === '23505') throw validationError({ name: 'Another shift has this name' });
    throw err;
  }
}
/** Days already planned with it keep their times. */
export async function removeShift(ctx, id) {
  hrFor(ctx, 'hr.shifts', 'planning shifts');
  const { rows: [s] } = await query('UPDATE hr_shifts SET archived_at = now() WHERE id = $1 AND clinic_id = $2 AND archived_at IS NULL RETURNING name', [id, ctx.clinic.id]);
  if (!s) throw missing('shift');
  await log({ query }, ctx, 'shift_removed', null, { name: s.name });
  return { ok: true };
}

// ---------------------------------------------------------------- asking for a change
const REQUESTS = `
  SELECT r.*, to_char(r.day, 'YYYY-MM-DD') AS on_day, coalesce(u.display_name, u.name) AS person, coalesce(w.display_name, w.name) AS colleague, coalesce(d.display_name, d.name) AS decider,
         s.name AS shift_name, s.starts, s.ends, s.archived_at AS shift_gone
    FROM hr_shift_requests r JOIN clinic_users u ON u.id = r.clinic_user_id LEFT JOIN clinic_users w ON w.id = r.swap_with LEFT JOIN clinic_users d ON d.id = r.decided_by LEFT JOIN hr_shifts s ON s.id = r.shift_id`;
const STATUS = { colleague: 'Waiting for the colleague', waiting: 'Waiting for approval', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn' };
const wanted = (r) => (r.kind === 'off' ? 'A day off' : r.kind === 'swap' ? `Swap with ${r.colleague}` : `${r.shift_name}, ${r.starts}–${r.ends}`);

async function requestsOf(ctx, mine) {
  const { clinic, user } = ctx;
  const { rows } = await query(
    mine ? `${REQUESTS} WHERE r.clinic_id = $1 AND (r.clinic_user_id = $2 OR (r.swap_with = $2 AND r.status = 'colleague')) AND (r.status IN ('colleague', 'waiting') OR r.created_at > now() - interval '60 days') ORDER BY r.created_at DESC LIMIT 50`
      : `${REQUESTS} WHERE r.clinic_id = $1 AND $2::uuid IS NOT NULL AND r.status = 'waiting' ORDER BY r.day, r.created_at`, [clinic.id, user.id]);
  return rows.map((r) => ({
    id: r.id, day: r.on_day, person: r.person, me: r.clinic_user_id === user.id, wants: wanted(r), reason: r.reason, status: r.status, statusLabel: STATUS[r.status], answer: r.answer, decidedBy: r.decider,
    can: { decide: r.status === 'waiting' && mayDecide(user, r), agree: r.status === 'colleague' && r.swap_with === user.id, withdraw: ['colleague', 'waiting'].includes(r.status) && r.clinic_user_id === user.id },
  }));
}
/** Nobody approves a change they asked for or swap in, except the owner. */
const mayDecide = (user, r) => can(user, 'hr.shifts') && (user.role === 'owner' || (r.clinic_user_id !== user.id && r.swap_with !== user.id));

export async function askChange(ctx, body) {
  hrFor(ctx);
  const { clinic, user } = ctx;
  const today = clinicToday(clinic);
  const e = {};
  const reason = textOf(body?.reason, 300, 'reason', e, 'Say why');
  if (!isDay(body?.day) || body.day < today) e.day = 'Choose today or later';
  else if (body.day > addDays(today, 366)) e.day = 'Up to a year ahead';
  if (!['shift', 'off', 'swap'].includes(body?.kind)) e.kind = 'Choose what you want';
  const shift = body?.kind === 'shift' ? (await shiftsOf(clinic)).find((s) => s.id === body.shift) : null;
  if (body?.kind === 'shift' && !shift) e.shift = 'Choose a shift';
  const all = await workers(clinic);
  const mate = body?.kind === 'swap' ? all.find((p) => p.id === body.with && p.id !== user.id && p.status === 'active') : null;
  if (body?.kind === 'swap' && !mate) e.with = 'Choose a colleague';
  throwIf(e);
  const me = all.find((p) => p.id === user.id);
  const cal = await loadCalendar(clinic, body.day, body.day);
  const mineNow = plannedOn(cal, me, body.day);
  if (mineNow.leave) throw validationError({ day: 'You’re on leave that day' });
  if (body.kind === 'off' && !mineNow.expected.length) throw validationError({ kind: 'You’re already off that day' });
  if (mate) {
    const theirs = plannedOn(cal, mate, body.day);
    if (theirs.leave) throw validationError({ with: `${mate.name} is on leave that day` });
    if (timesOf(theirs.expected) === timesOf(mineNow.expected)) throw validationError({ with: 'You both have the same hours that day' });
  }
  return tx(async (t) => {
    const status = mate ? 'colleague' : 'waiting';
    const { rows: [r] } = await t.query(
      `INSERT INTO hr_shift_requests (clinic_id, clinic_user_id, day, kind, shift_id, swap_with, reason, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING id`,
      [clinic.id, user.id, body.day, body.kind, shift?.id ?? null, mate?.id ?? null, reason, status]);
    if (!r) throw validationError({ day: 'You already asked for a change that day' });
    const words = wanted({ kind: body.kind, colleague: mate?.name, shift_name: shift?.name, starts: shift?.from, ends: shift?.to });
    await log(t, ctx, 'shift_asked', { id: user.id, name: me.name }, { day: body.day, wants: words, reason });
    if (mate) await notify(t, clinic.id, [mate.id], { kind: 'shift.request', title: `${me.name} asks to swap shifts with you`, body: `${dayName(body.day)}: ${reason}`, path: 'my-hr?tab=shifts' }, user.id);
    else await tellPlanners(t, clinic, { person: me.name, on_day: body.day, words, by: user.id, not: [] });
    return { message: mate ? `Sent to ${mate.name}, then for approval.` : 'Sent for approval.' };
  });
}
const tellPlanners = async (t, clinic, { person, on_day: day, words, by, not }) => notify(t, clinic.id, (await planners(clinic, t)).filter((id) => !not.includes(id)), {
  kind: 'shift.request', title: `${person} asks for a shift change`, body: `${dayName(day)}: ${words}`, path: `hr/shifts?week=${mondayOf(day)}`,
}, by);

async function loadRequest(t, clinic, id, status) {
  const r = isUuid(id) ? (await t.query(`${REQUESTS} WHERE r.id = $1 AND r.clinic_id = $2 FOR UPDATE OF r`, [id, clinic.id])).rows[0] : null;
  if (!r) throw missing('request');
  if (!status.includes(r.status)) throw wrong(r.status === 'withdrawn' ? 'This request was withdrawn.' : 'This request was already answered.');
  return r;
}
const settle = (t, id, status, user, answer = '') => t.query('UPDATE hr_shift_requests SET status = $2, decided_by = $3, answer = $4, decided_at = now() WHERE id = $1', [id, status, user.id, answer]);

/** The colleague agrees to a swap (it then goes for approval), or doesn't. */
export async function answerSwap(ctx, id, body) {
  hrFor(ctx);
  const { clinic, user } = ctx;
  return tx(async (t) => {
    const r = await loadRequest(t, clinic, id, ['colleague']);
    if (r.swap_with !== user.id) throw deny('this request');
    if (body?.agree === true) {
      await t.query(`UPDATE hr_shift_requests SET status = 'waiting' WHERE id = $1`, [r.id]);
      await tellPlanners(t, clinic, { ...r, words: `${wanted(r)}, who agrees`, by: user.id, not: [r.clinic_user_id] });
      return { message: 'You agreed. It now needs approval.' };
    }
    await settle(t, r.id, 'declined', user);
    await notify(t, clinic.id, [r.clinic_user_id], { kind: 'shift.decided', title: `${r.colleague} can’t swap shifts`, body: dayName(r.on_day), path: 'my-hr?tab=shifts' }, user.id);
    return { message: 'You turned the swap down.' };
  });
}

export async function decideChange(ctx, id, body) {
  hrFor(ctx, 'hr.shifts', 'planning shifts');
  const { clinic, user } = ctx;
  const approve = body?.approve === true;
  const e = {};
  const answer = textOf(body?.answer, 300, 'answer', e, approve ? null : 'Say why');
  throwIf(e);
  const today = clinicToday(clinic);
  const done = await tx(async (t) => {
    const r = await loadRequest(t, clinic, id, ['waiting']);
    if (!mayDecide(user, r)) throw deny('deciding your own request');
    if (approve) {
      if (r.on_day < today) throw wrong('That day has passed. Decline it instead.');
      let changes;
      if (r.kind === 'swap') {
        const all = await workers(clinic, t);
        const cal = await loadCalendar(clinic, r.on_day, r.on_day, t);
        const [a, b] = [all.find((p) => p.id === r.clinic_user_id), all.find((p) => p.id === r.swap_with)];
        if (!a || !b) throw wrong('One of them has left the clinic. Decline it instead.');
        const [x, y] = [plannedOn(cal, a, r.on_day), plannedOn(cal, b, r.on_day)];
        if (x.leave || y.leave) throw wrong('One of them is on leave that day now. Decline it instead.');
        changes = [{ person: a.id, day: r.on_day, set: 'off', sessions: y.expected }, { person: b.id, day: r.on_day, set: 'off', sessions: x.expected }];
      } else if (r.kind === 'shift' && r.shift_gone) throw wrong('That shift was removed. Decline it instead.');
      else changes = [{ person: r.clinic_user_id, day: r.on_day, set: r.kind === 'off' ? 'off' : r.shift_id }];
      await planDays(t, ctx, changes, today, true);
    }
    await settle(t, r.id, approve ? 'approved' : 'declined', user, answer);
    await log(t, ctx, approve ? 'shift_approved' : 'shift_declined', { id: r.clinic_user_id, name: r.person }, { day: r.on_day, wants: wanted(r), ...(answer ? { answer } : {}) });
    await notify(t, clinic.id, [r.clinic_user_id, ...(r.swap_with ? [r.swap_with] : [])], {
      kind: 'shift.decided', title: approve ? 'The shift change is approved' : 'The shift change was declined', body: [`${dayName(r.on_day)}: ${wanted(r)}`, answer].filter(Boolean).join(' · '), path: `my-hr?tab=shifts&week=${mondayOf(r.on_day)}`,
    }, user.id);
    return r;
  });
  return { message: approve ? `Approved: ${done.person}, ${dayName(done.on_day)}.` : 'Declined.', outside: approve ? (await outsideHoursFor(clinic, user, {})).length : 0 };
}
export async function withdrawChange(ctx, id) {
  hrFor(ctx);
  return tx(async (t) => {
    const r = await loadRequest(t, ctx.clinic, id, ['colleague', 'waiting']);
    if (r.clinic_user_id !== ctx.user.id) throw deny('this request');
    await settle(t, r.id, 'withdrawn', ctx.user);
    return { message: 'Request withdrawn.' };
  });
}
export const changesWaiting = async (clinic, user) => (can(user, 'hr.shifts')
  ? (await query(`SELECT count(*)::int AS n FROM hr_shift_requests WHERE clinic_id = $1 AND status = 'waiting' AND day >= $4::date AND ($2 OR (clinic_user_id <> $3 AND swap_with IS DISTINCT FROM $3))`, [clinic.id, user.role === 'owner', user.id, clinicToday(clinic)])).rows[0].n : 0);
