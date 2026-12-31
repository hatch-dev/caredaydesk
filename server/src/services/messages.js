// Messages (A04): the clinic's automatic messages to patients, their wording, and the delivery log.
//
// Every patient message goes out on ONE channel: the first of the message's channels (WhatsApp, SMS, email, in that
// order) that the patient opted into (R04, P10), has a number or address for, and is connected. If it fails, the next
// one is tried. Booking confirmations are always sent, on any channel the patient can be reached on. Reminders
// (24 h and 2 h before) and "follow-up due" (3 days before the date set at the end of the visit) are sent by the
// scheduler. Messages wait in message_queue: written with the booking they are about, sent right after it, and tried
// again when every channel failed. In the clinic's quiet hours only confirmations go out; the rest wait for the
// morning, and a reminder that would fall in them goes the evening before. Only transactional messages; clinical details are never put in them.
import { z } from 'zod';
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { channelStatus, sendEmail, sendSms, sendWhatsApp } from '../lib/messaging.js';
import { patientEmailHtml } from '../lib/patientEmail.js';
import { ownIds } from './ownScope.js';
import { addDays, localParts, mins, zonedInstant } from '../lib/zonedTime.js';

export const CHANNELS = ['whatsapp', 'sms', 'email'];
export const CHANNEL_LABEL = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'email' };
const DEFAULT_PREFS = { whatsapp: true, sms: false, email: true };

const BASE = ['patient_first_name', 'clinic', 'clinic_phone'];
const APPT = [...BASE, 'service', 'date', 'time', 'practitioner', 'ref', 'manage_link'];
const CHANGE = 'To change it: {manage_link}';

// text: WhatsApp and SMS; email gets the same text with a subject. `manual`: sent by the desk, not automatically.
export const MESSAGES = [
  {
    key: 'booking_confirmed', label: 'Booking confirmation', when: 'On booking (online, desk or walk-in)', channels: ['whatsapp', 'sms', 'email'], always: true,
    vars: [...APPT, 'repeats'],
    text: `Hi {patient_first_name}, your {service} at {clinic} is booked for {date} at {time}{repeats} with {practitioner}. Ref {ref}. ${CHANGE}`,
    subject: 'Booked: {service} at {clinic}, {date} {time}',
  },
  {
    key: 'reminder_24h', label: 'Reminder', when: '24 hours before', channels: ['whatsapp', 'sms', 'email'], vars: APPT,
    text: `Reminder: {patient_first_name}, your {service} at {clinic} is on {date} at {time} with {practitioner}. ${CHANGE}`,
    subject: 'Reminder: {service} on {date} at {time}',
  },
  {
    key: 'reminder_2h', label: 'Reminder', when: '2 hours before', channels: ['sms', 'email'], vars: [...APPT, 'day'],
    text: 'Reminder: your {service} at {clinic} is {day} at {time}. See you soon.',
    subject: 'Your visit {day} at {time}: {service} at {clinic}',
  },
  {
    key: 'booking_moved', label: 'Rescheduled', when: 'When the patient or the clinic moves a booking', channels: ['whatsapp', 'sms', 'email'], anyHour: true, vars: APPT,
    text: `{patient_first_name}, your {service} at {clinic} has moved to {date} at {time} with {practitioner}. Ref {ref}. ${CHANGE}`,
    subject: 'Moved: {service} at {clinic}, now {date} {time}',
  },
  {
    key: 'booking_cancelled', label: 'Cancelled', when: 'When the patient or the clinic cancels', channels: ['whatsapp', 'sms', 'email'], vars: APPT,
    text: '{patient_first_name}, your {service} at {clinic} on {date} at {time} is cancelled. To book again: {manage_link}',
    subject: 'Cancelled: {service} at {clinic}, {date} {time}',
  },
  {
    key: 'late_refund', label: 'Late payment refunded', when: 'When a deposit arrives after the time was released', channels: ['whatsapp', 'sms', 'email'], always: true,
    vars: [...BASE, 'service', 'date', 'time', 'amount', 'book_link'],
    text: '{patient_first_name}, your payment of {amount} to {clinic} for {date} at {time} came too late, so the full amount is refunded. If you still need a visit, pick another time: {book_link}',
    subject: 'Refunded: your payment to {clinic} came too late',
  },
  {
    key: 'running_late', label: 'Running late', when: 'When an urgent visit delays the patients after it, or the desk says someone is running late', channels: ['whatsapp', 'sms', 'email'], anyHour: true,
    vars: [...BASE, 'service', 'practitioner', 'time', 'minutes', 'new_time', 'reason'],
    text: '{patient_first_name}, {practitioner} is running about {minutes} minutes late today{reason}. Your {time} {service} at {clinic} is now expected at about {new_time}. Sorry for the wait.',
    subject: 'Running late today: {clinic}, now about {new_time}',
  },
  {
    key: 'intake_form', label: 'Intake form request', when: 'On booking, if forms are due (portal patients)', channels: ['whatsapp', 'email'], off: true, vars: APPT,
    text: '{patient_first_name}, please fill in your forms before your {service} at {clinic} on {date}: {manage_link}',
    subject: 'Forms to fill before {date}: {service} at {clinic}',
  },
  {
    key: 'receipt', label: 'Receipt', when: 'When the desk sends it from the visit', manual: true,
    vars: [...BASE, 'receipt_number', 'invoice_number', 'amount', 'amount_due'],
    text: '{clinic}: receipt {receipt_number} for {amount} against invoice {invoice_number}. {amount_due}',
    subject: 'Receipt {receipt_number} from {clinic}',
  },
  {
    key: 'payment_link', label: 'Payment link', when: 'When the desk sends one for a deposit or an invoice', manual: true,
    vars: [...BASE, 'amount', 'pay_for', 'pay_link'],
    text: '{patient_first_name}, please pay {amount} to {clinic} for {pay_for}: {pay_link}',
    subject: 'Payment for {pay_for}, {clinic}',
  },
  {
    key: 'payment_due', label: 'Payment reminder', when: 'When the desk sends one for an unpaid invoice (never by itself)', channels: ['whatsapp', 'sms', 'email'], anyHour: true,
    vars: [...BASE, 'invoice_number', 'amount', 'where_to_pay'],
    text: '{patient_first_name}, a reminder from {clinic}: {amount} is still to pay on invoice {invoice_number}. {where_to_pay} Questions? Call {clinic_phone}.',
    subject: 'Reminder: {amount} to pay, invoice {invoice_number} from {clinic}',
  },
  {
    key: 'estimate', label: 'Treatment estimate', when: 'When the practitioner sends it from the treatment plan', manual: true,
    vars: [...BASE, 'plan_title', 'amount', 'plan_link'],
    text: '{clinic}: your treatment estimate "{plan_title}" comes to {amount}. Review and accept it here: {plan_link}',
    subject: 'Your treatment estimate from {clinic}',
  },
  {
    key: 'followup_due', label: 'Follow-up due', when: '3 days before the follow-up date', channels: ['whatsapp', 'sms', 'email'], vars: [...BASE, 'service', 'date', 'manage_link'],
    text: '{patient_first_name}, your follow-up ({service}) at {clinic} is due on {date}. To book: {manage_link}',
    subject: 'Follow-up due {date}: {service} at {clinic}',
  },
  {
    key: 'clinic_reply', label: 'Reply waiting', when: 'When the clinic answers a question asked in the portal', manual: true, vars: [...BASE, 'messages_link'],
    text: '{patient_first_name}, {clinic} answered your question. Read it here: {messages_link}',
    subject: '{clinic} answered your question',
  },
  {
    key: 'waitlist_offer', label: 'Waiting-list offer', when: 'When a booked time is freed, or the desk offers one', channels: ['whatsapp', 'sms', 'email'], vars: [...BASE, 'service', 'date', 'time', 'offer_minutes', 'manage_link'],
    text: '{clinic}: a time opened up for {service}: {date} at {time}. The first to book it in the next {offer_minutes} gets it: {manage_link} or call {clinic_phone}.',
    subject: 'A time opened up at {clinic}',
  },
];
const MSG = Object.fromEntries(MESSAGES.map((m) => [m.key, m]));
/** AD-02: when the timed messages go out, chosen on A04. */
const TIMINGS = {
  reminder_24h: { options: [12, 24, 48], unit: 'hours', default: 24 },
  reminder_2h: { options: [1, 2, 3, 4], unit: 'hours', default: 2 },
  followup_due: { options: [1, 2, 3, 7], unit: 'days', default: 3 },
};
const timingLabel = (key, n) => `${n} ${TIMINGS[key].unit === 'days' ? (n === 1 ? 'day' : 'days') : n === 1 ? 'hour' : 'hours'} before`;

