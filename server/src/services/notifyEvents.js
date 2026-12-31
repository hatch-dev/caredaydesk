// What happens in the clinic and who is told: one function per event, called where the event is saved. Each finds its
// people by permission, by whose patient it is (the practitioner and the nurses who assist them) or by name; notify()
// then applies each person's role and preferences.
import { query, tx } from '../db.js';
import { PERSON_SETTINGS, granted, personSettings } from '../lib/clinicRoles.js';
import { staffWho } from '../lib/records.js';
import { addDays, localParts } from '../lib/zonedTime.js';
import { notify } from './notifications.js';
import { ownIds, whoMay } from './ownScope.js';
import { notifyPatient } from './patientNotifications.js';

/**
 * Runs `fn(t)` in the caller's transaction (or its own, when `t` is null). A notification that fails is logged and
 * never undoes or blocks what the person was doing.
 */
async function safely(t, fn) {
  try {
    if (!t) { await tx(fn); return; }
    await t.query('SAVEPOINT telling');
    try {
      await fn(t);
      await t.query('RELEASE SAVEPOINT telling');
    } catch (err) {
      await t.query('ROLLBACK TO SAVEPOINT telling');
      throw err;
    }
  } catch (err) {
    console.error('[notifications] not sent:', err.message);
  }
}

const moneyOf = (currency, n) => `${currency || 'INR'} ${Number(n).toFixed(2)}`;

// ---------------------------------------------------------------- who
/** The nurses and assistants of a practitioner: they record vitals, and assist this practitioner (or everyone). */
async function assistantsOf(t, clinicId, practitionerId) {
  const out = [];
  const { rows } = await t.query(`SELECT u.id, u.role, u.is_practitioner, ${PERSON_SETTINGS} FROM clinic_users u WHERE u.clinic_id = $1 AND u.status = 'active' AND NOT u.is_practitioner AND u.id <> $2`, [clinicId, practitionerId]);
  for (const u of rows) {
    if (personSettings(u)['clinical.vitals'] === true && (await ownIds(u, t)).includes(practitionerId)) out.push(u.id);
  }
  return out;
}
const labTeam = (t, clinicId) => staffWho(clinicId, (s, u) => u.role !== 'owner' && s['lab.orders'] === 'full', t);
const releasers = (t, clinicId) => staffWho(clinicId, (s, u) => u.role !== 'owner' && s['lab.verify'] === true, t);
const pharmacists = (t, clinicId) => staffWho(clinicId, (s, u) => u.role !== 'owner' && s['pharmacy.dispense'] === true, t);
const stockKeepers = (t, clinicId) => staffWho(clinicId, (s) => s['pharmacy.stock'] === true, t);
/** Reception and accounts: they make bills and take payments, and don't treat patients. */
const billers = (t, clinicId) => staffWho(clinicId, (s) => s['billing.invoices'] === 'full' && !granted(s['clinical.write']), t);
/** Those answerable for the money: accounts, managers and the owner. */
const finance = (t, clinicId) => staffWho(clinicId, (s) => granted(s['billing.invoices']) && s['billing.refunds'] === true, t);
const managers = (t, clinicId) => staffWho(clinicId, (s) => s['setup.manage'] === true, t);

// ---------------------------------------------------------------- appointments
async function apptOf(t, id) {
  const a = (await t.query(
    `SELECT a.id, a.clinic_id, a.patient_id, a.practitioner_id, a.starts_at, a.token_no, o.starts_at AS old_at, o.practitioner_id AS old_practitioner, coalesce(a.service_label, s.name) AS service,
            coalesce(p.name, 'A patient') AS patient, coalesce(u.display_name, u.name) AS practitioner, c.timezone, c.display_name AS clinic
       FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinics c ON c.id = a.clinic_id JOIN clinic_users u ON u.id = a.practitioner_id
       LEFT JOIN patients p ON p.id = a.patient_id LEFT JOIN appointments o ON o.id = a.rescheduled_from WHERE a.id = $1`,
    [id],
  )).rows[0];
  if (!a) return null;
  const tz = a.timezone || 'UTC';
  a.date = localParts(a.starts_at, tz).date;
  a.say = (at) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(at));
  const until = addDays(localParts(new Date(), tz).date, 1);
  // Today or tomorrow, or it was: someone may be about to act on the old plan.
  a.soon = [a.starts_at, a.old_at].filter(Boolean).some((at) => localParts(at, tz).date <= until);
  return a;
}
const calendar = (a) => `calendar?date=${a.date}`;
const change = (a) => (a.old_at ? `${a.say(a.old_at)}, now ${a.say(a.starts_at)}` : a.say(a.starts_at));

