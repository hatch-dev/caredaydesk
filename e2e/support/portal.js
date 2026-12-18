// Patient portal helpers: a test clinic opened for online booking, patients signed in with their code, and the
// first free time for a service.
import { q } from './db.js';

export const P = (path) => `/api/portal${path}`;
const ALL_WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ from: '09:00', to: '18:00' }]]));

/**
 * Makes clinic `c` (from clinicWithOwner) bookable: open every day 09:00–18:00, the owner (a dentist) works those
 * hours and offers every service online at ₹500, one service ("Root canal", if there) with a ₹300 deposit, and the
 * test payment gateway is connected so deposits are taken online.
 * Publishing the page itself is left to the caller.
 */
export async function makeBookable(c, { deposit = 300 } = {}) {
  await q('UPDATE clinics SET opening_hours = $2 WHERE id = $1', [c.clinicId, JSON.stringify(ALL_WEEK)]);
  await q(
    `UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{payments}', '{"online": {"provider": "test", "status": "connected"}}') WHERE id = $1`,
    [c.clinicId],
  );
  await q('UPDATE clinic_services SET online_booking = true, price = 500, deposit = NULL, resource_ids = $2 WHERE clinic_id = $1', [c.clinicId, []]);
  const services = await q('SELECT id, name, duration_min FROM clinic_services WHERE clinic_id = $1 AND is_active ORDER BY name', [c.clinicId]);
  const withDeposit = services.find((s) => /root canal/i.test(s.name)) ?? services.at(-1);
  await q('UPDATE clinic_services SET deposit = $2, price = 4500 WHERE id = $1', [withDeposit.id, deposit]);
  await q(
    `UPDATE clinic_users SET is_practitioner = true, show_online = true, weekly_schedule = $2, service_ids = $3, display_name = 'Dr. QA Owner' WHERE id = $1`,
    [c.ownerId, JSON.stringify(ALL_WEEK), services.map((s) => s.id)],
  );
  const plain = services.find((s) => /check-?up/i.test(s.name)) ?? services.find((s) => s.id !== withDeposit.id);
  return { services, plain, withDeposit };
}

export const publish = (c, on = true) =>
  q(`UPDATE clinics SET onboarding = onboarding || jsonb_build_object('booking_published', $2::boolean) WHERE id = $1`, [c.clinicId, on]);

/** Removes the test patients (by mobile, "+91 98450 1xxxx") and their codes. */
export async function removePatients(mobiles) {
  await q('DELETE FROM patient_otps WHERE destination = ANY($1)', [mobiles]);
  await q('DELETE FROM patient_accounts WHERE mobile = ANY($1)', [mobiles]);
}

/** Signs `client` in as the patient with this mobile (typed without the country code) through the code flow. */
export async function signInPatient(client, mobile) {
  const sent = await client.post(P('/auth/code'), { mobile });
  if (sent.status !== 200) throw new Error(`code: ${sent.status} ${JSON.stringify(sent.json)}`);
  const ok = await client.post(P('/auth/verify'), { mobile, code: sent.json.devCode });
  if (ok.status !== 200) throw new Error(`verify: ${ok.status} ${JSON.stringify(ok.json)}`);
  return sent.json.destination;
}

/**
 * The `n`th free { date, time } for a service, from the day after tomorrow on: today's times depend on the clock, and
 * tomorrow's are inside the 24-hour free-cancellation window.
 */
export async function freeTime(client, slug, serviceId, { practitioner = 'any', n = 0, extra = '' } = {}) {
  const days = await client.get(P(`/c/${slug}/services/${serviceId}/days?practitioner=${practitioner}${extra}`));
  const found = [];
  for (const d of days.json.days.slice(2).filter((x) => x.status === 'open')) {
    const times = await client.get(P(`/c/${slug}/services/${serviceId}/times?practitioner=${practitioner}&date=${d.date}${extra}`));
    for (const t of times.json.times.filter((x) => x.free)) {
      found.push({ date: d.date, time: t.time });
      if (found.length > n) return found[n];
    }
  }
  throw new Error('No free time found');
}

/** Holds a time; returns { hold, token, headers } where headers carry the hold token. */
export async function hold(client, slug, body) {
  const res = await client.post(P(`/c/${slug}/holds`), body);
  if (res.status !== 201) throw new Error(`hold: ${res.status} ${JSON.stringify(res.json)}`);
  return { hold: res.json.hold, token: res.json.holdToken, headers: { 'X-Hold-Token': res.json.holdToken } };
}
