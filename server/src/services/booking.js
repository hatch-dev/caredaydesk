// Booking (P04–P08): a slot is held while the patient finishes (a 'held' appointment with a timer), then becomes a
// booking when their details are saved, or, for a service with a deposit, when the payment provider's verified event
// arrives. Holds and confirmations take a per-clinic lock and check the slot again, so a time is never double-booked;
// a payment that succeeds after its hold ran out is refunded automatically.
import { z } from 'zod';
import { config } from '../config.js';
import { checkPhone } from '../lib/phone.js';
import { WORLD_COUNTRY_BY_CODE } from '../worldCountries.js';
import { query, tx } from '../db.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { HttpError, validationError } from '../lib/http.js';
import { addDays, localParts, zonedInstant } from '../lib/zonedTime.js';
import { assignPractitioner, clinicNow, depositFor, loadBookingData, requireCare, rulesOf, termsNow, termsOf, timesOn } from './availability.js';
import { policyText } from './bookingRules.js';
import { invoicingOf, nextNumber } from './taxInvoices.js';
import { sendBalanceReceipts, settleBalance } from './portalBills.js';
import { audit } from '../lib/audit.js';
import { refundDeposit } from './billing.js';
import { chargeMissed } from './invoices.js';
import { onlinePaymentsOn } from './clinicPayments.js';
import { formsDueFor } from './clinicForms.js';
import { queueMessage, sendForAppointment, sendIntakeRequest } from './messages.js';
import { OWN_EMAIL, OWN_MOBILE, lockContacts, newContact, refusePortalContact } from './contacts.js';
import { bookedOnline, paymentReceived, waitlistJoined } from './notifyEvents.js';
import { checkBookingCode, emailVerified, sendBookingCode } from './bookingEmail.js';
import { addFamily, createAccountForBooking, emailOf, parsePerson, requireNewEmail, saveSelf, sendWelcome } from './patientAccount.js';
import { clinicBySlug, practitionerFor, serviceFor, whenLabel } from './portal.js';
import { offerFreedTime, offerOf, settleWaitlist } from './waitlist.js';
import { aheadOf, followUpsOf, mayRate, queuePathsOf } from './visitDay.js';

const lockClinic = (t, clinicId) => t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`booking:${clinicId}`]);
const PENDING_EXTRA_MINUTES = 15;

const fmtWhen = (clinic, instant) => {
  const p = localParts(instant, clinic.timezone || 'UTC');
  const d = new Date(`${p.date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${d}, ${p.time}`;
};

// ---------------------------------------------------------------- holds
/** Who may continue a hold: whoever has its token (made before signing in), or the account it belongs to. */
function mayUse(appt, token, account) {
  if (token && appt.hold_token_hash && appt.hold_token_hash === sha256(String(token))) return true;
  return !!account && appt.account_id === account.id;
}

async function loadAppointment(id, db = { query }) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  return (await db.query('SELECT * FROM appointments WHERE id = $1', [id])).rows[0] ?? null;
}

const liveHold = (a) => a.status === 'held' && new Date(a.hold_expires_at) > new Date();

/**
 * P04 "Hold … and continue": holds the time for the clinic's hold minutes. A new hold from the same booking (same
 * token) replaces the old one, so going back to pick another time releases it. `rescheduleOf`: one of the account's
 * bookings being moved (its own time counts as free; practitioner and service stay).
 */
