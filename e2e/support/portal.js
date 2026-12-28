// Patient portal helpers: a test clinic opened for online booking, patients signed in with email and password, and the
// first free time for a service.
import { checkPhone } from '../../server/src/lib/phone.js';
import { hashPassword, q } from './db.js';
import { watchOutbox } from './flows.js';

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

/** Removes the test patients (by mobile, "+91 98450 1xxxx"), and the accounts made for them by email. */
export async function removePatients(mobiles) {
  await q('DELETE FROM patient_accounts WHERE mobile = ANY($1) OR email = ANY($2)', [mobiles, mobiles.map(testEmailOf)]);
  // Codes sent in an earlier run count towards the hourly limit.
  await q('DELETE FROM patient_otps WHERE proof_hash IS NOT NULL');
}

/** The last booking code emailed to this address since `outbox` (watchOutbox()) was made. */
export const bookingCodeIn = (outbox, email) => outbox.to(email).map((m) => m.match(/Your code: (\d{6})/)?.[1]).filter(Boolean).at(-1) ?? null;

/** Through the API: a first booking confirms its email with the code sent to it. `h` is from hold(). */
export async function verifyEmail(client, h, email) {
  const outbox = watchOutbox();
  const sent = await client.post(P(`/holds/${h.hold.id}/email-code`), { email }, { headers: h.headers });
  if (sent.status !== 200) throw new Error(`email code: ${sent.status} ${JSON.stringify(sent.json)}`);
  const ok = await client.post(P(`/holds/${h.hold.id}/email-verify`), { email, code: bookingCodeIn(outbox, email) }, { headers: h.headers });
  if (ok.status !== 200) throw new Error(`email verify: ${ok.status} ${JSON.stringify(ok.json)}`);
}

/** On the details step: types the email, presses Verify and types the code from the email. */
export async function verifyEmailOnPage(page, email) {
  const outbox = watchOutbox();
  await page.getByLabel(/^Email \*?/).fill(email);
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await page.getByRole('group', { name: 'Email code' }).waitFor();
  await page.getByLabel('Digit 1').fill(bookingCodeIn(outbox, email));
  await page.locator('.pt-verified').waitFor();
}

export const PATIENT_PASSWORD = 'Patient#Test1';
/** The email a test patient signs in with: made from their mobile. */
export const testEmailOf = (mobile) => `p${String(mobile).replace(/\D/g, '').slice(-10)}@patients.test`;

/**
 * Signs `client` in as the patient with this mobile (typed without the country code): their account is made (or given
 * the test password) first, as a first booking would, then they sign in with email and password. Returns the email.
 */
export async function signInPatient(client, mobile) {
  const email = await patientLogin(mobile);
  const ok = await client.post(P('/auth/login'), { email, password: PATIENT_PASSWORD });
  if (ok.status !== 200) throw new Error(`login: ${ok.status} ${JSON.stringify(ok.json)}`);
  return email;
}

/** Makes sure the patient with this mobile has an account that signs in with PATIENT_PASSWORD; returns its email. */
export async function patientLogin(mobile) {
  const phone = checkPhone(mobile.startsWith('+') ? mobile : `+91 ${mobile}`, { mobile: true }).phone;
  const hash = await hashPassword(PATIENT_PASSWORD);
  let account = (await q('SELECT id FROM patient_accounts WHERE mobile = $1', [phone]))[0];
  account = account
    ? (await q(
        `UPDATE patient_accounts SET email = coalesce(email, $2), password_hash = $3, must_change_password = false, failed_logins = 0, locked_until = NULL
          WHERE id = $1 RETURNING id, email`,
        [account.id, testEmailOf(phone), hash],
      ))[0]
    : (await q(
        'INSERT INTO patient_accounts (mobile, email, password_hash, password_set_at) VALUES ($1, $2, $3, now()) RETURNING id, email',
        [phone, testEmailOf(phone), hash],
      ))[0];
  return account.email;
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
