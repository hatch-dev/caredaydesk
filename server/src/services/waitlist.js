// Waiting-list offers (P04, P08, R01): when a booking is cancelled or moved, its time is offered to the people waiting
// for that service (and that practitioner, or anyone). Each gets a message with a link; the offer shows in their My
// bookings for the clinic's offer time (30 minutes unless changed), and the first to book it gets it (booking it places a normal hold, so it can't be taken
// twice). The desk can also offer the next free time by hand (desk.js offerWaitlist).
import { config } from '../config.js';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { localParts } from '../lib/zonedTime.js';
import { loadBookingData, rulesOf, timesOn } from './availability.js';
import { quietUntil, sendAuto } from './messages.js';
import { tellPatientOffer } from './notifyEvents.js';

const MAX_OFFERS = 5;
const dayLabel = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/**
 * Offers one free time to waiting entries (each entry once at a time): sets the offer for the clinic's offer time and messages the
 * patient. Returns how many were offered. `entries`: waitlist rows; `p`: the practitioner; `at`: the start instant.
 */
export async function offerTime(clinic, service, entries, { practitionerId, at, by = null, ip = null }) {
  const { date, time } = localParts(new Date(at).getTime(), clinic.timezone || 'UTC');
  const minutes = rulesOf(clinic).waitlistOfferMinutes;
  // In quiet hours the message goes out when they end, and the offer's time counts from then.
  const from = quietUntil(clinic, 'waitlist_offer') ?? new Date();
  let offered = 0;
  let later = null;
  const sent = [];
  for (const w of entries) {
    const r = await query(
      `UPDATE waitlist_entries SET offer_at = $2, offer_practitioner_id = $3, offer_expires_at = $5::timestamptz + make_interval(mins => $4), offered_at = now(), updated_at = now()
        WHERE id = $1 AND status = 'waiting' RETURNING id`,
      [w.id, at, practitionerId, minutes, from],
    );
    if (!r.rowCount) continue;
    offered++;
    if (w.patient_id) await tellPatientOffer(null, clinic, w.patient_id, { service: service.name, when: `${dayLabel(date)}, ${time}`, minutes });
    const vars = { service: service.name, date: dayLabel(date), time, offer_minutes: `${minutes} minutes` };
    // With an account the offer is in My bookings; without one the link opens the booking page.
    if (!w.account_id && clinic.onboarding?.booking_published && service.online_booking) vars.manage_link = `${config.clinicAppUrl}/book/${clinic.slug}/${service.id}/time?with=${practitionerId}`;
    if (!w.patient_id) vars._to = { name: w.contact_name, mobile: w.contact_mobile, email: w.contact_email };
    const res = w.patient_id || w.contact_name ? await sendAuto(clinic, 'waitlist_offer', { patientId: w.patient_id, vars }) : { sent: [] };
    sent.push(...res.sent);
    later ??= res.later ?? null;
    await audit({
      actorType: by ? 'clinic_user' : 'system', actorId: by, action: 'waitlist.offered', clinicId: clinic.id, targetType: 'patient', targetId: w.patient_id, ip,
      meta: { service: service.name, when: `${dayLabel(date)}, ${time}`, ...(by ? {} : { auto: 'freed by a cancellation' }) },
    });
  }
  return { offered, sent, later, when: `${dayLabel(date)}, ${time}` };
}

/**
 * A booking was cancelled or moved: if its time is still free online (outside the minimum notice), offer it to up to
 * five people waiting for that service who have no live offer already.
 */