export async function placeHold(slug, body, account) {
  const clinic = await clinicBySlug(slug);
  if (!clinic.onboarding?.booking_published || clinic.status !== 'active') {
    throw new HttpError(409, 'NOT_PUBLISHED', `${clinic.display_name} doesn’t take online bookings. Call ${clinic.phone} to book.`);
  }
  const rules = rulesOf(clinic);
  let original = null;
  if (body?.rescheduleOf) {
    original = await loadAppointment(body.rescheduleOf);
    if (!original || !account || original.account_id !== account.id || original.clinic_id !== clinic.id) throw new HttpError(404, 'NOT_FOUND', 'That booking isn’t on your account.');
    checkReschedule(clinic, original);
  }
  // Several services in one visit come as "id,id"; a moved booking keeps all of its own.
  const service = await serviceFor(clinic, original ? [original.service_id, ...(original.extra_service_ids ?? [])].join(',') : body?.serviceId, original ? null : body?.care);
  const date = String(body?.date ?? '');
  const time = String(body?.time ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw validationError({ time: 'Choose a time' });
  // SY-02: only as far ahead as the clinic takes bookings.
  const today = clinicNow(clinic).date;
  if (date < today || date > addDays(today, rules.maxDaysAhead)) throw new HttpError(422, 'BAD_DATE', `Choose a day in the next ${rules.maxDaysAhead} days.`);
  const token = body?.holdToken && typeof body.holdToken === 'string' ? body.holdToken : randomToken(24);

  const row = await tx(async (t) => {
    await lockClinic(t, clinic.id);
    // Release this booking's earlier hold first, so the same time can be held again.
    if (body?.replaceHoldId) {
      const prev = await loadAppointment(body.replaceHoldId, t);
      if (prev && prev.status === 'held' && mayUse(prev, token, account)) {
        await t.query(`UPDATE appointments SET status = 'released', hold_expires_at = NULL, updated_at = now() WHERE id = $1`, [prev.id]);
      }
    }
    const data = await loadBookingData(clinic, date, date, t);
    const chosen = original ? (original.chose_practitioner ? original.practitioner_id : null) : body?.practitionerId;
    const p = practitionerFor(data, service, original ? original.practitioner_id : chosen);
    if (!p) requireCare(data, service);
    const entry = timesOn(data, service, date, { practitionerId: p?.id, skip: original ? [original.id] : [] }).times.find((x) => x.time === time);
    if (!entry?.free) throw new HttpError(409, 'TAKEN', 'Someone else just took that time. Choose another.');
    const practitionerId = p?.id ?? assignPractitioner(data, date, entry);
    const starts = zonedInstant(date, time, data.tz);
    const ends = new Date(starts.getTime() + service.duration_min * 60_000);
    const busy = new Date(ends.getTime() + service.buffer_min * 60_000);
    return (
      await t.query(
        `INSERT INTO appointments (clinic_id, account_id, patient_id, service_id, practitioner_id, chose_practitioner, starts_at, ends_at, busy_until,
                                   resource_ids, status, hold_expires_at, hold_token_hash, price, deposit, rescheduled_from, extra_service_ids, service_label, reason, terms, urgent, care_specialty)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'held', now() + make_interval(mins => $11), $12, $13, $14, $15, $16, $17, $18, $19, $20, $21) RETURNING *`,
        [
          clinic.id, account?.id ?? null, original?.patient_id ?? null, service.id, practitionerId, original ? original.chose_practitioner : !!p,
          starts, ends, busy, entry.resources[practitionerId] ?? [], rules.checkoutHoldMinutes, sha256(token),
          service.price, original ? 0 : depositFor(rules, service), original?.id ?? null, service.ids?.slice(1) ?? [], service.ids ? service.name : null,
          // "Others": the service the patient wrote on the list comes with the hold (the details step shows it).
          !original && service.kind !== 'regular' ? String(body?.reason ?? '').trim().slice(0, 1000) || null : original?.reason ?? null,
          original ? original.terms : termsNow(clinic),
          original ? original.urgent : service.kind === 'emergency',
          original ? original.care_specialty : service.care ?? null,
        ],
      )
    ).rows[0];
  });
  return { hold: await holdJson(row, clinic), holdToken: token };
}

/**
 * Appointments the time pickers treat as free for this patient: their own current hold (going back to pick another
 * time) and the booking they are moving.
 */
export async function ownSkips({ holdId, rescheduleOf }, token, account) {
  const skip = [];
  const hold = holdId ? await loadAppointment(holdId) : null;
  if (hold && hold.status === 'held' && mayUse(hold, token, account)) skip.push(hold.id);
  const old = rescheduleOf && account ? await loadAppointment(rescheduleOf) : null;
  if (old && old.account_id === account.id && old.status === 'confirmed') skip.push(old.id);
  return skip;
}

/** A hold (or the booking it became) as the booking screens show it. */
async function holdJson(a, clinic) {
  const extra = (
    await query(
      `SELECT coalesce(a.service_label, s.name) AS service, s.kind, u.display_name, u.name AS practitioner_name, p.name AS patient
         FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinic_users u ON u.id = a.practitioner_id
         LEFT JOIN patients p ON p.id = a.patient_id WHERE a.id = $1`,
      [a.id],
    )
  ).rows[0];
  const status = a.status === 'held' && !liveHold(a) ? 'expired' : a.status;
  const start = localParts(a.starts_at, clinic.timezone || 'UTC');
  const pay = (await query(`SELECT id, status, amount FROM patient_payments WHERE appointment_id = $1 ORDER BY created_at DESC LIMIT 1`, [a.id])).rows[0];
  return {
    id: a.id,
    ref: a.status === 'confirmed' || a.status === 'cancelled' ? a.ref : null,
    status,
    expiresAt: a.status === 'held' ? a.hold_expires_at : null,
    secondsLeft: a.status === 'held' ? Math.max(0, Math.floor((new Date(a.hold_expires_at) - Date.now()) / 1000)) : 0,
    date: start.date,
    time: start.time,
    endTime: localParts(a.ends_at, clinic.timezone || 'UTC').time,
    when: fmtWhen(clinic, a.starts_at),
    clinic: {
      slug: clinic.slug,
      name: clinic.display_name,
      area: [clinic.address_line2, clinic.city].filter(Boolean).join(', '),
      address: [clinic.address_line, clinic.address_line2, clinic.city, clinic.postal_code].filter(Boolean).join(', '),
      phone: clinic.phone,
      country: clinic.address_country ?? clinic.country,
      currency: clinic.currency,
      timezone: clinic.timezone,
    },
    rules: { holdMinutes: rulesOf(clinic).checkoutHoldMinutes, freeCancellationHours: termsOf(clinic, a).freeCancellationHours, policy: policyText(termsOf(clinic, a)) },
    freeUntil: cutoffOf(clinic, a),
    serviceId: a.service_id,
    // Every service of the visit, as the time step takes them ("id,id").
    serviceIds: [a.service_id, ...(a.extra_service_ids ?? [])].join(','),
    practitionerId: a.chose_practitioner ? a.practitioner_id : null,
    service: extra.service,
    // regular | emergency | other: the last two ask what the problem is.
    kind: extra.kind,
    care: a.care_specialty,
    reason: a.reason ?? '',
    durationMin: Math.round((new Date(a.ends_at) - new Date(a.starts_at)) / 60_000),
    // "Any available" stays that until the booking is confirmed; then the assigned practitioner is shown.
    practitioner: a.chose_practitioner || a.status === 'confirmed' ? extra.display_name || extra.practitioner_name : null,
    chosePractitioner: a.chose_practitioner,
    patient: extra.patient,
    price: a.price == null ? null : Number(a.price),
    deposit: Number(a.deposit),
    payment: pay ? { id: pay.id, status: pay.status, amount: Number(pay.amount) } : null,
    rescheduleOf: a.rescheduled_from,
    // Moving a booking: the time it is moving from, for the confirm page.
    movingFrom: a.rescheduled_from
      ? await query('SELECT starts_at FROM appointments WHERE id = $1', [a.rescheduled_from]).then((r) => (r.rows[0] ? fmtWhen(clinic, r.rows[0].starts_at) : null))
      : null,
  };
}

export async function getHold(id, token, account) {
  const a = await loadAppointment(id);
  if (!a || !mayUse(a, token, account)) throw new HttpError(404, 'HOLD_NOT_FOUND', 'That booking couldn’t be found. Start again.');
  const clinic = (await query('SELECT * FROM clinics WHERE id = $1', [a.clinic_id])).rows[0];
  if (a.status === 'held' && !liveHold(a)) {
    await query(`UPDATE appointments SET status = 'released', updated_at = now() WHERE id = $1 AND status = 'held' AND hold_expires_at <= now()`, [a.id]);
    a.status = 'released';
  }
  const json = await holdJson(a, clinic);
  if (a.status === 'released') json.status = 'expired';
  // This booking made the patient's account, and the emailed password is still the one in use.
  json.newAccount = a.status === 'confirmed' && !!(await query('SELECT 1 FROM patient_accounts WHERE id = $1 AND must_change_password AND created_at >= $2', [a.account_id, a.created_at])).rowCount;
  return json;
}

/** "Pick another time" releases the hold straight away. */
export async function releaseHold(id, token, account) {
  const a = await loadAppointment(id);
  if (!a || !mayUse(a, token, account)) throw new HttpError(404, 'HOLD_NOT_FOUND', 'That booking couldn’t be found.');
  await query(`UPDATE appointments SET status = 'released', hold_expires_at = NULL, updated_at = now() WHERE id = $1 AND status = 'held'`, [a.id]);
}

// ---------------------------------------------------------------- P05 details, then confirm or pay
/** Who the appointment is for: the account holder, a family member, or a new family member. */
async function patientFor(t, account, body) {
  const forId = body?.patientId;
  if (body?.newMember) return (await addFamily(account, body.newMember, t)).id;
  if (forId && forId !== 'self') {
    const p = (await t.query(`SELECT id FROM patients WHERE id = $1 AND account_id = $2 AND relation <> 'self' AND removed_at IS NULL`, [forId, account.id])).rows[0];
    if (!p) throw validationError({ patientId: 'Choose who this appointment is for' });
    // Their details as entered on the form.
    if (body?.details) {
      const v = parsePerson({ ...body.details, relation: 'other' }, true);
      await t.query(
        `UPDATE patients SET name = $2, date_of_birth = $3, gender = $4, allergies = $5, conditions = $6,
                mobile = CASE WHEN $7::boolean THEN $8 ELSE mobile END, updated_at = now() WHERE id = $1`,
        [p.id, v.name, v.dateOfBirth || null, v.gender || null, v.allergies || null, v.conditions || null, v.mobile !== undefined, v.mobile || null],
      );
    }
    return p.id;
  }
  // The booking form has no address field: keep the one saved on the profile.
  const saved = (await t.query(`SELECT address FROM patients WHERE account_id = $1 AND relation = 'self'`, [account.id])).rows[0];
  return (await saveSelf(account, { address: saved?.address ?? '', ...(body?.details ?? {}), email: body?.email }, t)).id;
}

/** The held time a first booking confirms its email for (the codes belong to its token). */
async function holdForEmail(id, token) {
  const a = await loadAppointment(id);
  if (!a || !mayUse(a, token, null)) throw new HttpError(404, 'HOLD_NOT_FOUND', 'That booking couldn’t be found. Start again.');
  if (!liveHold(a)) throw new HttpError(409, 'HOLD_EXPIRED', 'Your hold on this time ended. Pick a time again.');
  return a;
}

/** "Verify" next to the email on the details step: sends the code. An email with an account signs in instead. */
export async function sendEmailCode(id, token, body, ip) {
  const a = await holdForEmail(id, token);
  const email = emailOf(body?.email);
  await requireNewEmail(email);
  const clinic = (await query('SELECT display_name, phone FROM clinics WHERE id = $1', [a.clinic_id])).rows[0];
  return sendBookingCode(a.hold_token_hash, email, clinic, ip);
}

export async function checkEmailCode(id, token, body) {
  const a = await holdForEmail(id, token);
  return checkBookingCode(a.hold_token_hash, emailOf(body?.email), body?.code);
}

/**
 * Saves who the appointment is for and their answers, then confirms it (no deposit) or starts the deposit payment.
 * Signed out (a first booking): the details are the patient's own, the email is required and must be verified with the
 * code sent to it (bookingEmail.js), and an account is made from it; its sign-in details are emailed and the patient is signed in (the route sets the cookie from `session`).
 * Returns { hold, next: 'confirmed' | 'deposit', session? }.
 */
export async function saveDetails(id, token, account, body, ctx = {}) {
  const peek = await loadAppointment(id);
  if (peek?.rescheduled_from) {
    if (!account) throw new HttpError(401, 'SIGN_IN', 'Sign in with your email and password to continue.');
    return confirmReschedule(peek, token, account, id);
  }
  const guest = !account;
  if (guest && (body?.newMember || (body?.patientId && body.patientId !== 'self'))) {
    throw new HttpError(401, 'SIGN_IN', 'Sign in to book for a family member.');
  }
  // Everything missing is reported at once. The clinic needs the patient's name, date of birth and gender.
  const fields = {};
  const person = body?.newMember ?? body?.details ?? {};
  if (String(person.name ?? '').trim().length < 2) fields.name = 'Enter the full name';
  if (!String(person.dateOfBirth ?? '').trim()) fields.dateOfBirth = 'Enter the date of birth';
  if (!String(person.gender ?? '').trim()) fields.gender = 'Choose the gender';
  const forSelf = !body?.newMember && (!body?.patientId || body.patientId === 'self');
  if (forSelf && (guest || typeof person.mobile === 'string') && !String(person.mobile ?? '').trim()) fields.mobile = 'Enter your mobile number';
  const email = String(body?.email ?? '').trim().toLowerCase();
  if (guest && !email) fields.email = 'Enter your email: your booking and sign-in details go there';
  else if (guest && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fields.email = 'Enter a valid email address';
  // A hold that ended or isn't theirs is told apart below.
  else if (guest && peek && mayUse(peek, token, null) && liveHold(peek) && !(await emailVerified(peek.hold_token_hash, email))) {
    await requireNewEmail(email);
    fields.email = 'Verify your email: press Verify and type the code we send';
  }
  const kind = peek && (await query('SELECT kind FROM clinic_services WHERE id = $1', [peek.service_id])).rows[0]?.kind;
  if (kind && kind !== 'regular' && !String(body?.reason ?? '').trim()) {
    fields.reason = kind === 'emergency' ? 'Tell the clinic what the emergency is' : 'Write the service you need';
  }
  if (!body?.agree) fields.agree = 'Agree to the clinic’s terms to book';
  if (Object.keys(fields).length) throw validationError(fields);
  let made = null;
  const result = await tx(async (t) => {
    const a = await loadAppointment(id, t);
    if (!a || !mayUse(a, token, account)) throw new HttpError(404, 'HOLD_NOT_FOUND', 'That booking couldn’t be found. Start again.');
    const clinic = (await t.query('SELECT * FROM clinics WHERE id = $1', [a.clinic_id])).rows[0];
    await lockClinic(t, clinic.id);
    const fresh = (await t.query('SELECT * FROM appointments WHERE id = $1', [a.id])).rows[0];
    if (fresh.status === 'confirmed') return { a: fresh, clinic, already: true };
    if (!liveHold(fresh)) throw new HttpError(409, 'HOLD_EXPIRED', 'Your hold on this time ended. Pick a time again.');
    await stillOffered(t, clinic, fresh);
    // Before the account is made, as the desk does it: the two never wait for each other.
    await lockContacts(t, clinic.id);
    if (guest) {
      const v = parsePerson(body?.details ?? {});
      made = await createAccountForBooking(t, { email, mobile: v.mobile }, ctx);
      account = made.account;
    }
    const patientOf = async (where, value) => (await t.query(
      `SELECT p.id, ${OWN_MOBILE} AS mobile, ${OWN_EMAIL} AS email, EXISTS (SELECT 1 FROM clinic_patients cp WHERE cp.patient_id = p.id AND cp.clinic_id = $2) AS here
         FROM patients p JOIN patient_accounts acc ON acc.id = p.account_id WHERE p.account_id = $1 AND p.removed_at IS NULL AND ${where}`,
      value ? [account.id, clinic.id, value] : [account.id, clinic.id],
    )).rows[0];
    const was = body?.newMember ? null : forSelf ? await patientOf(`p.relation = 'self'`) : await patientOf('p.id::text = $3', String(body.patientId));
    const patientId = await patientFor(t, account, body);
    // A mobile or email another patient of this clinic has isn't taken twice. Someone who is a patient here already is
    // asked only about what they changed; anyone else is new to this clinic. A first booking has confirmed its email.
    await refusePortalContact(t, [clinic.id], newContact(await patientOf('p.id = $3', patientId), was?.here ? was : null), { accountId: account.id, signedIn: !guest, phone: clinic.phone });
    // What the form says about the person booked for, a family member just added included.
    const intake = { allergies: String(person.allergies ?? '').trim().slice(0, 300), conditions: String(person.conditions ?? '').trim().slice(0, 500) };
    const reminders = { whatsapp: !!body?.reminders?.whatsapp, sms: !!body?.reminders?.sms };
    await t.query(
      `UPDATE appointments SET account_id = $2, patient_id = $3, reason = $4, intake = $5, reminders = $6, updated_at = now() WHERE id = $1`,
      [a.id, account.id, patientId, String(body?.reason ?? '').trim().slice(0, 1000) || null, JSON.stringify(intake), JSON.stringify(reminders)],
    );
    for (const [kind, detail] of [['terms', 'Clinic terms'], ['privacy', 'Privacy notice'], ['cancellation', `Free cancellation until ${rulesOf(clinic).freeCancellationHours} hours before`]]) {
      await t.query('INSERT INTO patient_consents (account_id, clinic_id, kind, detail) VALUES ($1, $2, $3, $4)', [account.id, clinic.id, kind, detail]);
    }
    const prefs = { ...account.prefs, whatsapp: reminders.whatsapp, sms: reminders.sms };
    await t.query('UPDATE patient_accounts SET prefs = $2, updated_at = now() WHERE id = $1', [account.id, JSON.stringify(prefs)]);
    const updated = (await t.query('SELECT * FROM appointments WHERE id = $1', [a.id])).rows[0];
    if (Number(updated.deposit) > 0) {
      const open = (await t.query(`SELECT id FROM patient_payments WHERE appointment_id = $1 AND status IN ('created', 'pending', 'failed')`, [a.id])).rows[0];
      if (!open) {
        await t.query(
          `INSERT INTO patient_payments (clinic_id, account_id, appointment_id, kind, amount, currency, provider) VALUES ($1, $2, $3, 'deposit', $4, $5, $6)`,
          [clinic.id, account.id, a.id, updated.deposit, clinic.currency || 'INR', PAYMENT_PROVIDER],
        );
      }
      return { a: updated, clinic, deposit: true };
    }
    if (updated.rescheduled_from) await finishReschedule(t, updated);
    await confirm(t, updated);
    return { a: updated, clinic };
  });
  if (!result.deposit && !result.already) await sendConfirmation(result.a.id);
  if (made) {
    try { await sendWelcome(made.account, made.tempPassword, result.clinic.name); } catch (e) { console.error('welcome email failed', e); }
  }
  return {
    hold: await getHold(id, token, account),
    next: result.deposit ? 'deposit' : 'confirmed',
    ...(made ? { session: made.token, newAccount: true } : {}),
  };
}

/** While the time was held: is the clinic still open to bookings, and does the practitioner still work there? */
async function stillOffered(t, clinic, a) {
  const p = (await t.query(`SELECT 1 FROM clinic_users WHERE id = $1 AND is_practitioner AND status = 'active'`, [a.practitioner_id])).rows[0];
  if (clinic.status !== 'active') throw new HttpError(409, 'NOT_PUBLISHED', `${clinic.display_name} has paused online booking. Call ${clinic.phone} to book.`);
  if (!p) throw new HttpError(409, 'HOLD_EXPIRED', 'That practitioner isn’t taking bookings any more. Pick a time again.');
}

/** A moved booking keeps its patient, answers and deposit: confirming the new time is all that's left. */
async function confirmReschedule(a, token, account, id) {
  if (!mayUse(a, token, account) || a.account_id !== account.id) throw new HttpError(404, 'HOLD_NOT_FOUND', 'That booking couldn’t be found. Start again.');
  const done = await tx(async (t) => {
    await lockClinic(t, a.clinic_id);
    const fresh = (await t.query('SELECT * FROM appointments WHERE id = $1', [a.id])).rows[0];
    if (fresh.status === 'confirmed') return false;
    if (!liveHold(fresh)) throw new HttpError(409, 'HOLD_EXPIRED', 'Your hold on this time ended. Pick a time again.');
    await stillOffered(t, (await t.query('SELECT * FROM clinics WHERE id = $1', [a.clinic_id])).rows[0], fresh);
    await finishReschedule(t, fresh);
    await confirm(t, fresh);
    return true;
  });
  if (done) await sendConfirmation(a.id);
  return { hold: await getHold(id, token, account), next: 'confirmed' };
}

async function confirm(t, a) {
  await t.query(`UPDATE appointments SET status = 'confirmed', hold_expires_at = NULL, hold_token_hash = NULL, confirmed_at = now(), updated_at = now() WHERE id = $1`, [a.id]);
  await queueMessage(t, a.clinic_id, a.rescheduled_from ? 'booking_moved' : 'booking_confirmed', { appointmentId: a.id });
  // The patient is now one of the clinic's patients (front desk search and records).
  const { patient_id: patientId } = (await t.query('SELECT patient_id FROM appointments WHERE id = $1', [a.id])).rows[0];
  if (patientId) await t.query('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [a.clinic_id, patientId]);
  // Booked: no longer waiting for this service, and other offers of this time end.
  await settleWaitlist(t, { ...a, patient_id: patientId });
  if (patientId) {
    await t.query(`UPDATE patient_recalls SET status = 'booked' WHERE clinic_id = $1 AND patient_id = $2 AND status = 'due' AND (service_id IS NULL OR service_id = $3)`, [a.clinic_id, patientId, a.service_id]);
  }
  // SY-16: booked (or moved) by the patient online, in the clinic's audit trail.
  const r = (await t.query(
    `SELECT coalesce(a.service_label, s.name) AS service, a.starts_at, a.account_id, a.rescheduled_from, o.starts_at AS old_at, c.timezone
       FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinics c ON c.id = a.clinic_id
       LEFT JOIN appointments o ON o.id = a.rescheduled_from WHERE a.id = $1`,
    [a.id],
  )).rows[0];
  const tz = { timezone: r.timezone };
  await audit({
    actorType: 'patient', actorId: r.account_id, action: r.rescheduled_from ? 'appointment.rescheduled' : 'appointment.booked',
    clinicId: a.clinic_id, targetType: 'appointment', targetId: a.id,
    meta: r.rescheduled_from ? { from: fmtWhen(tz, r.old_at), when: fmtWhen(tz, r.starts_at), online: true } : { service: r.service, when: fmtWhen(tz, r.starts_at), online: true },
  }, t);
  await bookedOnline(t, a.id, r.rescheduled_from ? 'moved' : 'booked');
}

/** The moved booking is cancelled once its new time is confirmed; its deposit goes with the new one. */
async function finishReschedule(t, a) {
  const old = (await t.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [a.rescheduled_from])).rows[0];
  if (!old || old.status !== 'confirmed') throw new HttpError(409, 'CHANGED', 'That booking was changed meanwhile. Check My bookings.');
  await t.query(
    `UPDATE appointments SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'patient', cancel_reason = 'Rescheduled', updated_at = now() WHERE id = $1`,
    [old.id],
  );
  // Everything the booking carried comes along: the desk's note, its place in a series, who booked it and the forms filled in for it.
  await t.query(
    `UPDATE appointments SET deposit = $2, reschedules = $3, reason = coalesce(reason, $4), intake = coalesce(intake, $5), desk_note = coalesce(desk_note, $6),
            series_id = $7, series_no = $8, series_of = $9, source = $10, booked_by = $11 WHERE id = $1`,
    [a.id, old.deposit, old.reschedules + 1, old.reason, old.intake, old.desk_note, old.series_id, old.series_no, old.series_of, old.source, old.booked_by],
  );
  await t.query('UPDATE patient_form_responses SET appointment_id = $2 WHERE appointment_id = $1', [old.id, a.id]);
  await t.query(`UPDATE patient_payments SET appointment_id = $2, updated_at = now() WHERE appointment_id = $1 AND (status = 'paid' OR link_id IS NOT NULL)`, [old.id, a.id]);
  await t.query('UPDATE payment_links SET appointment_id = $2 WHERE appointment_id = $1', [old.id, a.id]);
}

/** Booking confirmed (or moved, for a rescheduled booking): always sent; then the intake form request. */
async function sendConfirmation(appointmentId) {
  const a = (await query('SELECT a.rescheduled_from, c.* FROM appointments a JOIN clinics c ON c.id = a.clinic_id WHERE a.id = $1', [appointmentId])).rows[0];
  if (!a) return [];
  const { rescheduled_from: moved, ...clinic } = a;
  const { sent } = await sendForAppointment(clinic, moved ? 'booking_moved' : 'booking_confirmed', appointmentId);
  if (!moved) await sendIntakeRequest(clinic, appointmentId, (await formsDueFor([appointmentId])).get(appointmentId));
  // The old time of a moved booking goes to the waiting list.
  if (moved) await offerFreedTime(clinic.id, (await query('SELECT * FROM appointments WHERE id = $1', [moved])).rows[0]);
  await query('UPDATE appointments SET reminders = coalesce(reminders, \'{}\'::jsonb) || $2 WHERE id = $1', [appointmentId, JSON.stringify({ sentBy: sent })]);
  return sent;
}

// ---------------------------------------------------------------- P06 deposits through the payment provider
// Only a test provider exists so far: its hosted checkout is a page of this app that says what the provider would.
// A real provider (e.g. Razorpay) slots in here: createCheckout returns its hosted page, its signed webhook calls
// paymentEvent.
const PAYMENT_PROVIDER = 'test';

async function loadPayment(id, account) {
  const p = /^[0-9a-f-]{36}$/i.test(String(id)) ? (await query('SELECT * FROM patient_payments WHERE id = $1', [id])).rows[0] : null;
  if (!p || (account && p.account_id !== account.id)) throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'That payment couldn’t be found.');
  return p;
}

/** "Pay securely": the provider's checkout page to send the patient to. */
export async function startCheckout(paymentId, account) {
  const p = await loadPayment(paymentId, account);
  if (p.status === 'paid' || p.status === 'refunded') throw new HttpError(409, 'ALREADY_PAID', 'This deposit is already paid.');
  if (p.kind !== 'deposit') throw new HttpError(409, 'NOT_A_DEPOSIT', 'Start the payment again from Bills & records.');
  const a = await loadAppointment(p.appointment_id);
  if (!a || !liveHold(a)) throw new HttpError(409, 'HOLD_EXPIRED', 'Your hold on this time ended. Pick a time again.');
  if (!onlinePaymentsOn((await query('SELECT settings FROM clinics WHERE id = $1', [p.clinic_id])).rows[0])) {
    throw new HttpError(409, 'NO_ONLINE_PAYMENTS', 'The clinic isn’t taking payments online right now. Call the clinic to finish booking.');
  }
  await query(`UPDATE patient_payments SET status = 'created', updated_at = now() WHERE id = $1 AND status = 'failed'`, [p.id]);
  return { url: `/pay/test/${p.id}` };
}

/** What the test checkout page shows. */
export async function testCheckout(paymentId) {
  if (config.isProd) throw new HttpError(404, 'NOT_FOUND', 'Unknown page.');
  const p = await loadPayment(paymentId);
  const c = (await query('SELECT display_name, slug FROM clinics WHERE id = $1', [p.clinic_id])).rows[0];
  return {
    id: p.id, amount: Number(p.amount), currency: p.currency, status: p.status, merchant: c.display_name, slug: c.slug, holdId: p.appointment_id,
    kind: p.kind, returnTo: p.link_id ? null : p.kind === 'balance' ? '/my/bills' : `/book/hold/${p.appointment_id}`,
  };
}

/**
 * A verified event from the payment provider: 'paid', 'failed' or 'pending'. A payment that arrives after the hold
 * ran out is refunded at once and the patient is told: the slot is never double-booked.
 */
export async function paymentEvent(paymentId, outcome, providerRef = null) {
  const out = await tx(async (t) => {
    const p = /^[0-9a-f-]{36}$/i.test(String(paymentId))
      ? (await t.query('SELECT * FROM patient_payments WHERE id = $1 FOR UPDATE', [paymentId])).rows[0]
      : null;
    if (!p) return { rejected: { clinicId: null, reason: 'Unknown payment', outcome, ref: String(paymentId).slice(0, 80) } };
    if (p.status === 'paid' || p.status === 'refunded') {
      // Events can arrive twice: the same 'paid' again is fine; a contradicting one is refused and logged.
      if (outcome !== 'paid') return { status: p.status, rejected: { clinicId: p.clinic_id, paymentId: p.id, reason: 'Payment already settled', outcome, status: p.status } };
      return { status: p.status };
    }
    if (p.kind === 'balance') return settleBalance(t, p, outcome, providerRef);
    await lockClinic(t, p.clinic_id);
    const a = (await t.query('SELECT * FROM appointments WHERE id = $1', [p.appointment_id])).rows[0];
    if (outcome === 'failed') {
      await t.query(`UPDATE patient_payments SET status = 'failed', provider_ref = coalesce($2, provider_ref), updated_at = now() WHERE id = $1`, [p.id, providerRef]);
      return { status: 'failed' };
    }
    if (outcome === 'pending') {
      await t.query(`UPDATE patient_payments SET status = 'pending', provider_ref = coalesce($2, provider_ref), updated_at = now() WHERE id = $1`, [p.id, providerRef]);
      // The hold is kept while the bank confirms. One that already ran out stays ended: someone else may have the time.
      await t.query(
        `UPDATE appointments SET hold_expires_at = greatest(hold_expires_at, now() + make_interval(mins => $2)), updated_at = now()
          WHERE id = $1 AND status = 'held' AND hold_expires_at > now()`,
        [a.id, PENDING_EXTRA_MINUTES],
      );
      return { status: 'pending' };
    }
    const receipt = await nextNumber(t, (await t.query('SELECT * FROM clinics WHERE id = $1', [p.clinic_id])).rows[0], 'receipt');
    if (a && liveHold(a)) {
      await t.query(
        `UPDATE patient_payments SET status = 'paid', paid_at = now(), receipt_no = $2, provider_ref = coalesce($3, provider_ref), updated_at = now() WHERE id = $1`,
        [p.id, receipt, providerRef],
      );
      if (a.rescheduled_from) await finishReschedule(t, a);
      await confirm(t, a);
      await depositPaid(t, p, receipt);
      return { status: 'paid', confirmed: a.id };
    }
    // A deposit asked for by link (FD-17): the booking is already made; it only has to be still on and not paid twice.
    if (p.link_id && a) {
      const now = (await t.query('SELECT status FROM appointments WHERE id = $1 FOR UPDATE', [a.id])).rows[0].status;
      const twice = (await t.query(`SELECT 1 FROM patient_payments WHERE appointment_id = $1 AND kind = 'deposit' AND status = 'paid' LIMIT 1`, [a.id])).rows[0];
      if (['confirmed', 'arrived', 'in_treatment'].includes(now) && !twice) {
        await t.query(
          `UPDATE patient_payments SET status = 'paid', paid_at = now(), receipt_no = $2, provider_ref = coalesce($3, provider_ref), updated_at = now() WHERE id = $1`,
          [p.id, receipt, providerRef],
        );
        await t.query('UPDATE appointments SET deposit = $2, updated_at = now() WHERE id = $1', [a.id, p.amount]);
        await depositPaid(t, p, receipt);
        await audit({ actorType: 'system', action: 'payment.online', clinicId: a.clinic_id, targetType: 'appointment', targetId: a.id, meta: { deposit: true, amount: Number(p.amount), receipt } }, t);
        return { status: 'paid' };
      }
    }
    // Too late: the hold ran out, or the patient picked another time. Refund in full and tell them (SY-07).
    await t.query(
      `UPDATE patient_payments SET status = 'refunded', paid_at = now(), refunded_at = now(), receipt_no = $2, refund_reason = $4,
              provider_ref = coalesce($3, provider_ref), updated_at = now() WHERE id = $1`,
      [p.id, receipt, providerRef, p.link_id ? 'The booking had changed' : 'The time was no longer held'],
    );
    if (a?.status === 'held') await t.query(`UPDATE appointments SET status = 'released', updated_at = now() WHERE id = $1`, [a.id]);
    if (a) {
      await audit({
        actorType: 'system', action: 'payment.late_refunded', clinicId: a.clinic_id, targetType: 'appointment', targetId: a.id,
        meta: { amount: Number(p.amount), receipt },
      }, t);
    }
    return { status: 'refunded', lateRefund: a?.id };
  });
  if (out.lateRefund) await sendLateRefund(out.lateRefund, paymentId);
  if (out.confirmed) await sendConfirmation(out.confirmed);
  if (out.receipts) await sendBalanceReceipts(out.receipts);
  if (out.rejected) {
    const { clinicId, paymentId: id, ...meta } = out.rejected;
    await audit({ actorType: 'system', action: 'payment.event_rejected', clinicId, targetType: 'payment', targetId: id ?? null, meta });
    if (!id) throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'Unknown payment.');
  }
  const { receipts, rejected, lateRefund, ...rest } = out;
  return rest;
}

