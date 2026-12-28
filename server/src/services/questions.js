// "Ask the clinic": a patient writes from the portal, the people who reply to patient messages (messages.reply; own:
// their own patients) answer in the clinic app. The answer waits in the portal; the patient gets an email or message
// that there is one, never what it says. A clinic can switch questions off.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { sendFirst } from './messages.js';
import { notify } from './notifications.js';
import { clinicReplied } from './notifyEvents.js';
import { ownIds, whoMay } from './ownScope.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const MAX = 2000;
const PER_DAY = 20;
export const questionsOn = (clinic) => clinic.settings?.patientQuestions !== false;

function textOf(v) {
  const s = String(v ?? '').trim();
  if (!s) throw validationError({ text: 'Write your message' });
  if (s.length > MAX) throw validationError({ text: `Use at most ${MAX} characters` });
  return s;
}
const SEEN_BY = (n) => `($${n}::uuid[] IS NULL OR EXISTS (SELECT 1 FROM appointments oa WHERE oa.clinic_id = m.clinic_id AND oa.patient_id = m.patient_id AND oa.practitioner_id = ANY($${n})))`;

// ---------------------------------------------------------------- the patient's side
/** The people on the account with the clinics they are a patient of. */
async function placesOf(account) {
  return (await query(
    `SELECT p.id AS patient_id, p.name AS patient, p.relation, c.* FROM patients p JOIN clinic_patients cp ON cp.patient_id = p.id JOIN clinics c ON c.id = cp.clinic_id
      WHERE p.account_id = $1 AND p.removed_at IS NULL AND c.status = 'active' ORDER BY p.relation <> 'self', p.created_at, c.display_name`,
    [account.id],
  )).rows;
}

/** GET /portal/messages */
export async function myQuestions(account) {
  const places = await placesOf(account);
  const ids = [...new Set(places.map((p) => p.patient_id))];
  const rows = ids.length ? (await query(
    `SELECT m.*, coalesce(u.display_name, u.name) AS author FROM patient_messages m LEFT JOIN clinic_users u ON u.id = m.author_id
      WHERE m.patient_id = ANY($1) ORDER BY m.created_at DESC LIMIT 500`, [ids],
  )).rows.reverse() : [];
  const threads = places.map((p) => {
    const mine = rows.filter((m) => m.clinic_id === p.id && m.patient_id === p.patient_id);
    return {
      slug: p.slug, clinic: p.display_name, phone: p.phone, patientId: p.patient_id, patient: p.patient, self: p.relation === 'self', open: questionsOn(p),
      unread: mine.filter((m) => !m.from_patient && !m.read_at).length,
      messages: mine.map((m) => ({ id: m.id, mine: m.from_patient, text: m.body, at: m.created_at, by: m.from_patient ? null : m.author })),
    };
  }).filter((t) => t.open || t.messages.length);
  const last = (t) => new Date(t.messages.at(-1)?.at ?? 0).getTime();
  threads.sort((a, b) => last(b) - last(a));
  return { threads, unread: threads.reduce((s, t) => s + t.unread, 0) };
}

async function placeOf(account, body) {
  const p = (await placesOf(account)).find((x) => x.slug === body?.clinic && x.patient_id === body?.patientId);
  if (!p) throw new HttpError(404, 'NOT_FOUND', 'That clinic isn’t one of yours.');
  return p;
}