export async function offerFreedTime(clinicId, appt) {
  try {
    const clinic = (await query('SELECT * FROM clinics WHERE id = $1', [clinicId])).rows[0];
    if (!clinic || clinic.status !== 'active' || !clinic.onboarding?.booking_published) return { offered: 0 };
    const rules = rulesOf(clinic);
    const start = new Date(appt.starts_at).getTime();
    const tell = (quietUntil(clinic, 'waitlist_offer') ?? new Date()).getTime();
    if (!rules.waitlist || start < tell + rules.minNoticeHours * 3_600_000) return { offered: 0 };
    const service = (await query('SELECT * FROM clinic_services WHERE id = $1 AND is_active AND online_booking', [appt.service_id])).rows[0];
    if (!service) return { offered: 0 };
    const { date, time } = localParts(start, clinic.timezone || 'UTC');
    const data = await loadBookingData(clinic, date, date);
    const free = timesOn(data, service, date, { practitionerId: appt.practitioner_id }).times.find((t) => t.time === time && t.free);
    if (!free) return { offered: 0 };
    const { rows } = await query(
      `SELECT * FROM waitlist_entries
        WHERE clinic_id = $1 AND service_id = $2 AND status = 'waiting'
          AND (practitioner_id IS NULL OR practitioner_id = $3) AND (offer_expires_at IS NULL OR offer_expires_at <= now())
        ORDER BY created_at LIMIT $4`,
      [clinic.id, service.id, appt.practitioner_id, MAX_OFFERS],
    );
    if (!rows.length) return { offered: 0 };
    return await offerTime(clinic, service, rows, { practitionerId: appt.practitioner_id, at: appt.starts_at });
  } catch (err) {
    // An offer that fails must never undo the cancellation that freed the time.
    console.error('waiting-list offer failed', err);
    return { offered: 0 };
  }
}

/** A booking for the service was confirmed: the patient's entry is done, and offers of that same time end. */
export async function settleWaitlist(t, a) {
  await t.query(
    `UPDATE waitlist_entries SET status = 'booked', updated_at = now()
      WHERE clinic_id = $1 AND service_id = $2 AND status = 'waiting'
        AND (patient_id = $4 OR (patient_id IS NULL AND account_id = $3)
             OR (patient_id IS NULL AND account_id IS NULL AND EXISTS (
                  SELECT 1 FROM patients p LEFT JOIN patient_accounts acc ON acc.id = p.account_id
                   WHERE p.id = $4 AND (regexp_replace(contact_mobile, '\\D', '', 'g') = regexp_replace(coalesce(p.mobile, acc.mobile), '\\D', '', 'g')
                                     OR lower(contact_email) = lower(coalesce(p.email, acc.email))))))`,
    [a.clinic_id, a.service_id, a.account_id, a.patient_id],
  );
  await t.query(
    `UPDATE waitlist_entries SET offer_expires_at = now(), updated_at = now()
      WHERE clinic_id = $1 AND status = 'waiting' AND offer_at = $2 AND offer_practitioner_id = $3 AND offer_expires_at > now()`,
    [a.clinic_id, a.starts_at, a.practitioner_id],
  );
}

/** The live offer on a waiting entry, for My bookings: { date, time, when, practitionerId, minutesLeft } or null. */
export function offerOf(w, clinic) {
  if (!w.offer_expires_at || new Date(w.offer_expires_at) <= new Date() || !w.offer_at) return null;
  const { date, time } = localParts(new Date(w.offer_at).getTime(), clinic.timezone || 'UTC');
  return {
    date, time, when: `${dayLabel(date)}, ${time}`, practitionerId: w.offer_practitioner_id, practitioner: w.offer_practitioner ?? null,
    expiresAt: w.offer_expires_at, minutesLeft: Math.max(1, Math.ceil((new Date(w.offer_expires_at) - Date.now()) / 60_000)),
  };
}


/**
 * The patient turns down the time offered (P08): the offer ends, they stay on the waiting list for the next one.
 * Returns nothing; 404 when the entry isn't theirs or has no live offer.
 */
export async function declineOffer(id, account, ip = null) {
  const w = (
    await query(
      `UPDATE waitlist_entries SET offer_expires_at = now(), updated_at = now()
        WHERE id = $1 AND account_id = $2 AND status = 'waiting' AND offer_expires_at > now()
        RETURNING clinic_id, patient_id, offer_at, (SELECT name FROM clinic_services WHERE id = service_id) AS service`,
      [id, account.id]
    )
  ).rows[0];
  if (!w) throw new HttpError(404, 'NOT_FOUND', 'That offer has ended.');
  const clinic = (await query('SELECT timezone FROM clinics WHERE id = $1', [w.clinic_id])).rows[0];
  const { date, time } = localParts(new Date(w.offer_at).getTime(), clinic?.timezone || 'UTC');
  await audit({
    actorType: 'patient', actorId: account.id, action: 'waitlist.offer_declined', clinicId: w.clinic_id, targetType: 'patient', targetId: w.patient_id, ip,
    meta: { service: w.service, when: `${dayLabel(date)}, ${time}` },
  }).catch(() => {});
}