async function depositPaid(t, p, receipt) {
  const { rows: [r] } = await t.query('SELECT a.ref, a.patient_id, c.id, c.currency, c.display_name FROM appointments a JOIN clinics c ON c.id = a.clinic_id WHERE a.id = $1', [p.appointment_id]);
  await paymentReceived(t, r, { patientId: r.patient_id, amount: p.amount, receipt, forWhat: `Deposit for booking ${r.ref}`, online: true });
}

/** Tells the patient their late deposit went back, on the first channel that reaches them. */
async function sendLateRefund(appointmentId, paymentId) {
  const p = (await query('SELECT amount, currency, clinic_id FROM patient_payments WHERE id = $1', [paymentId])).rows[0];
  const clinic = (await query('SELECT * FROM clinics WHERE id = $1', [p.clinic_id])).rows[0];
  await sendForAppointment(clinic, 'late_refund', appointmentId, { amount: `${p.currency} ${Number(p.amount).toFixed(2)}`, book_link: `${config.clinicAppUrl}/book/${clinic.slug}` });
}

export async function paymentState(paymentId, account) {
  const p = await loadPayment(paymentId, account);
  return { id: p.id, status: p.status, amount: Number(p.amount), currency: p.currency, receiptNo: p.receipt_no, refundReason: p.refund_reason, holdId: p.appointment_id };
}

