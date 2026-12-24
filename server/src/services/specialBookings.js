// Emergency booking and "Others", set up next to the booking rules. Each is one service of its own kind
// (clinic_services.kind) that patients see apart from the clinic's list:
// - Emergency: booked only in the clinic's weekly emergency times (clinics.settings.emergency), which regular
//   bookings never use, with no minimum notice, by the practitioners the owner chose (practitionerIds; none: anyone,
//   so new practitioners join in). The patient says what the problem is.
// - Others: last in the list, for a patient who doesn't see their service; they write the one they want.
// Others is seen by any practitioner. Both take no deposit, and can't be booked together with other services.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { validationError } from '../lib/http.js';
import { DAY_KEYS, mins } from '../lib/zonedTime.js';
import { ensureTaxRates } from './taxInvoices.js';

export const SPECIAL = {
  emergency: { name: 'Emergency visit', durationMin: 30 },
  other: { name: 'Others', durationMin: 20 },
};
// How soon the clinic calls back an urgent request, and when unused emergency times open to normal booking (0: never).
export const CALLBACK_MINUTES = [15, 30, 60, 120];
export const RELEASE_MINUTES = [0, 30, 60, 120, 240];
export const SPECIAL_DURATIONS = [10, 15, 20, 30, 45, 60, 90];
const DAY_LABEL = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** "Mon–Fri", "Mon, Wed, Fri", "Every day". */
function daysText(days) {
  const idx = DAY_KEYS.map((d, i) => (days.includes(d) ? i : -1)).filter((i) => i >= 0);
  if (idx.length === 7) return 'Every day';
  const runs = [];
  for (const i of idx) {
    if (runs.length && runs.at(-1)[1] === i - 1) runs.at(-1)[1] = i;
    else runs.push([i, i]);
  }
  return runs.map(([a, b]) => (b - a >= 2 ? `${DAY_LABEL[DAY_KEYS[a]]}–${DAY_LABEL[DAY_KEYS[b]]}` : DAY_KEYS.slice(a, b + 1).map((d) => DAY_LABEL[d]).join(', '))).join(', ');
}

/** The emergency times in a line ("Mon–Sat 13:00–14:00 · Sun 10:00–11:00"), or '' when emergency booking is off. */
export function emergencyTimesText(clinic) {
  const e = clinic.settings?.emergency;
  if (!e?.enabled || !e.windows?.length) return '';
  return e.windows.map((w) => `${daysText(w.days)} ${w.from}–${w.to}`).join(' · ');
}

async function rowsOf(clinicId, db = { query }) {
  const rows = (await db.query(`SELECT * FROM clinic_services WHERE clinic_id = $1 AND kind <> 'regular'`, [clinicId])).rows;
  return Object.fromEntries(rows.map((r) => [r.kind, r]));
}

/** The clinic's practitioners, for "Who takes emergency visits". */
const practitionersOf = async (clinicId) => (await query(
  `SELECT id, coalesce(nullif(display_name, ''), name) AS name FROM clinic_users WHERE clinic_id = $1 AND is_practitioner AND status <> 'disabled' ORDER BY role = 'owner' DESC, lower(name)`,
  [clinicId],
)).rows;

const json = (clinic, rows, practitioners) => {
  const one = (kind) => ({
    enabled: !!rows[kind]?.is_active,
    durationMin: rows[kind]?.duration_min ?? SPECIAL[kind].durationMin,
    price: rows[kind]?.price == null ? null : Number(rows[kind].price),
  });
  // Who takes emergency visits: everyone when none are chosen.
  const stored = clinic.settings?.emergency?.practitionerIds ?? [];
  const chosen = practitioners.filter((p) => stored.includes(p.id)).map((p) => p.id);
  return {
    emergency: {
      ...one('emergency'), windows: clinic.settings?.emergency?.windows ?? [], times: emergencyTimesText(clinic),
      practitionerIds: chosen.length ? chosen : practitioners.map((p) => p.id),
      callbackMinutes: clinic.settings?.emergency?.callbackMinutes ?? 30, releaseMinutes: clinic.settings?.emergency?.releaseMinutes ?? 0,
    },
    callbackOptions: CALLBACK_MINUTES,
    releaseOptions: RELEASE_MINUTES,
    other: one('other'),
    durations: SPECIAL_DURATIONS,
    practitioners,
  };
};

/** GET /special-bookings */
export async function specialBookings(clinic) {
  return json(clinic, await rowsOf(clinic.id), await practitionersOf(clinic.id));
}

function checkOne(body, kind, fields) {
  const b = body?.[kind] ?? {};
  const enabled = b.enabled === true;
  const durationMin = Number(b.durationMin ?? SPECIAL[kind].durationMin);
  if (!SPECIAL_DURATIONS.includes(durationMin)) fields[`${kind}.durationMin`] = 'Choose how long the visit is';
  let price = null;
  if (b.price !== null && b.price !== undefined && b.price !== '') {
    price = Number(b.price);
    if (!(price >= 0) || price > 10_000_000) fields[`${kind}.price`] = 'Enter the fee, or leave it empty';
  }
  return { enabled, durationMin, price };
}

