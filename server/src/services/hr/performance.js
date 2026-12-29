// Performance: goals, feedback and reviews. A review starts with the person's own words (or straight with the reviewer),
// the reviewer rates and shares it, and the person confirms they have read it. "Everyone's performance" sees all of it;
// a reviewer sees the reviews given to them; everyone sees their own, once shared.
import { query, tx } from '../../db.js';
import { can, deny, isDay, isUuid, missing, textOf } from '../../lib/records.js';
import { notify } from '../notifications.js';
import { clinicToday } from '../staff.js';
import { chosen, employees, hrFor, log, throwIf, wrong } from './kit.js';

export const AREAS = [{ key: 'quality', label: 'Quality of work' }, { key: 'care', label: 'Care for patients' }, { key: 'teamwork', label: 'Teamwork' }, { key: 'communication', label: 'Communication' }, { key: 'reliability', label: 'Reliability' }];
export const SCORES = ['', 'Needs a lot of work', 'Needs some work', 'Good', 'Very good', 'Excellent'];
const STATUS = { own: 'Waiting for their own words', review: 'With the reviewer', shared: 'Shared', closed: 'Done' };
const all = (user) => can(user, 'hr.reviews');

const GOALS = `SELECT g.*, to_char(g.due_on, 'YYYY-MM-DD') AS due, coalesce(u.display_name, u.name) AS person FROM hr_goals g JOIN clinic_users u ON u.id = g.clinic_user_id`;
const REVIEWS = `SELECT r.*, to_char(r.due_on, 'YYYY-MM-DD') AS due, coalesce(u.display_name, u.name) AS person, coalesce(v.display_name, v.name) AS reviewer
  FROM hr_reviews r JOIN clinic_users u ON u.id = r.clinic_user_id LEFT JOIN clinic_users v ON v.id = r.reviewer_id`;
const scoreOf = (ratings) => { const n = Object.values(ratings); return n.length ? Math.round((n.reduce((a, b) => a + b, 0) / n.length) * 10) / 10 : null; };

const goalJson = (g, user) => ({
  id: g.id, personId: g.clinic_user_id, person: g.person, title: g.title, details: g.details, dueOn: g.due, progress: g.progress, status: g.status,
  can: { edit: all(user) && (g.clinic_user_id !== user.id || user.role === 'owner'), progress: g.status === 'open' && (g.clinic_user_id === user.id || all(user)) },
});
/** The person sees the reviewer's part only once it is shared. */
function reviewJson(r, user) {
  const me = r.clinic_user_id === user.id;
  const open = ['shared', 'closed'].includes(r.status) || !me;
  return {
    id: r.id, personId: r.clinic_user_id, person: r.person, me, reviewer: r.reviewer, period: r.period, dueOn: r.due, status: r.status, statusLabel: STATUS[r.status], ownWords: r.own_words,
    ratings: open ? r.ratings : {}, score: open ? scoreOf(r.ratings) : null, strengths: open ? r.strengths : '', improve: open ? r.improve : '', answer: r.answer, sharedAt: r.shared_at,
    can: { ownWords: r.status === 'own' && me, review: ['own', 'review'].includes(r.status) && r.reviewer_id === user.id, close: r.status === 'shared' && me, remove: all(user) && !me && ['own', 'review'].includes(r.status) },
  };
}