/** Receipt for a paid deposit (P07 "Receipt"), as plain text. */
export async function receipt(paymentId, account) {
  const p = await loadPayment(paymentId, account);
  if (!p.receipt_no) throw new HttpError(404, 'NO_RECEIPT', 'There is no receipt for this payment yet.');
  const r = (
    await query(
      `SELECT c.display_name, c.address_line, c.city, c.tax_id, c.timezone, c.settings, c.invoice_prefix, a.ref, a.starts_at, coalesce(a.service_label, s.name) AS service, pt.name AS patient
         FROM patient_payments p JOIN clinics c ON c.id = p.clinic_id LEFT JOIN appointments a ON a.id = p.appointment_id
         LEFT JOIN clinic_services s ON s.id = a.service_id LEFT JOIN patients pt ON pt.id = a.patient_id WHERE p.id = $1`,
      [p.id],
    )
  ).rows[0];
  const money = `${p.currency} ${Number(p.amount).toFixed(2)}`;
  return [
    `Receipt ${p.receipt_no}`,
    r.display_name,
    [r.address_line, r.city].filter(Boolean).join(', '),
    r.tax_id ? `Tax ID ${r.tax_id}` : null,
    '',
    `Paid: ${new Date(p.paid_at).toLocaleString('en-GB', { timeZone: r.timezone || 'UTC' })}`,
    `Amount: ${money} (deposit)`,
    r.ref ? `Booking: ${r.ref} · ${r.service} · ${fmtWhen({ timezone: r.timezone }, r.starts_at)}` : null,
    r.patient ? `Patient: ${r.patient}` : null,
    p.status === 'refunded' ? `Refunded: ${new Date(p.refunded_at).toLocaleString('en-GB', { timeZone: r.timezone || 'UTC' })} · ${p.refund_reason}` : null,
    invoicingOf(r).footer ? `\n${invoicingOf(r).footer}` : null,
  ].filter((x) => x !== null).join('\n');
}