// ---------------------------------------------------------------- settings
/** The clinic's settings with the defaults filled in. */
export function messageSettings(clinic) {
  const saved = clinic.settings?.messages ?? {};
  const auto = {};
  for (const m of MESSAGES.filter((x) => !x.manual)) {
    const s = saved.auto?.[m.key] ?? {};
    auto[m.key] = { on: m.always ? true : (s.on ?? !m.off), channels: CHANNELS.filter((c) => (s.channels ?? m.channels).includes(c)) };
    const tm = TIMINGS[m.key];
    if (tm) auto[m.key].timing = tm.options.includes(s.timing) ? s.timing : tm.default;
  }
  const templates = {};
  for (const m of MESSAGES) {
    const s = saved.templates?.[m.key] ?? {};
    templates[m.key] = { whatsapp: s.whatsapp ?? m.text, sms: s.sms ?? m.text, email: s.email ?? m.text, subject: s.subject ?? m.subject };
  }
  return {
    auto,
    templates,
    optedOnly: saved.optedOnly ?? true,
    quiet: { on: saved.quiet?.on ?? true, from: saved.quiet?.from ?? '21:00', to: saved.quiet?.to ?? '08:00' },
  };
}

const sample = (clinic) => ({
  patient_first_name: 'Priya', clinic: clinic.display_name, clinic_phone: clinic.phone || '', service: 'Check-up', date: 'Mon 21 Dec', time: '10:00',
  day: 'today', practitioner: 'Dr. Mehta', ref: 'CDD-1042', manage_link: `${config.clinicAppUrl}/my`, messages_link: `${config.clinicAppUrl}/my/messages`, repeats: '', receipt_number: 'RCP-0001', invoice_number: 'INV-0001',
  book_link: `${config.clinicAppUrl}/book/${clinic.slug}`, amount: `${clinic.currency || 'INR'} 1500.00`, amount_due: 'Paid in full. Thank you.', minutes: '20', new_time: '10:20', reason: ' because of an urgent visit',
  plan_title: 'Root canal and crown', plan_link: `${config.clinicAppUrl}/my/plans`,
  where_to_pay: `You can pay online at ${config.clinicAppUrl}/my/bills or at the clinic.`,
});