/** GET /hr/performance (everyone's) or /my-hr/performance (`mine`: the person's own, and the reviews they are to write). */
export async function performancePage(ctx, q = {}, mine = false) {
  hrFor(ctx, mine ? null : 'hr.reviews', 'everyone’s performance');
  const { clinic, user } = ctx;
  const who = mine ? user.id : isUuid(q.person) ? q.person : null;
  const args = [clinic.id, who];
  const [reviews, goals, feedback] = await Promise.all([
    query(`${REVIEWS} WHERE r.clinic_id = $1 AND ($2::uuid IS NULL OR r.clinic_user_id = $2 ${mine ? 'OR r.reviewer_id = $2' : ''}) ORDER BY r.status IN ('shared', 'closed'), r.due_on NULLS LAST, r.created_at DESC LIMIT 300`, args),
    query(`${GOALS} WHERE g.clinic_id = $1 AND ($2::uuid IS NULL OR g.clinic_user_id = $2) ORDER BY g.status <> 'open', g.due_on NULLS LAST, g.created_at DESC LIMIT 300`, args),
    query(`SELECT f.id, f.clinic_user_id AS "personId", coalesce(u.display_name, u.name) AS person, coalesce(v.display_name, v.name) AS "from", f.body, f.hr_only AS "hrOnly", f.created_at AS at
             FROM hr_feedback f JOIN clinic_users u ON u.id = f.clinic_user_id LEFT JOIN clinic_users v ON v.id = f.from_id
            WHERE f.clinic_id = $1 AND ($2::uuid IS NULL OR f.clinic_user_id = $2) AND (NOT f.hr_only OR ($3 AND (f.clinic_user_id <> $4 OR $5))) ORDER BY f.created_at DESC LIMIT 200`, [...args, !mine, user.id, user.role === 'owner']),
  ]);
  return {
    today: clinicToday(clinic), areas: AREAS, scores: SCORES, reviews: reviews.rows.map((r) => reviewJson(r, user)), goals: goals.rows.map((g) => goalJson(g, user)), feedback: feedback.rows,
    people: (await employees(clinic)).filter((p) => p.status === 'active').map((p) => ({ id: p.id, name: p.name, reportsTo: p.reports_to, me: p.id === user.id })),
  };
}

/** Nobody but the owner sets goals or starts reviews for themselves. */
const notSelf = (user, p) => { if (p.id === user.id && user.role !== 'owner') throw deny('doing this for yourself'); };

