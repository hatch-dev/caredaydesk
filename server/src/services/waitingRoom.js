// The waiting room's numbers: 1, 2, 3... in the order patients arrive, starting again each day.
import { addDays, zonedInstant } from '../lib/zonedTime.js';
import { clinicNow } from './availability.js';

/** Gives an arrived appointment today's next number (once), inside the transaction that checks it in. */
export async function giveToken(t, clinic, appointmentId) {
  const tz = clinic.timezone || 'UTC';
  const day = clinicNow(clinic).date;
  // One at a time per clinic, so two people checked in together don't get the same number.
  await t.query(`SELECT pg_advisory_xact_lock(hashtext('token:' || $1))`, [clinic.id]);
  return (await t.query(
    `UPDATE appointments SET token = coalesce(token, (SELECT coalesce(max(b.token), 0) + 1 FROM appointments b WHERE b.clinic_id = $2 AND b.arrived_at >= $3 AND b.arrived_at < $4))
      WHERE id = $1 RETURNING token`,
    [appointmentId, clinic.id, zonedInstant(day, '00:00', tz), zonedInstant(addDays(day, 1), '00:00', tz)],
  )).rows[0]?.token ?? null;
}