/** Who may open A04: managers, and staff who reply to patient messages (they see the delivery log). */
export const mayOpenMessages = (user) => !!user.canManageSetup || !['none', false, 0, null, undefined].includes(user.permissions?.['messages.reply']);

/** A04: the settings page. Anyone who may open it sees it; only managers change it. */
export async function messagesPage(clinic, user) {
  const s = messageSettings(clinic);
  return {
    channels: channelStatus(),
    messages: MESSAGES.map((m) => ({
      key: m.key, label: m.label, when: m.when, always: !!m.always, manual: !!m.manual, vars: m.vars,
      ...(TIMINGS[m.key] ? { timing: { options: TIMINGS[m.key].options.map((n) => ({ value: n, label: timingLabel(m.key, n) })), after: m.key === 'followup_due' ? 'the follow-up date' : '' } } : {}),
    })),
    ...s,
    sample: sample(clinic),
    canManage: !!user.canManageSetup,
  };
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const settingsSchema = z.object({
  auto: z.record(z.string(), z.object({ on: z.boolean(), channels: z.array(z.enum(CHANNELS)), timing: z.number().optional() })).default({}),
  optedOnly: z.boolean(),
  quiet: z.object({ on: z.boolean(), from: z.string(), to: z.string() }),
});

const logChange = (t, { clinic, user, ip, changed }) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section: 'Messages', changed } }, t);

async function store(t, clinic, messages) {
  await t.query(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{messages}', $2::jsonb) WHERE id = $1`, [clinic.id, JSON.stringify(messages)]);
}

export async function saveMessageSettings({ clinic, user, ip }, body) {
  const v = parse(settingsSchema, body ?? {});
  const fields = {};
  const before = messageSettings(clinic);
  const auto = {};
  for (const m of MESSAGES.filter((x) => !x.manual)) {
    const s = v.auto[m.key] ?? before.auto[m.key];
    const channels = CHANNELS.filter((c) => s.channels.includes(c));
    if (!channels.length) fields[`auto.${m.key}`] = 'Choose at least one channel';
    auto[m.key] = { on: m.always ? true : s.on, channels };
    const tm = TIMINGS[m.key];
    if (tm) {
      const timing = s.timing ?? before.auto[m.key].timing;
      if (!tm.options.includes(timing)) fields[`auto.${m.key}`] = 'Choose when it is sent';
      auto[m.key].timing = timing;
    }
  }
  if (v.quiet.on) {
    if (!TIME.test(v.quiet.from)) fields['quiet.from'] = 'Enter a time like 21:00';
    if (!TIME.test(v.quiet.to)) fields['quiet.to'] = 'Enter a time like 08:00';
    if (!fields['quiet.from'] && !fields['quiet.to'] && v.quiet.from === v.quiet.to) fields['quiet.to'] = 'Use a different time from the start';
  }
  if (Object.keys(fields).length) throw validationError(fields);
  const quiet = v.quiet.on ? v.quiet : { ...before.quiet, on: false };

  const changed = [];
  for (const m of MESSAGES.filter((x) => !x.manual)) {
    const a = before.auto[m.key];
    const b = auto[m.key];
    const name = `${m.label}${m.key.startsWith('reminder') ? ` ${m.when}` : ''}`;
    if (a.on !== b.on) changed.push(`${name} turned ${b.on ? 'on' : 'off'}`);
    else if (a.channels.join() !== b.channels.join()) changed.push(`${name}: ${b.channels.map((c) => CHANNEL_LABEL[c]).join(', ')}`);
    if (a.timing !== b.timing) changed.push(`${name}: sent ${timingLabel(m.key, b.timing)}`);
  }
  if (before.optedOnly !== v.optedOnly) changed.push(v.optedOnly ? 'Only channels the patient opted into' : 'Any channel, not only the ones the patient opted into');
  if (before.quiet.on !== quiet.on || (quiet.on && (before.quiet.from !== quiet.from || before.quiet.to !== quiet.to))) {
    changed.push(quiet.on ? `Quiet hours ${quiet.from}–${quiet.to}` : 'Quiet hours off');
  }
  if (changed.length) {
    const saved = clinic.settings?.messages ?? {};
    await tx(async (t) => {
      await store(t, clinic, { ...saved, auto, optedOnly: v.optedOnly, quiet });
      await logChange(t, { clinic, user, ip, changed: changed.join('; ') });
    });
  }
  return { changed };
}

const templateSchema = z.object({
  whatsapp: z.string().trim().min(1, 'Enter the message').max(1000, 'Use at most 1000 characters'),
  sms: z.string().trim().min(1, 'Enter the message').max(480, 'Use at most 480 characters (3 SMS)'),
  subject: z.string().trim().min(1, 'Enter the subject').max(150, 'Use at most 150 characters'),
  email: z.string().trim().min(1, 'Enter the message').max(4000, 'Use at most 4000 characters'),
});

export async function saveTemplate({ clinic, user, ip }, key, body) {
  const m = MSG[key];
  if (!m) throw new HttpError(404, 'NOT_FOUND', 'There is no such message.');
  const v = parse(templateSchema, body ?? {});
  const fields = {};
  for (const k of Object.keys(v)) {
    const unknown = [...v[k].matchAll(/\{([^{}]*)\}/g)].map((x) => x[1]).filter((x) => !m.vars.includes(x));
    if (unknown.length) fields[k] = `${unknown.map((x) => `{${x}}`).join(', ')} can’t be used here. Use: ${m.vars.map((x) => `{${x}}`).join(' ')}`;
  }
  if (Object.keys(fields).length) throw validationError(fields);
  const before = messageSettings(clinic).templates[key];
  const changed = Object.keys(v).filter((k) => before[k] !== v[k]);
  if (changed.length) {
    const saved = clinic.settings?.messages ?? {};
    // Store only what differs from the default wording, so improved defaults still reach clinics that kept them.
    const own = Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== (k === 'subject' ? m.subject : m.text)));
    await tx(async (t) => {
      await store(t, clinic, { ...saved, templates: { ...(saved.templates ?? {}), [key]: own } });
      await logChange(t, { clinic, user, ip, changed: `${m.label} wording (${changed.map((k) => (k === 'subject' ? 'email subject' : CHANNEL_LABEL[k])).join(', ')})` });
    });
  }
  return { changed: changed.length > 0 };
}