/** The patient booked, moved or cancelled online: whoever manages that practitioner's appointments. */
export const bookedOnline = (t, appointmentId, what) => safely(t, async (db) => {
  const a = await apptOf(db, appointmentId);
  if (!a) return;
  await notify(db, a.clinic_id, await whoMay(db, a.clinic_id, 'appointments.manage', [a.practitioner_id]), {
    kind: `online.${what}`, priority: a.soon ? 'high' : 'normal', broadcast: true, practitionerId: a.practitioner_id, path: calendar(a),
    title: { booked: `${a.patient} booked online`, moved: `${a.patient} moved their booking`, cancelled: `${a.patient} cancelled` }[what],
    body: `${a.service} with ${a.practitioner}, ${what === 'moved' ? change(a) : a.say(a.starts_at)}`,
  });
});

/** The clinic booked, moved, reassigned or cancelled: the practitioner(s) it concerns. `was`: who had it before. */
export const appointmentChanged = (t, appointmentId, what, { actorId, was = null, visits = 1 } = {}) => safely(t, async (db) => {
  const a = await apptOf(db, appointmentId);
  if (!a) return;
  const before = was ?? a.old_practitioner;
  const note = (title, kind) => ({ kind, title, body: `${a.service}, ${what === 'moved' ? change(a) : a.say(a.starts_at)}${visits > 1 ? ` and ${visits - 1} more` : ''}`, path: calendar(a), priority: a.soon ? 'high' : 'normal' });
  const isNew = what === 'booked' || (before && before !== a.practitioner_id);
  if (what === 'cancelled') await notify(db, a.clinic_id, [a.practitioner_id], note(`Cancelled: ${a.patient}`, 'appointment.cancelled'), actorId);
  else if (what === 'no_show') await notify(db, a.clinic_id, [a.practitioner_id], { ...note(`Didn’t come: ${a.patient}`, 'appointment.no_show'), priority: 'normal' }, actorId);
  else await notify(db, a.clinic_id, [a.practitioner_id], isNew ? note(`New appointment: ${a.patient}`, 'appointment.assigned') : note(`Moved: ${a.patient}`, 'appointment.moved'), actorId);
  if (what === 'moved' && before && before !== a.practitioner_id) await notify(db, a.clinic_id, [before], note(`${a.patient} is now with ${a.practitioner}`, 'appointment.moved'), actorId);
});

/** Checked in, or a walk-in: the practitioner and the nurses who assist them. */
export const patientArrived = (t, appointmentId, { actorId, walkIn = false } = {}) => safely(t, async (db) => {
  const a = await apptOf(db, appointmentId);
  if (!a) return;
  await notify(db, a.clinic_id, [a.practitioner_id, ...(await assistantsOf(db, a.clinic_id, a.practitioner_id))], {
    kind: 'arrival.checked_in', title: `${a.patient} ${walkIn ? 'walked in' : 'has arrived'}`, path: `visits/${a.id}`, broadcast: true, practitionerId: a.practitioner_id,
    body: [a.token_no && `No. ${a.token_no}`, `${a.service} with ${a.practitioner}`, !walkIn && a.say(a.starts_at)].filter(Boolean).join(' · '),
  }, actorId);
});