export async function saveGoal(ctx, id, body) {
  hrFor(ctx, 'hr.reviews', 'setting goals');
  const { clinic, user } = ctx;
  const e = {};
  const v = { title: textOf(body?.title, 120, 'title', e, 'Enter the goal'), details: textOf(body?.details, 500, 'details', e), due: body?.dueOn || null };
  if (v.due && !isDay(v.due)) e.dueOn = 'Enter a date';
  if (id && !['open', 'done', 'dropped'].includes(body?.status)) e.status = 'Choose one';
  throwIf(e);
  const g = id ? (await query(`${GOALS} WHERE g.id = $1 AND g.clinic_id = $2`, [id, clinic.id])).rows[0] : null;
  if (id && !g) throw missing('goal');
  const p = g ? { id: g.clinic_user_id, name: g.person } : await chosen(clinic, body?.person, 'person');
  notSelf(user, p);
  await tx(async (t) => {
    if (g) await t.query(`UPDATE hr_goals SET title = $2, details = $3, due_on = $4, status = $5, progress = CASE WHEN $5 = 'done' THEN 100 ELSE progress END, updated_at = now() WHERE id = $1`, [g.id, v.title, v.details, v.due, body.status]);
    else await t.query('INSERT INTO hr_goals (clinic_id, clinic_user_id, title, details, due_on, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [clinic.id, p.id, v.title, v.details, v.due, user.id]);
    await log(t, ctx, 'goal_saved', p, { goal: v.title });
    await notify(t, clinic.id, [p.id], { kind: 'goal', title: g ? 'A goal of yours changed' : 'You have a new goal', body: v.title, path: 'my-hr?tab=performance' }, user.id);
  });
  return { ok: true };
}
/** How far along: the person themselves, or whoever sets goals. At 100% it is done. */
export async function goalProgress(ctx, id, body) {
  hrFor(ctx);
  const { clinic, user } = ctx;
  const g = (await query(`${GOALS} WHERE g.id = $1 AND g.clinic_id = $2`, [id, clinic.id])).rows[0];
  if (!g || (g.clinic_user_id !== user.id && !all(user))) throw missing('goal');
  if (g.status !== 'open') throw wrong('This goal is closed.');
  const n = Number(body?.progress);
  if (!Number.isInteger(n) || n < 0 || n > 100) throwIf({ progress: 'Enter 0 to 100' });
  await tx(async (t) => {
    await t.query(`UPDATE hr_goals SET progress = $2, status = CASE WHEN $2 = 100 THEN 'done' ELSE 'open' END, updated_at = now() WHERE id = $1`, [g.id, n]);
    if (n === 100) await notify(t, clinic.id, [g.created_by], { kind: 'goal', title: `${g.person} reached a goal`, body: g.title, path: `hr/performance?person=${g.clinic_user_id}` }, user.id);
  });
  return { ok: true };
}

export async function giveFeedback(ctx, body) {
  hrFor(ctx, 'hr.reviews', 'giving feedback');
  const { clinic, user } = ctx;
  const e = {};
  const text = textOf(body?.body, 1000, 'body', e, 'Write the feedback');
  throwIf(e);
  const p = await chosen(clinic, body?.person, 'person');
  notSelf(user, p);
  const hidden = body?.hrOnly === true;
  await tx(async (t) => {
    await t.query('INSERT INTO hr_feedback (clinic_id, clinic_user_id, from_id, body, hr_only) VALUES ($1, $2, $3, $4, $5)', [clinic.id, p.id, user.id, text, hidden]);
    await log(t, ctx, 'feedback_given', p);
    if (!hidden) await notify(t, clinic.id, [p.id], { kind: 'staff.feedback', title: `Feedback from ${user.name}`, body: text, path: 'my-hr?tab=performance' }, user.id);
  });
  return { ok: true };
}

export async function startReview(ctx, body) {
  hrFor(ctx, 'hr.reviews', 'starting reviews');
  const { clinic, user } = ctx;
  const e = {};
  const period = textOf(body?.period, 60, 'period', e, 'Say what it covers, e.g. July to December 2026');
  const due = body?.dueOn || null;
  if (due && (!isDay(due) || due < clinicToday(clinic))) e.dueOn = 'Choose today or later';
  throwIf(e);
  const p = await chosen(clinic, body?.person, 'person');
  const reviewer = await chosen(clinic, body?.reviewer, 'reviewer', 'Choose who reviews them');
  notSelf(user, p);
  if (reviewer.id === p.id) throwIf({ reviewer: 'Choose someone else: nobody reviews themselves' });
  const own = body?.ownWords !== false;
  await tx(async (t) => {
    await t.query('INSERT INTO hr_reviews (clinic_id, clinic_user_id, reviewer_id, period, due_on, status, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [clinic.id, p.id, reviewer.id, period, due, own ? 'own' : 'review', user.id]);
    await log(t, ctx, 'review_started', p, { period, reviewer: reviewer.name });
    if (own) await notify(t, clinic.id, [p.id], { kind: 'review', title: 'Your review has started', body: `${period}. Write your own part first.`, path: 'my-hr?tab=performance' }, user.id);
    else await askReviewer(t, clinic, { reviewer_id: reviewer.id, person: p.name, period }, user);
  });
  return { ok: true };
}
const askReviewer = (t, clinic, r, user) => notify(t, clinic.id, [r.reviewer_id], { kind: 'review', title: `${r.person}’s review is ready for you to write`, body: r.period, path: 'my-hr?tab=performance' }, user.id);

async function loadReview(t, clinic, id) {
  const r = (await t.query(`${REVIEWS} WHERE r.id = $1 AND r.clinic_id = $2 FOR UPDATE OF r`, [id, clinic.id])).rows[0];
  if (!r) throw missing('review');
  return r;
}
/** The person writes about their own work; then it is the reviewer's turn. */
export async function writeOwn(ctx, id, body) {
  hrFor(ctx);
  const e = {};
  const text = textOf(body?.ownWords, 2000, 'ownWords', e, 'Write a few lines about your work');
  throwIf(e);
  return tx(async (t) => {
    const r = await loadReview(t, ctx.clinic, id);
    if (r.clinic_user_id !== ctx.user.id) throw missing('review');
    if (r.status !== 'own') throw wrong('This part was already sent.');
    await t.query(`UPDATE hr_reviews SET own_words = $2, status = 'review' WHERE id = $1`, [r.id, text]);
    await askReviewer(t, ctx.clinic, r, ctx.user);
    return { ok: true };
  });
}
/** The reviewer saves their part, and shares it when `share`: from then on it doesn't change. */
export async function writeReview(ctx, id, body) {
  hrFor(ctx);
  const { clinic, user } = ctx;
  const share = body?.share === true;
  const e = {};
  const v = { strengths: textOf(body?.strengths, 2000, 'strengths', e, share ? 'Say what went well' : null), improve: textOf(body?.improve, 2000, 'improve', e) };
  const ratings = {};
  for (const a of AREAS) {
    const n = Number(body?.ratings?.[a.key]);
    if (Number.isInteger(n) && n >= 1 && n <= 5) ratings[a.key] = n;
  }
  if (share && !Object.keys(ratings).length) e.ratings = 'Rate at least one part of their work';
  throwIf(e);
  return tx(async (t) => {
    const r = await loadReview(t, clinic, id);
    if (r.reviewer_id !== user.id) throw deny('writing this review');
    if (!['own', 'review'].includes(r.status)) throw wrong('This review was already shared.');
    await t.query(`UPDATE hr_reviews SET ratings = $2, strengths = $3, improve = $4, status = CASE WHEN $5 THEN 'shared' ELSE status END, shared_at = CASE WHEN $5 THEN now() END WHERE id = $1`, [r.id, JSON.stringify(ratings), v.strengths, v.improve, share]);
    if (share) {
      await log(t, ctx, 'review_shared', { id: r.clinic_user_id, name: r.person }, { period: r.period });
      await notify(t, clinic.id, [r.clinic_user_id], { kind: 'review', title: 'Your review is ready to read', body: r.period, path: 'my-hr?tab=performance' }, user.id);
    }
    return { ok: true };
  });
}
/** The person has read it, with an answer if they like. */
export async function closeReview(ctx, id, body) {
  hrFor(ctx);
  const e = {};
  const answer = textOf(body?.answer, 1000, 'answer', e);
  throwIf(e);
  return tx(async (t) => {
    const r = await loadReview(t, ctx.clinic, id);
    if (r.clinic_user_id !== ctx.user.id) throw missing('review');
    if (r.status !== 'shared') throw wrong('This review isn’t waiting for you.');
    await t.query(`UPDATE hr_reviews SET answer = $2, status = 'closed' WHERE id = $1`, [r.id, answer]);
    await notify(t, ctx.clinic.id, [r.reviewer_id], { kind: 'review', title: `${r.person} read their review`, body: answer || r.period, path: 'my-hr?tab=performance', priority: 'normal' }, ctx.user.id);
    return { ok: true };
  });
}
export async function removeReview(ctx, id) {
  hrFor(ctx, 'hr.reviews', 'removing reviews');
  return tx(async (t) => {
    const r = await loadReview(t, ctx.clinic, id);
    if (!reviewJson(r, ctx.user).can.remove) throw wrong('A shared review stays on the record.');
    await t.query('DELETE FROM hr_reviews WHERE id = $1', [r.id]);
    await log(t, ctx, 'review_removed', { id: r.clinic_user_id, name: r.person }, { period: r.period });
    return { ok: true };
  });
}
/** Reviews waiting for this person: to write their own part, to review someone, or to read. */
export const reviewsWaiting = async (clinic, user) => (await query(
  `SELECT count(*)::int AS n FROM hr_reviews WHERE clinic_id = $1 AND ((clinic_user_id = $2 AND status IN ('own', 'shared')) OR (reviewer_id = $2 AND status = 'review'))`, [clinic.id, user.id])).rows[0].n;