// ---------------------------------------------------------------- sending
export const fill = (text, vars) => String(text ?? '').replace(/\{([a-z_]+)\}/g, (_, k) => (vars[k] == null ? '' : String(vars[k])));

/** Who a patient message goes to: name, mobile, email, their channel choices and their manage link. */
export async function recipientOf(clinic, patientId) {
  const r = (await query(
    `SELECT p.name, p.relation, CASE WHEN acc.closed_at IS NULL THEN p.account_id END AS account_id, coalesce(p.mobile, acc.mobile, g.mobile, gacc.mobile) AS mobile,
            coalesce(p.email, acc.email, g.email, gacc.email) AS email, cp.prefs, acc.prefs AS account_prefs
       FROM patients p LEFT JOIN patient_accounts acc ON acc.id = p.account_id
       LEFT JOIN patients g ON g.id = p.guardian_id LEFT JOIN patient_accounts gacc ON gacc.id = g.account_id
       LEFT JOIN clinic_patients cp ON cp.clinic_id = $2 AND cp.patient_id = p.id
      WHERE p.id = $1`,
    [patientId, clinic.id],
  )).rows[0];
  if (!r) return null;
  // The patient's own choices in the portal (P10) win over what the desk recorded (R04), as on the patient record.
  const prefs = r.relation === 'self' && r.account_prefs ? { ...(r.prefs ?? {}), ...r.account_prefs } : (r.prefs ?? r.account_prefs ?? DEFAULT_PREFS);
  return {
    id: patientId, name: r.name, firstName: String(r.name).split(/\s+/)[0], mobile: r.mobile, email: r.email, prefs,
    // The account holder's "Follow-up reminders from my clinic" (P10), for everyone on the account.
    followups: r.account_prefs?.followups !== false,
    manageLink: r.account_id ? `${config.clinicAppUrl}/my` : clinic.phone ? `call ${clinic.phone}` : 'call the clinic',
  };
}

/** Someone on the waiting list who isn't a patient yet: { name, mobile, email }. */
const contactOf = (clinic, c) => ({
  id: null, name: c.name, firstName: String(c.name).split(/\s+/)[0], mobile: c.mobile ?? null, email: c.email ?? null, prefs: { whatsapp: true, sms: true, email: true },
  followups: true, manageLink: clinic.phone ? `call ${clinic.phone}` : 'call the clinic',
});

const reachable = (to, c) => (c === 'email' ? !!to.email : !!to.mobile);
const addressOf = (to, c) => (c === 'email' ? to.email : to.mobile);

/** The channels to try, in order. */
function channelsFor(s, key, to) {
  const m = MSG[key];
  const ready = channelStatus();
  const configured = s.auto[key].channels;
  let order = s.optedOnly ? configured.filter((c) => to.prefs?.[c]) : configured;
  // Booking confirmations are always sent: the patient's channels first, then any other way to reach them.
  if (m.always) order = [...new Set([...order, ...configured, ...CHANNELS])];
  return order.filter((c) => reachable(to, c) && ready[c] !== 'off');
}

async function deliver(clinic, channel, to, { text, subject, vars }, extra) {
  const base = { to: addressOf(to, channel), clinicId: clinic.id, patientId: to.id, ...extra };
  if (channel === 'email') {
    // A receipt goes with its PDF, also when the message is sent again. Loaded here, as receiptPdf.js needs visits.js, which needs this file.
    const attachments = extra.template === 'receipt'
      ? await (await import('./receiptPdf.js')).receiptFiles(clinic.id, to.id, vars?.receipt_number ?? `${subject} ${text}`) : [];
    const note = attachments.length ? 'Your receipt is attached to this email as a PDF.' : undefined;
    return sendEmail({ ...base, subject, text, attachments, html: patientEmailHtml(clinic, extra.template, { text, subject, vars, note }) });
  }
  return channel === 'sms' ? sendSms({ ...base, body: text }) : sendWhatsApp({ ...base, body: text });
}