// ---------------------------------------------------------------- P08 my bookings
const cutoffOf = (clinic, a) => new Date(new Date(a.starts_at).getTime() - termsOf(clinic, a).freeCancellationHours * 3_600_000);

/** Why a booking can't be moved online (A02.6: before the cutoff, up to the reschedule limit), or null. */
function rescheduleBlock(clinic, a) {
  const rules = termsOf(clinic, a);
  if (a.status !== 'confirmed' || new Date(a.starts_at) <= new Date()) return ['NOT_MOVABLE', 'Only upcoming bookings can be rescheduled.'];
  if (!rules.rescheduleLimit) return ['NO_MOVES', `${clinic.display_name ?? 'The clinic'} doesn’t take reschedules online. Call the clinic to change it.`];
  if (new Date() > cutoffOf(clinic, a)) return ['CALL_CLINIC', `It’s less than ${rules.freeCancellationHours} hours to go. Call the clinic to change it.`];
  if (a.reschedules >= rules.rescheduleLimit) {
    return ['NO_MORE_MOVES', `This booking was already moved ${a.reschedules === 1 ? 'once' : `${a.reschedules} times`}. Call the clinic to change it.`];
  }
  return null;
}

function checkReschedule(clinic, a) {
  const block = rescheduleBlock(clinic, a);
  if (block) throw new HttpError(409, block[0], block[1]);
}