/** "I'm here" or "running late" from the patient's phone: the desk. */
export const patientSaid = (t, appointmentId, { late = null } = {}) => safely(t, async (db) => {
  const a = await apptOf(db, appointmentId);
  if (!a) return;
  await notify(db, a.clinic_id, await whoMay(db, a.clinic_id, 'appointments.manage', [a.practitioner_id]), {
    kind: 'arrival.said', title: late ? `${a.patient} is running ${late} minutes late` : `${a.patient} says they’re here`, body: `${a.service} with ${a.practitioner}, ${a.say(a.starts_at)}`,
    path: 'today', broadcast: true, practitionerId: a.practitioner_id,
  });
});

export const waitlistJoined = (t, clinicId, { name, service }) => safely(t, async (db) => {
  await notify(db, clinicId, await whoMay(db, clinicId, 'appointments.manage'), { kind: 'waitlist.joined', title: `${name || 'Someone'} joined the waiting list`, body: service, path: 'today', broadcast: true });
});

/** What the patient sees in the portal about a booking the clinic changed. */
export const tellPatient = (t, appointmentId, what, extra = {}) => safely(t, async (db) => {
  const a = await apptOf(db, appointmentId);
  if (!a) return;
  const at = `${a.service} at ${a.clinic}`;
  const say = {
    booked: ['Your appointment is booked', `${at}, ${a.say(a.starts_at)}`, 'normal'],
    moved: ['Your appointment has changed', `${at}, ${a.old_at ? change(a) : a.say(a.starts_at)} with ${a.practitioner}`, 'high'],
    cancelled: ['Your appointment was cancelled', `${at}, ${a.say(a.starts_at)}`, 'high'],
    late: [`The clinic is running ${extra.minutes} minutes late`, `${at}: expected about ${extra.newTime}`, 'high'],
    turn: ['It’s your turn', `${a.practitioner} is ready for you at ${a.clinic}`, 'urgent'],
  }[what];
  await notifyPatient(db, a.clinic_id, a.patient_id, { kind: `booking.${what}`, category: 'bookings', title: say[0], body: say[1], priority: say[2], path: '/my' });
});
export const tellPatientOffer = (t, clinic, patientId, { service, when, minutes }) => safely(t, (db) => notifyPatient(db, clinic.id, patientId, {
  kind: 'booking.offer', category: 'bookings', priority: 'high', title: 'A time is free for you', body: `${service} at ${clinic.display_name}, ${when}. Book it within ${minutes} minutes`, path: '/my',
}));

// ---------------------------------------------------------------- lab and pharmacy
/** A new order: the lab, and the nurses who collect samples for that practitioner. */
export const labOrdered = (t, clinic, order, { tests, actorId }) => safely(t, async (db) => {
  const urgent = order.priority === 'urgent';
  const nurses = await staffWho(clinic.id, (s) => s['lab.orders'] === 'collect', db);
  const near = (await assistantsOf(db, clinic.id, order.practitioner_id)).filter((id) => nurses.includes(id));
  await notify(db, clinic.id, [...(await labTeam(db, clinic.id)), ...near], {
    kind: 'lab.ordered', priority: urgent ? 'urgent' : 'normal', title: `${urgent ? 'Urgent lab order' : 'New lab order'} ${order.number}`, body: tests.join(', '), path: `lab/orders/${order.id}`,
    broadcast: true, practitionerId: order.practitioner_id,
  }, actorId);
});
export const labToCheck = (t, clinic, order, actorId) => safely(t, async (db) => {
  await notify(db, clinic.id, await releasers(db, clinic.id), {
    kind: 'lab.to_check', priority: order.priority === 'urgent' ? 'high' : 'normal', title: `Results of ${order.number} to check`, body: 'Release them, or send them back', path: `lab/orders/${order.id}`, broadcast: true,
  }, actorId);
});
/** A signed prescription is waiting: the pharmacy. */
export const prescriptionSigned = (t, clinic, rx, { medicines, replaced, actorId }) => safely(t, async (db) => {
  await notify(db, clinic.id, await pharmacists(db, clinic.id), {
    kind: 'prescription.new', title: `${replaced ? 'Changed prescription' : 'New prescription'} ${rx.number}`, body: medicines.join(', '), path: `prescriptions/${rx.id}`, broadcast: true, practitionerId: rx.practitioner_id,
  }, actorId);
});
/** Stock that went out: tells once, when it falls to its reorder level or runs out. `out`: how much left the shelf. */
export const stockWentOut = (t, clinic, medicineId, out) => safely(t, async (db) => {
  const today = localParts(new Date(), clinic.timezone || 'UTC').date;
  const m = (await db.query(
    `SELECT m.name, m.unit, m.reorder_level, m.is_active, coalesce(sum(b.qty) FILTER (WHERE b.expires_on IS NULL OR b.expires_on >= $2::date), 0) AS left
       FROM medicines m LEFT JOIN stock_batches b ON b.medicine_id = m.id WHERE m.id = $1 GROUP BY m.id`,
    [medicineId, today],
  )).rows[0];
  const [left, level] = [Number(m?.left), Number(m?.reorder_level)];
  const crossed = left <= level && left + out > level;
  const ranOut = left === 0 && out > 0;
  if (!m?.is_active || !(level > 0) || !(crossed || ranOut)) return;
  await notify(db, clinic.id, await stockKeepers(db, clinic.id), {
    kind: 'stock.low', title: ranOut ? `Out of stock: ${m.name}` : `Running low: ${m.name}`, body: ranOut ? 'None left that can be used' : `${left} ${m.unit || ''} left, reorder at ${level}`.replace(/\s+/g, ' '), path: `stock/${medicineId}`, broadcast: true,
  }); // also to whoever took the last of it: they order more
});