const baseVars = (clinic, to) => ({ patient_first_name: to.firstName, clinic: clinic.display_name, clinic_phone: clinic.phone || '', manage_link: to.manageLink, messages_link: `${config.clinicAppUrl}/my/messages` });

// ---------------------------------------------------------------- the queue
// Tried again after 5 minutes, then after half an hour; then it stays failed in the log, where the desk can send it again.
const RETRY_MINUTES = [5, 30];

/**
 * Writes a message to the queue, in the transaction of what it is about, so a crash right after can't lose it. The
 * request sends it as soon as the transaction is saved (sendForAppointment); if it doesn't, the scheduler does.
 */
export async function queueMessage(t, clinicId, key, { appointmentId = null, patientId = null, vars = {}, inSeconds = 60 } = {}) {
  return (await t.query(
    `INSERT INTO message_queue (clinic_id, key, appointment_id, patient_id, vars, send_after) VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6)) RETURNING id`,
    [clinicId, key, appointmentId, patientId, JSON.stringify(vars), inSeconds],
  )).rows[0].id;
}

/** When the quiet hours the clinic is in now end, or null: the message can go now. */
export function quietUntil(clinic, key, now = new Date()) {
  const m = MSG[key];
  const s = messageSettings(clinic);
  if (m.always || m.anyHour || !(clinic.settings?.messages?.quiet || config.quietHoursDefault) || !inQuietHours(clinic, s, now)) return null;
  const tz = clinic.timezone || 'UTC';
  const p = localParts(now, tz);
  return new Date(zonedInstant(p.minutes < mins(s.quiet.to) ? p.date : addDays(p.date, 1), s.quiet.to, tz));
}

/** Sends one queued message, or puts it back for later. Returns { sent, off?, later? }. */
async function sendQueuedRow(clinic, id) {
  const m = (await query(`UPDATE message_queue SET status = 'sending', attempts = attempts + 1, updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING *`, [id])).rows[0];
  if (!m) return { sent: [] };
  const end = (status) => query('UPDATE message_queue SET status = $2, updated_at = now() WHERE id = $1', [m.id, status]);
  const later = (at, logId = m.log_id) => query(
    `UPDATE message_queue SET status = 'queued', send_after = $2, log_id = $3, updated_at = now() WHERE id = $1`, [m.id, at, logId],
  );
  try {
    let { patient_id: patientId, vars } = m;
    if (m.appointment_id) {
      const a = await appointmentVars(clinic, m.appointment_id);
      // Not about a booking that changed while the message waited.
      const stale = !a?.patientId || (m.key === 'booking_cancelled' ? a.status !== 'cancelled'
        : m.key !== 'late_refund' && (['cancelled', 'released', 'no_show'].includes(a.status) || (m.attempts > 1 && a.startsAt <= new Date())));
      if (stale) {
        await end('skipped');
        return { sent: [] };
      }
      patientId = a.patientId;
      vars = { repeats: '', ...a.vars, ...vars };
      const wait = quietUntil(clinic, m.key);
      // A cancelled visit that would have been before the quiet hours end is told at once.
      if (wait && !(m.key === 'booking_cancelled' && a.startsAt <= new Date(wait.getTime() + 2 * 3_600_000))) {
        await later(wait);
        return { sent: [], later: wait };
      }
    } else {
      const wait = quietUntil(clinic, m.key);
      if (wait) {
        await later(wait);
        return { sent: [], later: wait };
      }
    }
    const r = await sendNow(clinic, m.key, { patientId, vars, retryOf: m.log_id });
    if (r.sent.length) await end('sent');
    else if (r.failed && m.attempts <= RETRY_MINUTES.length) await later(new Date(Date.now() + RETRY_MINUTES[m.attempts - 1] * 60_000), m.log_id ?? r.failed);
    else await end(r.failed ? 'failed' : 'skipped');
    return r;
  } catch (err) {
    if (m.attempts <= RETRY_MINUTES.length) await later(new Date(Date.now() + RETRY_MINUTES[m.attempts - 1] * 60_000));
    else await end('failed');
    throw err;
  }
}

/** What waits in the queue and is due: after quiet hours, a retry, or left behind by a restart. Returns how many went out. */
export async function sendQueued() {
  await query(`UPDATE message_queue SET status = 'queued' WHERE status = 'sending' AND updated_at < now() - interval '5 minutes'`);
  const { rows } = await query(
    `SELECT q.id AS queue_id, c.* FROM message_queue q JOIN clinics c ON c.id = q.clinic_id WHERE q.status = 'queued' AND q.send_after <= now() ORDER BY q.send_after LIMIT 200`,
  );
  let sent = 0;
  for (const { queue_id: id, ...clinic } of rows) {
    try {
      if ((await sendQueuedRow(clinic, id)).sent.length) sent++;
    } catch (err) {
      console.error('[messages] queued message failed:', err.message);
    }
  }
  return sent;
}

/**
 * Sends an automatic message to a patient on the first channel that works.
 * Returns { sent: ['WhatsApp'] } (empty when it is turned off, waits for the end of quiet hours (`later`), or nobody
 * could be reached), and `off` when turned off.
 */
export async function sendAuto(clinic, key, { patientId, vars = {} }) {
  if (!messageSettings(clinic).auto[key].on) return { sent: [], off: true };
  return sendQueuedRow(clinic, await queueMessage({ query }, clinic.id, key, { patientId, vars }));
}