export async function myBookings(account) {
  const { rows } = await query(
    `SELECT a.*, coalesce(a.service_label, s.name) AS service, s.duration_min, u.display_name, u.name AS practitioner_name, p.name AS patient, p.relation, vf.rating,
            (u.status = 'active' AND u.show_online AND (SELECT bool_and(x.is_active AND x.online_booking AND x.kind = 'regular') FROM clinic_services x WHERE x.id = a.service_id OR x.id = ANY(a.extra_service_ids))) AS same_again,
            c.display_name AS clinic_name, c.slug, c.timezone, c.currency, c.settings, c.phone AS clinic_phone, c.address_line, c.address_line2, c.city,
            (SELECT json_build_object('id', pp.id, 'amount', pp.amount, 'status', pp.status, 'receiptNo', pp.receipt_no) FROM patient_payments pp
              WHERE pp.appointment_id = a.id AND pp.status IN ('paid', 'refunded') ORDER BY pp.created_at DESC LIMIT 1) AS payment
       FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinic_users u ON u.id = a.practitioner_id
       JOIN clinics c ON c.id = a.clinic_id LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN visit_feedback vf ON vf.appointment_id = a.id
      WHERE a.account_id = $1 AND a.status IN ('confirmed', 'arrived', 'in_treatment', 'cancelled', 'completed', 'no_show') AND NOT (a.status = 'cancelled' AND a.cancel_reason = 'Rescheduled')
      ORDER BY a.starts_at`,
    [account.id],
  );
  const now = new Date();
  const bookings = rows.map((r) => {
    const clinic = { timezone: r.timezone, settings: r.settings };
    const local = localParts(r.starts_at, r.timezone || 'UTC');
    const ahead = r.status === 'confirmed' && new Date(r.starts_at) > now;
    // Today's visit stays under Upcoming until it is over, also once its time has come or the patient is checked in.
    const today = local.date === localParts(now, r.timezone || 'UTC').date;
    const upcoming = ahead || (today && ['confirmed', 'arrived', 'in_treatment'].includes(r.status));
    const cutoff = cutoffOf(clinic, r);
    return {
      id: r.id,
      ref: r.ref,
      status: r.status,
      upcoming,
      isToday: today,
      canCancel: ahead,
      sameAgain: !!r.same_again,
      // On the day: tell the desk "I'm here" or "running late"; once checked in, the queue number.
      canSayArrival: today && r.status === 'confirmed',
      arrival: today && r.status === 'confirmed' && r.arrival_said ? { status: r.arrival_said, minutes: r.arrival_late_min } : null,
      token: today && ['arrived', 'in_treatment'].includes(r.status) ? r.token_no : null,
      rating: r.rating ?? null,
      canRate: r.rating == null && mayRate(r),
      serviceId: r.service_id,
      serviceIds: [r.service_id, ...(r.extra_service_ids ?? [])].join(','),
      price: r.price == null ? null : Number(r.price),
      practitionerId: r.practitioner_id,
      date: local.date,
      time: local.time,
      when: fmtWhen(clinic, r.starts_at),
      endTime: localParts(r.ends_at, r.timezone || 'UTC').time,
      service: r.service,
      practitioner: r.display_name || r.practitioner_name,
      patient: r.patient,
      forSelf: r.relation === 'self',
      clinic: { name: r.clinic_name, slug: r.slug, currency: r.currency, phone: r.clinic_phone, address: [r.address_line, r.address_line2, r.city].filter(Boolean).join(', ') },
      deposit: r.payment ? { amount: Number(r.payment.amount), status: r.payment.status, paymentId: r.payment.id, receiptNo: r.payment.receiptNo } : null,
      freeUntil: cutoff,
      freeCancellationHours: termsOf(clinic, r).freeCancellationHours,
      insideCutoff: now > cutoff,
      canReschedule: ahead && !rescheduleBlock({ ...clinic, display_name: r.clinic_name }, r),
      rescheduleNote: ahead ? rescheduleBlock({ ...clinic, display_name: r.clinic_name }, r)?.[1] ?? null : null,
      lateCancel: termsOf(clinic, r).lateCancel,
      policy: policyText(termsOf(clinic, r)),
      cancelledBy: r.cancelled_by,
      depositOutcome: r.deposit_outcome,
    };
  });
  const waiting = (
    await query(
      `SELECT w.id, w.created_at, w.service_id, w.offer_at, w.offer_expires_at, w.offer_practitioner_id, c.timezone, s.name AS service, c.display_name AS clinic, c.slug,
              coalesce(u.display_name, u.name) AS practitioner, p.name AS patient, coalesce(o.display_name, o.name) AS offer_practitioner
         FROM waitlist_entries w JOIN clinic_services s ON s.id = w.service_id JOIN clinics c ON c.id = w.clinic_id
         LEFT JOIN clinic_users u ON u.id = w.practitioner_id LEFT JOIN patients p ON p.id = w.patient_id LEFT JOIN clinic_users o ON o.id = w.offer_practitioner_id
        WHERE w.account_id = $1 AND w.status = 'waiting' ORDER BY w.created_at`,
      [account.id],
    )
  ).rows;
  const due = await formsDueFor(bookings.filter((b) => b.upcoming).map((b) => b.id));
  for (const b of bookings) b.forms = due.get(b.id) ?? [];
  const here = bookings.filter((b) => b.isToday && b.status === 'arrived').map((b) => b.id);
  const [before, screens] = await Promise.all([aheadOf(here), queuePathsOf(here)]);
  for (const b of bookings) Object.assign(b, { ahead: before.get(b.id) ?? null, queue: screens.get(b.id) ?? null });
  return {
    followUps: await followUpsOf(account),
    upcoming: bookings.filter((b) => b.upcoming),
    past: bookings.filter((b) => !b.upcoming).reverse(),
    waiting: waiting.map((w) => ({
      id: w.id, service: w.service, serviceId: w.service_id, clinic: w.clinic, slug: w.slug, practitioner: w.practitioner, patient: w.patient, since: w.created_at,
      offer: offerOf(w, { timezone: w.timezone }),
    })),
  };
}

