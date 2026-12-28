// Earlier days whose desk payments were never closed off (B04), for the notice on Collections.
import { query } from '../db.js';
import { addDays, zonedInstant } from '../lib/zonedTime.js';

/** How far back the notice looks: older days are history, not something to finish. */
const DAYS_BACK = 31;

/** Oldest first: [{ date, payments }]. */
export async function unclosedDays(clinic, today) {
  const tz = clinic.timezone || 'UTC';
  const { rows } = await query(
    `SELECT d.day AS date, d.payments FROM (
       SELECT to_char(ip.collected_at AT TIME ZONE $4, 'YYYY-MM-DD') AS day, count(*)::int AS payments FROM invoice_payments ip
        WHERE ip.clinic_id = $1 AND ip.method IN ('cash', 'card', 'upi', 'bank') AND ip.collected_at >= $2 AND ip.collected_at < $3 GROUP BY 1
     ) d WHERE NOT EXISTS (SELECT 1 FROM clinic_day_closes c WHERE c.clinic_id = $1 AND c.day = d.day::date) ORDER BY 1`,
    [clinic.id, zonedInstant(addDays(today, -DAYS_BACK), '00:00', tz), zonedInstant(today, '00:00', tz), tz],
  );
  return rows;
}