// ---------------------------------------------------------------- money
/** The visit is signed and its bill can be made: reception and accounts. */
export const readyToBill = (t, clinic, appointmentId, { amount, actorId }) => safely(t, async (db) => {
  const a = await apptOf(db, appointmentId);
  await notify(db, clinic.id, await billers(db, clinic.id), {
    kind: 'billing.ready', title: `Ready to bill: ${a.patient}`, body: `${a.service} with ${a.practitioner} · ${moneyOf(clinic.currency, amount)}`, path: `visits/${a.id}`, broadcast: true, practitionerId: a.practitioner_id,
  }, actorId);
});
/** An invoice was issued with something left to pay: accounts, and the patient. */
export const invoiceIssued = (t, clinic, invoiceId, actorId) => safely(t, async (db) => {
  const i = (await db.query('SELECT id, number, patient_id, total, paid, credited, refunded FROM invoices WHERE id = $1', [invoiceId])).rows[0];
  const due = Number(i.total) - Number(i.paid);
  if (due <= 0.005) return;
  await notify(db, clinic.id, await finance(db, clinic.id), { kind: 'invoice.due', title: `Payment due on ${i.number}`, body: moneyOf(clinic.currency, due), path: `invoices/${i.id}`, broadcast: true }, actorId);
  await notifyPatient(db, clinic.id, i.patient_id, { kind: 'bill.due', category: 'bills', title: 'You have a new bill', body: `${i.number} from ${clinic.display_name}: ${moneyOf(clinic.currency, due)} to pay`, path: '/my/bills' });
});
/** A payment came in, at the desk or online: accounts; online also reception, who weren't there to see it. And the patient. */
export const paymentReceived = (t, clinic, { invoiceId, patientId, amount, receipt, forWhat, online = false, actorId = null }) => safely(t, async (db) => {
  const who = [...(await finance(db, clinic.id)), ...(online ? await billers(db, clinic.id) : [])];
  await notify(db, clinic.id, who, {
    kind: 'payment.received', title: `${online ? 'Paid online' : 'Payment received'}: ${moneyOf(clinic.currency, amount)}`, body: `${forWhat} · receipt ${receipt}`, path: invoiceId ? `invoices/${invoiceId}` : 'collections', broadcast: true,
  }, actorId);
  await notifyPatient(db, clinic.id, patientId, { kind: 'bill.paid', category: 'bills', title: `Payment received: ${moneyOf(clinic.currency, amount)}`, body: `${forWhat} at ${clinic.display_name} · receipt ${receipt}`, path: '/my/bills' });
});
export const refundAsked = (t, clinic, { number, amount, why, actorId }) => safely(t, async (db) => {
  await notify(db, clinic.id, await staffWho(clinic.id, (s) => s['billing.refunds'] === true, db), { kind: 'approval', title: `Refund ${number} to approve`, body: `${moneyOf(clinic.currency, amount)} · ${why}`, path: 'refund-approvals', broadcast: true }, actorId);
});
/** Decided: whoever asked, and the patient when money goes back to them. */
export const refundDecided = (t, clinic, note, { approved, reason = '', actorId }) => safely(t, async (db) => {
  await notify(db, clinic.id, [note.requested_by], {
    kind: 'approval', title: `Refund ${note.number} was ${approved ? 'approved' : 'rejected'}`, body: reason || moneyOf(clinic.currency, note.amount), path: note.invoice_id ? `invoices/${note.invoice_id}` : 'today',
  }, actorId);
  if (approved && note.kind === 'refund') {
    await notifyPatient(db, clinic.id, note.patient_id, { kind: 'bill.refund', category: 'bills', title: `Refund approved: ${moneyOf(clinic.currency, note.amount)}`, body: `${clinic.display_name} · ${note.number}`, path: '/my/bills' });
  }
});
export const paymentMismatch = (t, clinic, { amount, note, actorId }) => safely(t, async (db) => {
  await notify(db, clinic.id, await finance(db, clinic.id), { kind: 'payment.mismatch', title: `A payment of ${moneyOf(clinic.currency, amount)} doesn’t match`, body: note, path: 'collections', broadcast: true }, actorId);
});
export const dayClosedWith = (t, clinic, { day, over, actorId }) => safely(t, async (db) => {
  if (Math.abs(over) < 0.01) return;
  await notify(db, clinic.id, await finance(db, clinic.id), {
    kind: 'day.difference', title: `Cash ${over > 0 ? 'over' : 'short'} by ${moneyOf(clinic.currency, Math.abs(over))}`, body: `When ${day} was closed`, path: `collections?date=${day}`, broadcast: true,
  }, actorId);
});
export const depositAsked = (t, clinic, patientId, { amount, forWhat, path = '/my/bills' }) => safely(t, (db) => notifyPatient(db, clinic.id, patientId, {
  kind: 'bill.asked', category: 'bills', title: `${clinic.display_name} asks you to pay ${moneyOf(clinic.currency, amount)}`, body: `${forWhat[0].toUpperCase()}${forWhat.slice(1)}. The link to pay is in the message they sent you`, path,
}));

