// The end-of-day summary email: the day's figures (patients seen, no-shows, cancellations, money by method, refunds,
// what is still unpaid, tomorrow's bookings) to the owner and the managers chosen in Clinic setup › Payments. Off until
// the clinic turns it on. It goes when a manager closes the day; if nobody has by the chosen hour, then, on a day that
// had appointments. Once per clinic and day (clinic_day_summaries). It holds no patient names.
import { z } from 'zod';
import { clinicAppLink, config } from '../config.js';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { renderEmail } from '../lib/emailTemplate.js';
import { parse, validationError } from '../lib/http.js';
import { sendEmail } from '../lib/messaging.js';
import { addDays, localParts, mins, zonedInstant } from '../lib/zonedTime.js';
import { dayRows, dueOf } from './billing.js';

const HOURS = ['17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00'];
const DEFAULTS = { on: false, at: '20:00', managers: [] };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const settingsOf = (clinic) => ({ ...DEFAULTS, ...(clinic.settings?.daySummary ?? {}) });

/** The people who can get it: the owner always does, managers when ticked. */
async function peopleOf(clinic) {
  return (await query(
    `SELECT id, coalesce(display_name, name) AS name, email, role FROM clinic_users
      WHERE clinic_id = $1 AND role IN ('owner', 'manager', 'admin') AND status = 'active' AND email IS NOT NULL ORDER BY role <> 'owner', 2`,
    [clinic.id],
  )).rows;
}

// ---------------------------------------------------------------- the setting
export async function summarySettings(clinic) {
  const s = settingsOf(clinic);
  const people = await peopleOf(clinic);
  return {
    on: s.on, at: s.at, hours: HOURS,
    owners: people.filter((p) => p.role === 'owner').map((p) => p.name),
    managers: people.filter((p) => p.role !== 'owner').map((p) => ({ id: p.id, name: p.name, on: s.managers.includes(p.id) })),
  };
}

export async function saveSummarySettings({ clinic, user, ip }, body) {
  const v = parse(z.object({ on: z.boolean(), at: z.string(), managers: z.array(z.string()).max(200).default([]) }), body ?? {});
  if (!HOURS.includes(v.at)) throw validationError({ at: 'Choose a time' });
  const before = settingsOf(clinic);
  const managers = (await peopleOf(clinic)).filter((p) => p.role !== 'owner');
  const next = { on: v.on, at: v.at, managers: managers.filter((p) => v.managers.includes(p.id)).map((p) => p.id) };
  const changed = [];
  if (before.on !== next.on) changed.push(`End-of-day summary turned ${next.on ? 'on' : 'off'}`);
  if (before.at !== next.at) changed.push(`Sent by ${next.at}`);
  for (const p of managers) {
    if (before.managers.includes(p.id) !== next.managers.includes(p.id)) changed.push(`${p.name} ${next.managers.includes(p.id) ? 'gets it' : 'no longer gets it'}`);
  }
  if (changed.length) {
    await tx(async (t) => {
      await t.query(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{daySummary}', $2::jsonb) WHERE id = $1`, [clinic.id, JSON.stringify(next)]);
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section: 'End-of-day summary', changed: changed.join('; ') } }, t);
    });
  }
  return { changed, ...(await summarySettings({ ...clinic, settings: { ...clinic.settings, daySummary: next } })) };
}

// ---------------------------------------------------------------- the figures
/** Appointments of a day that count: not holds, and not the old time of a booking that was moved. */
const REAL = `a.clinic_id = $1 AND a.starts_at >= $2 AND a.starts_at < $3 AND a.status NOT IN ('held', 'released')
  AND NOT (a.status = 'cancelled' AND a.cancel_reason IS NOT DISTINCT FROM 'Rescheduled')`;
const METHODS = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank', 'Bank transfer'], ['online', 'Online']];