export const CANCEL_REASONS = ['Can’t make the time', 'Feeling better', 'Booked somewhere else', 'Booked by mistake', 'Other'];

/** Cancels an upcoming booking: deposit refunded before the cutoff, kept inside it. */
export async function cancelBooking(id, account, body) {
  const reason = CANCEL_REASONS.includes(body?.reason) ? body.reason : null;
  if (!reason) throw validationError({ reason: 'Choose a reason' });
  const out = await tx(async (t) => {
    const a = (await t.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!a || a.account_id !== account.id) throw new HttpError(404, 'NOT_FOUND', 'That booking isn’t on your account.');
    if (a.status !== 'confirmed' || new Date(a.starts_at) <= new Date()) throw new HttpError(409, 'NOT_CANCELLABLE', 'Only upcoming bookings can be cancelled.');
    const clinic = (await t.query('SELECT * FROM clinics WHERE id = $1', [a.clinic_id])).rows[0];
    const inside = new Date() > cutoffOf(clinic, a);
    const paid = (await t.query(`SELECT * FROM patient_payments WHERE appointment_id = $1 AND status = 'paid'`, [a.id])).rows[0];
    let depositOutcome = null;
    if (paid) {
      depositOutcome = inside && termsOf(clinic, a).lateCancel !== 'refund' ? 'kept' : 'refunded';
      // Due back: through the gateway at once, or to the clinic's refund queue (B03), by the clinic's rule.
      if (depositOutcome === 'refunded') {
        depositOutcome = await refundDeposit(t, clinic, { appointment: a, payment: paid, why: inside ? 'Cancelled late (the clinic refunds late cancellations)' : 'Cancelled in time' });
      }
    }
    await t.query(
      `UPDATE appointments SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'patient', cancel_reason = $2, deposit_outcome = $3, updated_at = now() WHERE id = $1`,
      [a.id, reason, depositOutcome],
    );
    // The "charge" rule: a late cancel is billed at the full price (the deposit counts towards it).
    const charged = inside && termsOf(clinic, a).lateCancel === 'charge' ? await chargeMissed(t, clinic, a, { why: 'cancelled late' }) : null;
    await audit({
      actorType: 'patient', actorId: account.id, action: 'appointment.cancel', clinicId: clinic.id, targetType: 'appointment', targetId: a.id,
      meta: { from: 'confirmed', to: 'cancelled', reason: inside ? `${reason} (late)` : reason, ...(depositOutcome ? { deposit: depositOutcome } : {}) },
    }, t);
    await queueMessage(t, clinic.id, 'booking_cancelled', { appointmentId: a.id });
    await bookedOnline(t, a.id, 'cancelled');
    return { depositOutcome, amount: paid ? Number(paid.amount) : 0, ...(charged ? { charged } : {}), clinic, appt: a };
  });
  const { clinic, appt, ...result } = out;
  await sendForAppointment(clinic, 'booking_cancelled', id);
  await offerFreedTime(clinic.id, appt);
  return result;
}