// ---------------------------------------------------------------- records and replies, for the patient
const RECORD = {
  lab: ['Your test results are ready', (id) => `/my/records/lab/${id}`], letter: ['You have a new letter', (id) => `/my/records/letters/${id}`],
  summary: ['Your visit summary is ready', (id) => `/my/records/visits/${id}`], document: ['You have a new document', () => '/my/bills'],
};
export const recordShared = (t, clinic, patientId, what, id, body = '') => safely(t, (db) => notifyPatient(db, clinic.id, patientId, {
  kind: `record.${what}`, category: 'records', title: RECORD[what][0], body: [clinic.display_name, body].filter(Boolean).join(' · '), path: RECORD[what][1](id),
}));
export const clinicReplied = (t, clinic, patientId) => safely(t, (db) => notifyPatient(db, clinic.id, patientId, {
  kind: 'message.reply', category: 'messages', title: `${clinic.display_name} answered your question`, path: `/my/messages?clinic=${clinic.slug}`,
}));

// ---------------------------------------------------------------- leave
const MY_LEAVE = 'my-hr?tab=leave';
export const leaveAsked = (t, clinic, people, { name, leave, path, actorId }) => safely(t, async (db) => {
  await notify(db, clinic.id, people.map((p) => p.id), { kind: 'leave', title: `${name} asked for leave`, body: leave, path }, actorId);
});
export const leaveDecided = (t, clinic, userId, { approved, entered = false, body, actorId }) => safely(t, async (db) => {
  await notify(db, clinic.id, [userId], { kind: 'leave', title: entered ? 'Leave was entered for you' : approved ? 'Your leave is approved' : 'Your leave request was turned down', body, path: MY_LEAVE }, actorId);
});
/** Cancelled: by the person, their approvers hear of it; by someone else, the person. */
export const leaveCancelled = (t, clinic, { userId, name, people, leave, path, actorId }) => safely(t, async (db) => {
  if (actorId === userId) await notify(db, clinic.id, people.map((p) => p.id), { kind: 'leave.cancelled', title: `${name} cancelled their leave`, body: leave, path }, actorId);
  else await notify(db, clinic.id, [userId], { kind: 'leave', title: 'Your leave was cancelled', body: leave, path: MY_LEAVE }, actorId);
});