async function figures(clinic, day) {
  const tz = clinic.timezone || 'UTC';
  const [from, to, after] = [day, addDays(day, 1), addDays(day, 2)].map((d) => zonedInstant(d, '00:00', tz));
  const [appts, next, rows, unpaid, close] = await Promise.all([
    query(
      `SELECT count(*)::int AS n, count(DISTINCT a.patient_id) FILTER (WHERE a.status IN ('in_treatment', 'completed'))::int AS seen,
              count(*) FILTER (WHERE a.status = 'no_show')::int AS no_shows, count(*) FILTER (WHERE a.status = 'cancelled')::int AS cancelled
         FROM appointments a WHERE ${REAL}`,
      [clinic.id, from, to],
    ),
    query(`SELECT count(*)::int AS n, min(a.starts_at) AS first FROM appointments a WHERE ${REAL} AND a.status <> 'cancelled'`, [clinic.id, to, after]),
    dayRows(clinic, day),
    query(`SELECT total, paid, refunded, credited FROM invoices WHERE clinic_id = $1 AND status = 'issued' AND issued_at >= $2 AND issued_at < $3`, [clinic.id, from, to]),
    query(
      `SELECT d.cash_counted, d.totals, coalesce(u.display_name, u.name) AS by_name FROM clinic_day_closes d LEFT JOIN clinic_users u ON u.id = d.closed_by WHERE d.clinic_id = $1 AND d.day = $2`,
      [clinic.id, day],
    ),
  ]);
  const counted = rows.filter((r) => r.counted);
  const sum = (list) => r2(list.reduce((s, r) => s + r.amount, 0));
  const owing = unpaid.rows.map(dueOf).filter((n) => n > 0.005);
  return {
    appointments: appts.rows[0].n, seen: appts.rows[0].seen, noShows: appts.rows[0].no_shows, cancelled: appts.rows[0].cancelled,
    methods: METHODS.map(([k, label]) => ({ label, amount: sum(counted.filter((r) => r.kind !== 'refund' && r.method === k)) })).filter((m) => m.amount),
    collected: sum(counted.filter((r) => r.kind !== 'refund')), refunds: -sum(counted.filter((r) => r.kind === 'refund')) || 0,
    unpaid: { count: owing.length, due: r2(owing.reduce((s, n) => s + n, 0)) },
    tomorrow: { count: next.rows[0].n, first: next.rows[0].first ? localParts(next.rows[0].first, tz).time : null },
    closed: close.rows[0] ? { by: close.rows[0].by_name, cashOver: Number(close.rows[0].totals?.cashOver ?? 0) } : null,
  };
}

function emailOf(clinic, day, f) {
  const currency = clinic.currency || 'INR';
  const money = (n) => new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(n);
  const date = new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const drawer = f.closed?.cashOver ? ` The cash drawer was ${money(Math.abs(f.closed.cashOver))} ${f.closed.cashOver < 0 ? 'short' : 'over'}.` : '';
  const subject = `${clinic.display_name}: ${date}, ${f.seen} seen, ${money(f.collected)} collected`;
  return {
    subject,
    ...renderEmail({
      subject,
      preheader: `${f.seen} seen · ${money(f.collected)} collected · ${f.tomorrow.count} booked tomorrow`,
      eyebrow: clinic.display_name,
      heading: `Your day: ${date}`,
      paragraphs: [f.closed ? `The day was closed${f.closed.by ? ` by ${f.closed.by}` : ''}.${drawer}` : 'The day isn’t closed yet. Payments can still change.'],
      details: [
        ['Patients seen', String(f.seen)],
        ['No-shows', String(f.noShows)],
        ['Cancelled', String(f.cancelled)],
        ['Collected', money(f.collected)],
        ...f.methods.map((m) => [`– ${m.label}`, money(m.amount)]),
        ['Refunded', money(f.refunds)],
        ['Still unpaid from the day', f.unpaid.count ? `${money(f.unpaid.due)} on ${f.unpaid.count} invoice${f.unpaid.count === 1 ? '' : 's'}` : 'Nothing'],
        ['Booked for the next day', f.tomorrow.count ? `${f.tomorrow.count}, first at ${f.tomorrow.first}` : 'None yet'],
      ],
      button: { label: f.closed ? 'Open the day’s collections' : 'Check and close the day', url: clinicAppLink(clinic.slug, `/collections?date=${day}`) },
      footer: 'You’re getting this because the end-of-day summary is on for you in Clinic setup › Payments.',
    }),
  };
}