// ---------------------------------------------------------------- waiting list
const waitContact = z.object({
  name: z.string({ error: 'Enter your name' }).trim().min(2, 'Enter your name').max(80, 'Use at most 80 characters'),
  mobile: z.string({ error: 'Enter your mobile number' }).trim().min(4, 'Enter your mobile number').max(30),
  email: z.union([z.literal(''), z.string().trim().toLowerCase().email('Enter a valid email address').max(254)]).default(''),
});

/** Signed in: for the account holder or a family member (patientId). Without an account: a name and a mobile. */
export async function joinWaitlist(slug, account, body) {
  const clinic = await clinicBySlug(slug);
  if (!rulesOf(clinic).waitlist) throw new HttpError(409, 'NO_WAITLIST', `${clinic.display_name} doesn’t keep a waiting list. Call the clinic.`);
  const service = await serviceFor(clinic, body?.serviceId);
  if (service.ids || service.kind !== 'regular') throw new HttpError(409, 'NO_WAITLIST', 'The waiting list is for one service at a time. Call the clinic.');
  const today = clinicNow(clinic).date;
  const data = await loadBookingData(clinic, today, addDays(today, 1));
  const p = practitionerFor(data, service, body?.practitionerId);
  if (!account) return joinAsGuest(clinic, service, p, body);
  const people = (await query('SELECT id, name, relation FROM patients WHERE account_id = $1 AND removed_at IS NULL', [account.id])).rows;
  const who = body?.patientId ? people.find((x) => x.id === body.patientId) : people.find((x) => x.relation === 'self');
  if (body?.patientId && !who) throw validationError({ patientId: 'Choose who it’s for' });
  const existing = (
    await query(
      `SELECT id FROM waitlist_entries WHERE account_id = $1 AND service_id = $2 AND practitioner_id IS NOT DISTINCT FROM $3 AND patient_id IS NOT DISTINCT FROM $4 AND status = 'waiting'`,
      [account.id, service.id, p?.id ?? null, who?.id ?? null],
    )
  ).rows[0];
  if (existing) return { id: existing.id, already: true };
  const row = (
    await query(
      `INSERT INTO waitlist_entries (clinic_id, account_id, patient_id, service_id, practitioner_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [clinic.id, account.id, who?.id ?? null, service.id, p?.id ?? null],
    )
  ).rows[0];
  await waitlistJoined(null, clinic.id, { name: who?.name, service: service.name });
  return { id: row.id, already: false };
}

async function joinAsGuest(clinic, service, p, body) {
  const r = waitContact.safeParse(body ?? {});
  if (!r.success) throw validationError(Object.fromEntries(r.error.issues.map((i) => [i.path[0], i.message]).reverse()));
  const v = r.data;
  const dial = WORLD_COUNTRY_BY_CODE[clinic.address_country ?? clinic.country]?.dialCode ?? '+91';
  const checked = checkPhone(v.mobile.startsWith('+') ? v.mobile : `${dial} ${v.mobile.replace(/^0+/, '')}`, { mobile: true });
  if (checked.error) throw validationError({ mobile: checked.error });
  const same = (await query(
    `SELECT id FROM waitlist_entries WHERE clinic_id = $1 AND service_id = $2 AND practitioner_id IS NOT DISTINCT FROM $3 AND contact_mobile = $4 AND status = 'waiting'`,
    [clinic.id, service.id, p?.id ?? null, checked.phone],
  )).rows[0];
  // The answer is the same either way: it doesn't say whose number is already waiting.
  if (!same) {
    await query(
      'INSERT INTO waitlist_entries (clinic_id, service_id, practitioner_id, contact_name, contact_mobile, contact_email) VALUES ($1, $2, $3, $4, $5, $6)',
      [clinic.id, service.id, p?.id ?? null, v.name, checked.phone, v.email || null],
    );
    await waitlistJoined(null, clinic.id, { name: v.name, service: service.name });
  }
  return { already: false };
}

export async function leaveWaitlist(id, account) {
  const r = await query(`UPDATE waitlist_entries SET status = 'left', updated_at = now() WHERE id = $1 AND account_id = $2 AND status = 'waiting'`, [id, account.id]);
  if (!r.rowCount) throw new HttpError(404, 'NOT_FOUND', 'You’re not on that waiting list.');
}

/** A booking's calendar file (P07 "Add to calendar"). */
export async function calendarFile(id, account) {
  const r = (
    await query(
      `SELECT a.*, coalesce(a.service_label, s.name) AS service, c.display_name AS clinic, c.address_line, c.address_line2, c.city FROM appointments a
         JOIN clinic_services s ON s.id = a.service_id JOIN clinics c ON c.id = a.clinic_id WHERE a.id = $1 AND a.account_id = $2 AND a.status = 'confirmed'`,
      [id, account.id],
    )
  ).rows[0];
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'That booking isn’t on your account.');
  const stamp = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s) => String(s).replace(/[\\,;]/g, (m) => `\\${m}`).replace(/\n/g, '\\n');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CareDayDesk//Booking//EN', 'BEGIN:VEVENT',
    `UID:${r.ref}@caredaydesk`, `DTSTAMP:${stamp(new Date())}`, `DTSTART:${stamp(r.starts_at)}`, `DTEND:${stamp(r.ends_at)}`,
    `SUMMARY:${esc(`${r.service} at ${r.clinic}`)}`, `LOCATION:${esc([r.address_line, r.address_line2, r.city].filter(Boolean).join(', '))}`,
    `DESCRIPTION:${esc(`Booking ref ${r.ref}`)}`, 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

export { whenLabel };