/** POST /portal/messages { clinic, patientId, text } */
export async function ask(account, body = {}, ip = null) {
  const c = await placeOf(account, body);
  if (!questionsOn(c)) throw new HttpError(409, 'QUESTIONS_OFF', `${c.display_name} doesn’t take questions here. Call ${c.phone}.`);
  const text = textOf(body.text);
  const id = await tx(async (t) => {
    await t.query(`SELECT pg_advisory_xact_lock(hashtext('ask:' || $1))`, [account.id]);
    const sent = (await t.query(
      `SELECT count(*)::int AS n FROM patient_messages m JOIN patients p ON p.id = m.patient_id WHERE p.account_id = $1 AND m.from_patient AND m.created_at > now() - interval '1 day'`, [account.id],
    )).rows[0].n;
    if (sent >= PER_DAY) throw new HttpError(429, 'TOO_MANY', `You’ve sent ${PER_DAY} messages today. Call the clinic on ${c.phone}.`);
    // The people who reply hear of the first message of a round, not of each line.
    const waiting = (await t.query('SELECT 1 FROM patient_messages WHERE clinic_id = $1 AND patient_id = $2 AND from_patient AND handled_at IS NULL LIMIT 1', [c.id, c.patient_id])).rowCount;
    const m = (await t.query('INSERT INTO patient_messages (clinic_id, patient_id, from_patient, body) VALUES ($1, $2, true, $3) RETURNING id', [c.id, c.patient_id, text])).rows[0];
    await audit({ actorType: 'patient', actorId: account.id, action: 'message.question_asked', clinicId: c.id, targetType: 'patient', targetId: c.patient_id, ip }, t);
    if (!waiting) {
      await notify(t, c.id, await repliers(t, c.id, c.patient_id), {
        kind: 'question', title: `${c.patient} asked a question`, body: 'Waiting for an answer in Patient questions.', path: `questions/${c.patient_id}`,
      });
    }
    return m.id;
  });
  return { id };
}

/** Who may answer this patient: everyone with messages.reply for all, and the patient's own practitioners and assistants. */
async function repliers(t, clinicId, patientId) {
  const seenBy = (await t.query('SELECT DISTINCT practitioner_id FROM appointments WHERE clinic_id = $1 AND patient_id = $2', [clinicId, patientId])).rows.map((r) => r.practitioner_id);
  return whoMay(t, clinicId, 'messages.reply', seenBy);
}

/** POST /portal/messages/read { clinic, patientId } */
export async function questionsRead(account, body = {}) {
  const c = await placeOf(account, body);
  await query('UPDATE patient_messages SET read_at = now() WHERE clinic_id = $1 AND patient_id = $2 AND NOT from_patient AND read_at IS NULL', [c.id, c.patient_id]);
  return { ok: true };
}

// ---------------------------------------------------------------- the clinic's side
async function scopeOf(user) {
  const s = user.permissions?.['messages.reply'];
  if (s === 'all') return null;
  if (s === 'own') return ownIds(user);
  throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include replying to patient messages.');
}

/** GET /questions?show=waiting|all: conversations, those waiting longest first. */
export async function questionList(clinic, user, q = {}) {
  const own = await scopeOf(user);
  const rows = (await query(
    `SELECT m.patient_id, p.name, p.patient_no, count(*) FILTER (WHERE m.from_patient AND m.handled_at IS NULL)::int AS waiting,
            min(m.created_at) FILTER (WHERE m.from_patient AND m.handled_at IS NULL) AS since, max(m.created_at) AS last_at,
            (array_agg(m.body ORDER BY m.created_at DESC))[1] AS last, (array_agg(m.from_patient ORDER BY m.created_at DESC))[1] AS last_mine
       FROM patient_messages m JOIN patients p ON p.id = m.patient_id
      WHERE m.clinic_id = $1 AND p.removed_at IS NULL AND ${SEEN_BY(2)}
      GROUP BY m.patient_id, p.name, p.patient_no`,
    [clinic.id, own],
  )).rows;
  const all = q.show === 'all';
  const list = rows.filter((r) => all || r.waiting > 0).sort((a, b) => (all ? new Date(b.last_at) - new Date(a.last_at) : new Date(a.since) - new Date(b.since))).slice(0, 200);
  return {
    on: questionsOn(clinic), canSwitch: !!user.canManageSetup, waiting: rows.filter((r) => r.waiting > 0).length, total: rows.length,
    threads: list.map((r) => ({ patientId: r.patient_id, name: r.name, patientNo: r.patient_no, waiting: r.waiting, since: r.since, lastAt: r.last_at, last: r.last.slice(0, 140), fromPatient: r.last_mine })),
  };
}