/** PUT /special-bookings { emergency: { enabled, durationMin, price, windows: [{ days, from, to }] }, other: { enabled, durationMin, price } } */
export async function saveSpecialBookings({ clinic, user, ip }, body) {
  const fields = {};
  const emergency = checkOne(body, 'emergency', fields);
  const other = checkOne(body, 'other', fields);
  const raw = Array.isArray(body?.emergency?.windows) ? body.emergency.windows : [];
  if (raw.length > 6) fields['emergency.windows'] = 'Use at most 6 emergency times';
  const windows = raw.slice(0, 6).map((w, i) => {
    const days = DAY_KEYS.filter((d) => Array.isArray(w?.days) && w.days.includes(d));
    const from = String(w?.from ?? '');
    const to = String(w?.to ?? '');
    if (!days.length) fields[`emergency.windows.${i}`] = 'Choose the days';
    else if (!HHMM.test(from) || !HHMM.test(to) || mins(from) >= mins(to)) fields[`emergency.windows.${i}`] = 'The end must be after the start';
    else if (mins(to) - mins(from) < emergency.durationMin) fields[`emergency.windows.${i}`] = `Make it at least ${emergency.durationMin} minutes, the length of an emergency visit`;
    return { days, from, to };
  });
  if (emergency.enabled && !windows.length) fields['emergency.windows'] = 'Add the times kept for emergencies';
  const practitioners = await practitionersOf(clinic.id);
  const asked = Array.isArray(body?.emergency?.practitionerIds) ? body.emergency.practitionerIds : practitioners.map((p) => p.id);
  const picked = practitioners.filter((p) => asked.includes(p.id)).map((p) => p.id);
  if (emergency.enabled && !picked.length) fields['emergency.practitionerIds'] = 'Choose who takes emergency visits';
  const callbackMinutes = Number(body?.emergency?.callbackMinutes ?? clinic.settings?.emergency?.callbackMinutes ?? 30);
  const releaseMinutes = Number(body?.emergency?.releaseMinutes ?? clinic.settings?.emergency?.releaseMinutes ?? 0);
  if (!CALLBACK_MINUTES.includes(callbackMinutes)) fields['emergency.callbackMinutes'] = 'Choose how soon you call back';
  if (!RELEASE_MINUTES.includes(releaseMinutes)) fields['emergency.releaseMinutes'] = 'Choose when unused times open';
  if (Object.keys(fields).length) throw validationError(fields);
  // Everyone chosen is stored as none, so practitioners who join later take emergencies too.
  const practitionerIds = picked.length === practitioners.length ? [] : picked;

  const before = await rowsOf(clinic.id);
  const was = json(clinic, before, practitioners);
  const changed = [];
  const now = { ...emergency, windows, callbackMinutes, releaseMinutes, practitionerIds: picked.length === practitioners.length ? practitioners.map((p) => p.id) : picked };
  // Field by field: the stored times come back from jsonb with their keys in another order.
  const same = (e) => JSON.stringify([e.enabled, e.durationMin, e.price, e.windows.map((w) => [w.days, w.from, w.to]), e.practitionerIds, e.callbackMinutes, e.releaseMinutes]);
  if (same(was.emergency) !== same(now)) changed.push('Emergency booking');
  if (JSON.stringify(was.other) !== JSON.stringify(other)) changed.push('Others');
  if (changed.length) {
    await tx(async (t) => {
      for (const [kind, v] of [['emergency', emergency], ['other', other]]) {
        if (before[kind]) {
          await t.query('UPDATE clinic_services SET duration_min = $2, price = $3, is_active = $4, updated_at = now() WHERE id = $1', [before[kind].id, v.durationMin, v.price, v.enabled]);
        } else if (v.enabled) {
          await t.query(
            `INSERT INTO clinic_services (clinic_id, specialty, name, duration_min, buffer_min, price, is_active, online_booking, deposit, kind)
             VALUES ($1, $2, $3, $4, 0, $5, true, true, 0, $6)`,
            [clinic.id, clinic.specialties?.[0] ?? 'general', SPECIAL[kind].name, v.durationMin, v.price, kind],
          );
        }
      }
      await t.query(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{emergency}', $2::jsonb) WHERE id = $1`, [
        clinic.id, JSON.stringify({ enabled: emergency.enabled, windows, practitionerIds, callbackMinutes, releaseMinutes }),
      ]);
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section: 'Booking rules', changed } }, t);
    });
    await ensureTaxRates(clinic);
  }
  const next = { ...clinic, settings: { ...(clinic.settings ?? {}), emergency: { enabled: emergency.enabled, windows, practitionerIds, callbackMinutes, releaseMinutes } } };
  return { changed, ...json(next, await rowsOf(clinic.id), practitioners) };
}