async function sendNow(clinic, key, { patientId, vars = {}, retryOf = null }) {
  const s = messageSettings(clinic);
  if (!s.auto[key].on) return { sent: [], off: true };
  const to = patientId ? await recipientOf(clinic, patientId) : vars._to ? contactOf(clinic, vars._to) : null;
  if (!to) return { sent: [] };
  if (key === 'followup_due' && !to.followups) return { sent: [], optedOut: true };
  const all = { ...baseVars(clinic, to), ...vars };
  const tpl = s.templates[key];
  // Already sent again by the desk while it waited.
  if (retryOf && (await query(`SELECT 1 FROM message_log WHERE retry_of = $1 AND status <> 'failed'`, [retryOf])).rowCount) return { sent: [] };
  let failed = null;
  for (const c of channelsFor(s, key, to)) {
    const res = await deliver(clinic, c, to, { text: fill(tpl[c], all), subject: fill(tpl.subject, all), vars: all }, { template: key, ...(retryOf ? { retryOf } : {}) });
    if (res.status !== 'failed') return { sent: [CHANNEL_LABEL[c]] };
    failed ??= res.id;
  }
  return { sent: [], ...(failed ? { failed } : {}) };
}

/** A message the desk sends on a channel it chose (the receipt). Throws if the patient can't be reached on it. */
export async function sendChosen(clinic, key, { patientId, channel, vars = {}, sentBy }) {
  const to = await recipientOf(clinic, patientId);
  if (!to || !reachable(to, channel)) {
    throw new HttpError(409, 'NO_CONTACT', channel === 'email' ? 'This patient has no email address.' : 'This patient has no mobile number.');
  }
  const tpl = messageSettings(clinic).templates[key];
  const all = { ...baseVars(clinic, to), ...vars };
  const res = await deliver(clinic, channel, to, { text: fill(tpl[channel], all), subject: fill(tpl.subject, all), vars: all }, { template: key, sentBy });
  return { ...res, to: addressOf(to, channel) };
}

/** A message the desk sends (a payment link): the patient's own channels first, then any other that reaches them. */
export async function sendFirst(clinic, key, { patientId, vars = {}, sentBy }) {
  const to = await recipientOf(clinic, patientId);
  const ready = channelStatus();
  const order = [...new Set([...CHANNELS.filter((c) => to?.prefs?.[c]), ...CHANNELS])].filter((c) => to && ready[c] !== 'off' && reachable(to, c));
  if (!order.length) throw new HttpError(409, 'NO_CONTACT', 'This patient has no mobile number or email address the clinic can write to.');
  for (const channel of order) {
    if ((await sendChosen(clinic, key, { patientId, channel, vars, sentBy })).status !== 'failed') return CHANNEL_LABEL[channel];
  }
  throw new HttpError(502, 'NOT_SENT', 'The message couldn’t be sent. Try again.');
}

const dayLabel = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Placeholders for an appointment: service, date, time, practitioner, ref. */
export async function appointmentVars(clinic, appointmentId) {
  const a = (await query(
    `SELECT a.starts_at, a.ref, a.patient_id, a.status, coalesce(a.service_label, s.name) AS service, coalesce(u.display_name, u.name) AS practitioner
       FROM appointments a JOIN clinic_services s ON s.id = a.service_id LEFT JOIN clinic_users u ON u.id = a.practitioner_id WHERE a.id = $1`,
    [appointmentId],
  )).rows[0];
  if (!a) return null;
  const p = localParts(a.starts_at, clinic.timezone || 'UTC');
  const today = localParts(new Date(), clinic.timezone || 'UTC').date;
  const day = p.date === today ? 'today' : p.date === addDays(today, 1) ? 'tomorrow' : `on ${dayLabel(p.date)}`;
  return { patientId: a.patient_id, status: a.status, startsAt: a.starts_at, vars: { service: a.service, date: dayLabel(p.date), day, time: p.time, practitioner: a.practitioner || 'the clinic', ref: a.ref } };
}

/**
 * An appointment message (confirmation, moved, cancelled, reminders, intake): sends the one queued with the change, or a
 * new one. Never throws: a booking is never undone by a message.
 */
export async function sendForAppointment(clinic, key, appointmentId, extra = {}) {
  try {
    const waiting = (await query(
      `UPDATE message_queue SET vars = vars || $3::jsonb WHERE id = (SELECT id FROM message_queue WHERE appointment_id = $1 AND key = $2 AND status = 'queued' ORDER BY created_at DESC LIMIT 1) RETURNING id`,
      [appointmentId, key, JSON.stringify(extra)],
    )).rows[0];
    return await sendQueuedRow(clinic, waiting?.id ?? await queueMessage({ query }, clinic.id, key, { appointmentId, vars: extra }));
  } catch (err) {
    console.error(`[messages] ${key} for ${appointmentId} failed:`, err.message);
    return { sent: [] };
  }
}

/** After a new booking: the intake form request, when it is on, forms are due and the patient can fill them online. */
export async function sendIntakeRequest(clinic, appointmentId, formsDue) {
  if (!messageSettings(clinic).auto.intake_form.on || !formsDue?.length) return { sent: [] };
  const has = (await query('SELECT p.account_id FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.id = $1', [appointmentId])).rows[0];
  if (!has?.account_id) return { sent: [] };
  return sendForAppointment(clinic, 'intake_form', appointmentId);
}