// ---------------------------------------------------------------- staff and running the clinic
/** One or two stars: those who run the clinic. Without the patient's name; the page shows it to those who may see it. */
export const lowRating = (t, clinicId, { rating }) => safely(t, async (db) => {
  await notify(db, clinicId, await managers(db, clinicId), { kind: 'feedback.low', title: `A visit was rated ${rating} of 5`, body: 'Read what the patient wrote', path: 'feedback', broadcast: true });
});
export const staffJoined = (t, clinicId, { userId, invitedBy }) => safely(t, async (db) => {
  const u = (await db.query('SELECT coalesce(display_name, name) AS name FROM clinic_users WHERE id = $1', [userId])).rows[0];
  await notify(db, clinicId, invitedBy ? [invitedBy] : await managers(db, clinicId), { kind: 'staff.joined', title: `${u.name} accepted the invite`, body: 'They can sign in now', path: `staff/${userId}` }, userId);
});
export const supportAsked = (t, clinicId, reason) => safely(t, async (db) => {
  await notify(db, clinicId, await staffWho(clinicId, (_s, u) => u.role === 'owner', db), { kind: 'support.requested', title: 'CareDayDesk support asks to open your workspace', body: reason, path: 'audit#support' });
});

// ---------------------------------------------------------------- the daily check
export async function dailyCheck(clinic, { unclosed, soonDays }) {
  const today = localParts(new Date(), clinic.timezone || 'UTC').date;
  const week = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7)); // its Monday
  if (unclosed.length) {
    await safely(null, async (t) => notify(t, clinic.id, await finance(t, clinic.id), {
      kind: 'day.unclosed', title: unclosed.length === 1 ? `Collections of ${unclosed[0].date} aren’t closed` : `Collections of ${unclosed.length} days aren’t closed`,
      body: 'Reconcile the payments and close the day', path: `collections?date=${unclosed[0].date}`, broadcast: true, once: `unclosed:${unclosed.at(-1).date}`,
    }));
  }
  if (clinic.settings?.modules?.pharmacy === false || clinic.settings?.clinicalRecords === false) return;
  const b = (await query(
    `SELECT count(*) FILTER (WHERE expires_on >= $2::date)::int AS soon, count(*) FILTER (WHERE expires_on < $2::date)::int AS expired
       FROM stock_batches WHERE clinic_id = $1 AND qty > 0 AND expires_on < $2::date + $3::int`,
    [clinic.id, today, soonDays],
  )).rows[0];
  if (!b.soon && !b.expired) return;
  await safely(null, async (t) => notify(t, clinic.id, await stockKeepers(t, clinic.id), {
    kind: 'stock.expiring', title: b.expired ? `${b.expired} expired ${b.expired === 1 ? 'batch' : 'batches'} on the shelf` : `${b.soon} ${b.soon === 1 ? 'batch expires' : 'batches expire'} soon`,
    body: b.expired && b.soon ? `${b.soon} more within ${soonDays} days` : b.expired ? 'Take them off the shelf' : `Within ${soonDays} days`,
    path: `stock?show=${b.expired ? 'expired' : 'expiring'}`, priority: b.expired ? 'high' : 'normal', broadcast: true, once: `expiry:${week}${b.expired ? ':expired' : ''}`,
  }));
}
