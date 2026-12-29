// Correction requests: staff ask for a wrong day of their attendance to be put right, and whoever may correct it accepts
// (which corrects the day) or declines with a reason. Nobody decides their own; those of people who manage the clinic go
// to the owner. The times are checked when they are asked for, and again against the day as it is when they are accepted.
import { z } from 'zod';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, conflict, parse, validationError } from '../lib/http.js';
import { deny, missing } from '../lib/records.js';
import { localParts } from '../lib/zonedTime.js';
import {
  askedWords, changeOf, correctorsOf, corrects, dayDetail, dayName, dayRow, ensureDay, entriesSchema, lockPerson, mayCorrect, person, planDay, recordProblem, requireOn, savePlan, wordsOf,
} from './attendance.js';
import { notify } from './notifications.js';
import { isUuid } from './overview.js';
import { clinicToday } from './staff.js';

const ASKED = `SELECT r.id, r.clinic_user_id, to_char(r.day, 'YYYY-MM-DD') AS day, r.entries, r.reason, r.status, r.created_at FROM attendance_requests r`;
/** The checks are worded for whoever corrects someone else. */
const toYou = (s) => s.replace(/^They /, 'You ');

const schema = z.object({
  day: z.string({ error: 'Choose the day' }).regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the day'),
  entries: entriesSchema.min(1, 'Add the times you worked'),
  reason: z.string({ error: 'Say what went wrong' }).trim().min(3, 'Say what went wrong').max(300, 'Use at most 300 characters'),
});

/** POST /attendance/requests { day, entries, reason }: the person's own day. */
export async function askCorrection(ctx, body) {
  const { clinic, user, ip } = ctx;
  requireOn(clinic);
  if (user.role === 'support') throw deny('attendance');
  const v = parse(schema, body);
  if (v.day > clinicToday(clinic) || Number.isNaN(Date.parse(`${v.day}T00:00:00Z`))) throw missing('day');
  await tx(async (t) => {
    await lockPerson(t, user.id);
    const p = await person(clinic, user.id, t);
    if (mayCorrect(user, p)) throw conflict('You can correct this day yourself.');
    const d = await dayRow(t, p.id, v.day);
    const problem = recordProblem(clinic, p, v.day, d);
    if (problem) throw new HttpError(problem.status, problem.code, toYou(problem.message));
    const plan = await planDay(t, clinic, p, v.day, d ?? null, v.entries);
    // Without a check-out only while they are checked in: it is then taken from when they check out.
    const working = plan.before.some((e) => !e.out && !e.missed);
    v.entries.forEach((e, i) => { if (!e.out && !working) plan.fields[`entries.${i}`] ??= 'Enter the check-out time'; });
    if (Object.keys(plan.fields).length) throw validationError(Object.fromEntries(Object.entries(plan.fields).map(([k, m]) => [k, toYou(m)])));
    const change = changeOf(clinic, d, plan);
    if (change.from === change.to) throw validationError({ _: 'These are the times already recorded.' }, 'These are the times already recorded.');
    const { rowCount } = await t.query(
      `INSERT INTO attendance_requests (clinic_id, clinic_user_id, day, entries, reason) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (clinic_user_id, day) WHERE status = 'waiting' DO NOTHING`,
      [clinic.id, p.id, v.day, JSON.stringify(v.entries), v.reason],
    );
    if (!rowCount) throw conflict('You already asked for this day to be corrected. Take that request back first.');
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'attendance.requested', clinicId: clinic.id, targetType: 'clinic_user', targetId: p.id, meta: { name: p.name, day: v.day, ...change, reason: v.reason }, ip }, t);
    await notify(t, clinic.id, await correctorsOf(clinic, p, t), {
      kind: 'attendance.request', title: `${p.name} asks to correct ${dayName(v.day)}`, body: `${change.from} → ${change.to} · ${v.reason}`, path: 'attendance?tab=requests',
    }, user.id);
  });
  return dayDetail(clinic, user, user.id, v.day);
}