// ---------------------------------------------------------------- the scheduler: reminders and follow-ups
function inQuietHours(clinic, s, now) {
  if (!s.quiet.on) return false;
  const m = localParts(now, clinic.timezone || 'UTC').minutes;
  const from = mins(s.quiet.from);
  const to = mins(s.quiet.to);
  return from < to ? m >= from && m < to : m >= from || m < to;
}

const REMINDERS = [
  { key: 'reminder_24h', mark: 'r24', ahead: '24 hours', notBefore: '2 hours' },
  { key: 'reminder_2h', mark: 'r2', ahead: '2 hours', notBefore: '0 minutes' },
];

/**
 * The last reminder of a visit early in the morning would fall in the quiet hours: it goes in the hour before they
 * start, the evening before. Returns how many went out.
 */
async function sendEveningBefore(clinic, s, now) {
  if (!s.quiet.on || !s.auto.reminder_2h.on) return 0;
  const tz = clinic.timezone || 'UTC';
  const p = localParts(now, tz);
  const from = mins(s.quiet.from);
  if (p.minutes < from - 60 || p.minutes >= from) return 0;
  const start = new Date(zonedInstant(p.date, s.quiet.from, tz));
  const end = new Date(zonedInstant(mins(s.quiet.to) > from ? p.date : addDays(p.date, 1), s.quiet.to, tz));
  const { rows } = await query(
    `UPDATE appointments SET reminders = coalesce(reminders, '{}'::jsonb) || jsonb_build_object('r2', $2::timestamptz)
      WHERE clinic_id = $1 AND status = 'confirmed' AND patient_id IS NOT NULL AND NOT coalesce(reminders, '{}'::jsonb) ? 'r2'
        AND starts_at - make_interval(hours => $5) >= $3 AND starts_at - make_interval(hours => $5) < $4
      RETURNING id`,
    [clinic.id, now.toISOString(), start, end, s.auto.reminder_2h.timing],
  );
  let sent = 0;
  for (const a of rows) if ((await sendForAppointment(clinic, 'reminder_2h', a.id)).sent.length) sent++;
  return sent;
}

/** Sends what is due for one clinic now. Returns how many messages went out. */
export async function sendDueMessages(clinic, now = new Date()) {
  const s = messageSettings(clinic);
  if (inQuietHours(clinic, s, now)) return { sent: 0, quiet: true };
  let sent = await sendEveningBefore(clinic, s, now);
  for (const r0 of REMINDERS) {
    if (!s.auto[r0.key].on) continue;
    // The chosen timings (AD-02): the first reminder isn't sent once the second one is due.
    const r = { ...r0, ahead: `${s.auto[r0.key].timing} hours`, notBefore: r0.key === 'reminder_24h' ? `${s.auto.reminder_2h.timing} hours` : r0.notBefore };
    // Claimed before sending, so a reminder goes out once even if the scheduler runs twice. Not for bookings made
    // after the reminder time (the confirmation has just told them).
    const { rows } = await query(
      `UPDATE appointments SET reminders = coalesce(reminders, '{}'::jsonb) || jsonb_build_object($3::text, $2::timestamptz)
        WHERE clinic_id = $1 AND status = 'confirmed' AND patient_id IS NOT NULL
          AND starts_at > $2::timestamptz + $5::interval AND starts_at <= $2::timestamptz + $4::interval
          AND coalesce(confirmed_at, created_at) <= starts_at - $4::interval
          AND NOT coalesce(reminders, '{}'::jsonb) ? $3
        RETURNING id`,
      [clinic.id, now.toISOString(), r.mark, r.ahead, r.notBefore],
    );
    for (const a of rows) if ((await sendForAppointment(clinic, r.key, a.id)).sent.length) sent++;
  }
  if (s.auto.followup_due.on) {
    const today = localParts(now, clinic.timezone || 'UTC').date;
    const { rows } = await query(
      `UPDATE patient_recalls r SET reminded_at = $2 FROM clinic_services s
        WHERE r.clinic_id = $1 AND r.status = 'due' AND r.reminded_at IS NULL AND r.remind_on BETWEEN $3::date AND $4::date AND s.id = r.service_id
        RETURNING r.patient_id, r.remind_on::text AS remind_on, s.name AS service`,
      [clinic.id, now.toISOString(), today, addDays(today, s.auto.followup_due.timing)],
    );
    for (const r of rows) {
      try {
        const out = await sendAuto(clinic, 'followup_due', { patientId: r.patient_id, vars: { service: r.service, date: dayLabel(r.remind_on) } });
        if (out.sent.length) sent++;
      } catch (err) {
        console.error('[messages] follow-up reminder failed:', err.message);
      }
    }
  }
  return { sent };
}

let running = false;
async function sweep() {
  if (running) return;
  running = true;
  try {
    await sendQueued();
    const { rows } = await query(`SELECT * FROM clinics WHERE status <> 'suspended'`);
    for (const c of rows) {
      try {
        await sendDueMessages(c);
      } catch (err) {
        console.error(`[messages] scheduled messages for ${c.slug} failed:`, err.message);
      }
    }
  } finally {
    running = false;
  }
}