async function threadPatient(clinic, user, patientId) {
  const own = await scopeOf(user);
  const p = isUuid(patientId) && (await query(
    `SELECT p.id, p.name, p.patient_no, p.account_id FROM patients p JOIN clinic_patients m ON m.patient_id = p.id
      WHERE m.clinic_id = $1 AND p.id = $2 AND p.removed_at IS NULL AND ${SEEN_BY(3)}`,
    [clinic.id, patientId, own],
  )).rows[0];
  if (!p) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that patient.');
  return p;
}

/** GET /questions/:patientId */
export async function questionThread(clinic, user, patientId) {
  const p = await threadPatient(clinic, user, patientId);
  const rows = (await query(
    `SELECT m.*, coalesce(u.display_name, u.name) AS author FROM patient_messages m LEFT JOIN clinic_users u ON u.id = m.author_id
      WHERE m.clinic_id = $1 AND m.patient_id = $2 ORDER BY m.created_at DESC LIMIT 200`, [clinic.id, p.id],
  )).rows.reverse();
  return {
    patient: { id: p.id, name: p.name, patientNo: p.patient_no }, canReply: !!p.account_id,
    messages: rows.map((m) => ({ id: m.id, fromPatient: m.from_patient, text: m.body, at: m.created_at, by: m.author, waiting: m.from_patient && !m.handled_at, read: !!m.read_at })),
  };
}

/** POST /questions/:patientId { text }: answers what is waiting; the patient is told there is a reply. */
export async function answer({ clinic, user, ip }, patientId, body = {}) {
  const p = await threadPatient(clinic, user, patientId);
  if (!p.account_id) throw new HttpError(409, 'NO_ACCOUNT', 'This patient no longer has a portal account, so they can’t read a reply there. Call them.');
  const text = textOf(body.text);
  await tx(async (t) => {
    await t.query('INSERT INTO patient_messages (clinic_id, patient_id, from_patient, author_id, body) VALUES ($1, $2, false, $3, $4)', [clinic.id, p.id, user.id, text]);
    await t.query('UPDATE patient_messages SET handled_at = now(), handled_by = $3 WHERE clinic_id = $1 AND patient_id = $2 AND from_patient AND handled_at IS NULL', [clinic.id, p.id, user.id]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'message.question_answered', clinicId: clinic.id, targetType: 'patient', targetId: p.id, ip }, t);
    await clinicReplied(t, clinic, p.id);
  });
  let told = null;
  try {
    told = await sendFirst(clinic, 'clinic_reply', { patientId: p.id, sentBy: user.id });
  } catch (err) {
    // The answer is saved and waits in the portal; only the notice couldn't go out.
    if (!(err instanceof HttpError)) console.error('[questions] notice failed:', err.message);
  }
  return { ...(await questionThread(clinic, user, p.id)), told };
}

/** POST /questions/:patientId/done: nothing to answer (a thank-you, or handled by phone). */
export async function questionDone({ clinic, user, ip }, patientId) {
  const p = await threadPatient(clinic, user, patientId);
  const { rowCount } = await query('UPDATE patient_messages SET handled_at = now(), handled_by = $3 WHERE clinic_id = $1 AND patient_id = $2 AND from_patient AND handled_at IS NULL', [clinic.id, p.id, user.id]);
  if (rowCount) await audit({ actorType: 'clinic_user', actorId: user.id, action: 'message.question_done', clinicId: clinic.id, targetType: 'patient', targetId: p.id, ip });
  return questionThread(clinic, user, p.id);
}

/** PUT /questions/settings { on } */
export async function switchQuestions({ clinic, user, ip }, body = {}) {
  if (!user.canManageSetup) throw new HttpError(403, 'FORBIDDEN', 'Only owners and managers can change this.');
  const on = body.on === true;
  await query(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{patientQuestions}', $2::jsonb), updated_at = now() WHERE id = $1`, [clinic.id, JSON.stringify(on)]);
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'message.questions_switched', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { note: on ? 'On' : 'Off' } });
  return { on };
}