/** GET /attendance/requests: those waiting that this person may decide, oldest first. */
export async function waitingRequests(clinic, user) {
  requireOn(clinic);
  if (!corrects(user)) throw deny('correction requests');
  const rows = [];
  for (const r of (await query(`${ASKED} WHERE r.clinic_id = $1 AND r.status = 'waiting' ORDER BY r.created_at, r.id`, [clinic.id])).rows) {
    const p = await person(clinic, r.clinic_user_id);
    if (!mayCorrect(user, p)) continue;
    const d = await dayRow({ query }, p.id, r.day);
    rows.push({
      id: r.id, date: r.day, person: { id: p.id, name: p.name }, recorded: wordsOf(d?.entries ?? [], d?.marked, clinic.timezone || 'UTC'), asked: askedWords(r.entries), reason: r.reason, at: r.created_at,
    });
  }
  return { rows };
}

/** What they asked for, with what happened since: the check-out they hadn't made yet, and later check-ins. */
function nowWanted(r, d, tz) {
  const time = (at) => localParts(at, tz).time;
  const asked = new Date(r.created_at);
  const list = d?.entries ?? [];
  const open = list.find((e) => new Date(e.in) <= asked && (!e.out || new Date(e.out) > asked));
  const since = list.filter((e) => new Date(e.in) > asked).map((e) => ({ in: time(e.in), out: e.out ? time(e.out) : '', missed: e.missed }));
  return [...r.entries.map((e) => (e.out ? e : { ...e, out: open?.out ? time(open.out) : '', missed: !!open?.missed })), ...since];
}

const decision = z.object({ accept: z.boolean({ error: 'Accept or decline it' }), answer: z.string().trim().max(300, 'Use at most 300 characters').default('') });

/** POST /attendance/requests/:id/decide { accept, answer }. */
export async function decideRequest(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  requireOn(clinic);
  if (!corrects(user)) throw deny('correction requests');
  const v = parse(decision, body);
  if (!v.accept && v.answer.length < 3) throw validationError({ answer: 'Say why it is declined' });
  const mine = `${ASKED} WHERE r.id = $1 AND r.clinic_id = $2`;
  const found = isUuid(id) && (await query(mine, [id, clinic.id])).rows[0];
  if (!found) throw missing('request');
  return tx(async (t) => {
    await lockPerson(t, found.clinic_user_id); // the person first, as everywhere their day is changed
    const r = (await t.query(`${mine} FOR UPDATE`, [id, clinic.id])).rows[0];
    const p = await person(clinic, r.clinic_user_id, t);
    if (!mayCorrect(user, p)) throw new HttpError(403, 'OWNER_ONLY', p.id === user.id ? 'You can’t decide your own request. Ask the owner.' : 'Only the owner can decide a request of someone who manages the clinic.');
    if (r.status !== 'waiting') throw conflict('This request was already answered or taken back.');
    await t.query('UPDATE attendance_requests SET status = $2, answer = $3, decided_by = $4, decided_at = now() WHERE id = $1', [r.id, v.accept ? 'accepted' : 'declined', v.accept ? '' : v.answer, user.id]);
    if (!v.accept) {
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'attendance.declined', clinicId: clinic.id, targetType: 'clinic_user', targetId: p.id, meta: { name: p.name, day: r.day, to: askedWords(r.entries), reason: v.answer }, ip }, t);
      await notify(t, clinic.id, [p.id], { kind: 'attendance.declined', title: `Declined: your correction for ${dayName(r.day)}`, body: v.answer, path: `attendance?day=${r.day}` }, user.id);
      return { id: r.id, person: p.name, day: r.day, accepted: false };
    }
    const d = await ensureDay(t, clinic, p, r.day);
    const plan = await planDay(t, clinic, p, r.day, d, nowWanted(r, d, clinic.timezone || 'UTC'));
    if (Object.keys(plan.fields).length) throw conflict(`${p.name}’s day has changed since they asked. Open it and correct it yourself, or decline this.`);
    await savePlan(t, ctx, p, r.day, d, plan, { reason: r.reason, asked: true });
    return { id: r.id, person: p.name, day: r.day, accepted: true };
  });
}

/** POST /attendance/requests/:id/withdraw: whoever asked takes it back. */
export async function withdrawRequest({ clinic, user }, id) {
  requireOn(clinic);
  const r = isUuid(id) && (await query(
    `UPDATE attendance_requests SET status = 'withdrawn', decided_at = now() WHERE id = $1 AND clinic_id = $2 AND clinic_user_id = $3 AND status = 'waiting' RETURNING to_char(day, 'YYYY-MM-DD') AS day`, [id, clinic.id, user.id])).rows[0];
  if (!r) throw conflict('This request was already answered or taken back.');
  return dayDetail(clinic, user, user.id, r.day);
}