/** Runs every minute in the API process (off with MESSAGE_SCHEDULER=off). */
export function startMessageScheduler() {
  if (!config.messageScheduler) return null;
  const timer = setInterval(() => sweep().catch((e) => console.error('[messages] scheduler:', e.message)), 60_000);
  timer.unref();
  return timer;
}

// ---------------------------------------------------------------- delivery log
const RESULT = { sent: 'Sent', logged: 'Sent (test mode)', failed: 'Failed' };

const logRow = (r) => ({
  id: r.id, at: r.created_at, patient: r.patient_id ? { id: r.patient_id, name: r.patient } : null, to: r.patient_id ? null : r.recipient,
  message: MSG[r.template]?.label ? `${MSG[r.template].label}${r.template.startsWith('reminder') ? ` (${MSG[r.template].when})` : ''}` : r.template,
  channel: r.channel, channelLabel: CHANNEL_LABEL[r.channel], status: r.status, result: RESULT[r.status], error: r.error,
  resent: !!r.resent, retry: !!r.retry_of, by: r.sent_by_name ?? null,
});

const LOG_SELECT = `
  SELECT m.*, p.name AS patient, coalesce(u.display_name, u.name) AS sent_by_name,
         EXISTS (SELECT 1 FROM message_log x WHERE x.retry_of = m.id AND x.status <> 'failed') AS resent
    FROM message_log m LEFT JOIN patients p ON p.id = m.patient_id LEFT JOIN clinic_users u ON u.id = m.sent_by`;

// Patient messages: to a patient, or (waiting-list offers) to someone who isn't one yet. Staff emails stay out.
const PATIENT_MESSAGE = `(m.patient_id IS NOT NULL OR m.template = 'waitlist_offer')`;
export async function messageLog(clinic, user, q = {}) {
  const failed = q.failed === '1';
  // "Own patients" only sees the messages of the patients booked with them (or whom they assist).
  const own = !user.canManageSetup && user.permissions?.['messages.reply'] === 'own' ? await ownIds(user) : null;
  const { rows } = await query(
    `${LOG_SELECT} WHERE m.clinic_id = $1 AND ${PATIENT_MESSAGE} ${failed ? `AND m.status = 'failed'` : ''}
        AND ($2::uuid[] IS NULL OR EXISTS (SELECT 1 FROM appointments oa WHERE oa.clinic_id = m.clinic_id AND oa.patient_id = m.patient_id AND oa.practitioner_id = ANY($2)))
      ORDER BY m.created_at DESC LIMIT 100`,
    [clinic.id, own],
  );
  const ready = channelStatus();
  return { rows: rows.map(logRow), channels: CHANNELS.filter((c) => ready[c] !== 'off') };
}

/** The patient record's Messages tab: everything sent to them by this clinic. */
export async function patientMessages(clinic, patientId) {
  const { rows } = await query(`${LOG_SELECT} WHERE m.clinic_id = $1 AND m.patient_id = $2 ORDER BY m.created_at DESC LIMIT 50`, [clinic.id, patientId]);
  return rows.map(logRow);
}

/** Sends a failed message again, on the same channel (retry) or another one (e.g. SMS when WhatsApp failed). */
export async function resendMessage({ clinic, user, ip }, id, body) {
  const m = (await query('SELECT * FROM message_log WHERE id = $1 AND clinic_id = $2 AND patient_id IS NOT NULL', [id, clinic.id])).rows[0];
  if (!m) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that message.');
  if (m.status !== 'failed') throw new HttpError(409, 'NOT_FAILED', 'That message was sent. Nothing to retry.');
  if ((await query(`SELECT 1 FROM message_log WHERE retry_of = $1 AND status <> 'failed'`, [m.id])).rowCount) {
    throw new HttpError(409, 'ALREADY_SENT', 'That message has already been sent again.');
  }
  if (!m.body) throw new HttpError(409, 'NO_TEXT', 'This message can’t be sent again. Send a new one instead.');
  const channel = body?.channel ?? m.channel;
  if (!CHANNELS.includes(channel)) throw validationError({ channel: 'Choose WhatsApp, SMS or email' });
  if (channelStatus()[channel] === 'off') throw validationError({ channel: `${CHANNEL_LABEL[channel]} isn’t connected` });
  const to = await recipientOf(clinic, m.patient_id);
  if (!to || !reachable(to, channel)) {
    throw validationError({ channel: channel === 'email' ? 'This patient has no email address.' : 'This patient has no mobile number.' });
  }
  const res = await deliver(clinic, channel, to, { text: m.body, subject: m.subject || `Message from ${clinic.display_name}` }, {
    template: m.template, retryOf: m.id, sentBy: user.id,
  });
  if (res.status !== 'failed') await query(`UPDATE message_queue SET status = 'sent', updated_at = now() WHERE log_id = $1 AND status = 'queued'`, [m.id]);
  await audit({
    actorType: 'clinic_user', actorId: user.id, action: 'message.resent', clinicId: clinic.id, targetType: 'patient', targetId: m.patient_id, ip,
    meta: { message: MSG[m.template]?.label ?? m.template, channel, result: res.status },
  });
  if (res.status === 'failed') throw new HttpError(502, 'NOT_SENT', `It failed again: ${res.error}`);
  return { ok: true, channel: CHANNEL_LABEL[channel] };
}