// ---------------------------------------------------------------- sending
/**
 * Sends the day's summary once. `why`: 'closed' or 'evening'. Returns { sent: how many people }. The row is taken before
 * sending, so two servers or a close at the set hour can't send two; if nobody could be reached it is tried again
 * (at most three times, ten minutes apart).
 */
async function send(clinic, day, why) {
  const s = settingsOf(clinic);
  if (!s.on) return { sent: 0 };
  const people = (await peopleOf(clinic)).filter((p) => p.role === 'owner' || s.managers.includes(p.id));
  if (!people.length) return { sent: 0 };
  const taken = await query(
    `INSERT INTO clinic_day_summaries AS d (clinic_id, day, why) VALUES ($1, $2, $3)
       ON CONFLICT (clinic_id, day) DO UPDATE SET attempts = d.attempts + 1, tried_at = now(), why = excluded.why
        WHERE d.sent_at IS NULL AND d.attempts < 3 AND d.tried_at < now() - interval '10 minutes'
     RETURNING 1`,
    [clinic.id, day, why],
  );
  if (!taken.rowCount) return { sent: 0 };
  const email = emailOf(clinic, day, await figures(clinic, day));
  let sent = 0;
  for (const p of people) if ((await sendEmail({ to: p.email, ...email, clinicId: clinic.id, template: 'day_summary' })).status !== 'failed') sent++;
  if (sent) {
    await query('UPDATE clinic_day_summaries SET sent_at = now(), sent_to = $3 WHERE clinic_id = $1 AND day = $2', [clinic.id, day, sent]);
    await audit({ actorType: 'system', action: 'day.summary_sent', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, meta: { day, to: sent, why } });
  }
  return { sent };
}

/** After a manager closed a day. Only for today or yesterday: catching up on old days sends nothing. Never throws. */
export async function summaryAfterClose(clinic, day) {
  const today = localParts(new Date(), clinic.timezone || 'UTC').date;
  if (day < addDays(today, -1)) return { sent: 0 };
  try {
    return await send(clinic, day, 'closed');
  } catch (err) {
    console.error(`[day summary] ${clinic.slug} ${day} failed:`, err.message);
    return { sent: 0 };
  }
}

/** From the chosen hour until midnight, on a day that had appointments. `now` can be given by the tests. */
export async function sendDueSummary(clinic, now = new Date()) {
  const s = settingsOf(clinic);
  const p = localParts(now, clinic.timezone || 'UTC');
  if (!s.on || p.minutes < mins(s.at)) return { sent: 0 };
  const tz = clinic.timezone || 'UTC';
  const had = await query(`SELECT 1 FROM appointments a WHERE ${REAL} LIMIT 1`, [clinic.id, zonedInstant(p.date, '00:00', tz), zonedInstant(addDays(p.date, 1), '00:00', tz)]);
  return had.rowCount ? send(clinic, p.date, 'evening') : { sent: 0 };
}

let running = false;
async function sweep() {
  if (running) return;
  running = true;
  try {
    const { rows } = await query(`SELECT * FROM clinics WHERE status <> 'suspended' AND settings->'daySummary'->>'on' = 'true'`);
    for (const c of rows) {
      try {
        await sendDueSummary(c);
      } catch (err) {
        console.error(`[day summary] ${c.slug} failed:`, err.message);
      }
    }
  } finally {
    running = false;
  }
}

/** Runs every minute in the API process, with the message scheduler (off with MESSAGE_SCHEDULER=off). */
export function startDaySummaryScheduler() {
  if (!config.messageScheduler) return null;
  const timer = setInterval(() => sweep().catch((e) => console.error('[day summary] scheduler:', e.message)), 60_000);
  timer.unref();
  return timer;
}
