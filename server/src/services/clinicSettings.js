// A02 Clinic setup pages run by the clinic itself: the overview of every section (A02), the clinic profile patients see
// (A02.1, with its logo) and the holidays and closures next to the opening hours (A02.2).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import { describeSpecialties } from '../catalog.js';
import { WORLD_COUNTRY_BY_CODE } from '../worldCountries.js';
import { taxSummary } from './taxInvoices.js';
import { paymentsSummary } from './clinicPayments.js';
import { formsSummary } from './clinicForms.js';
import { clinicBookingUrl, uploadUrl } from '../config.js';
import { query, tx } from '../db.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { checkAddress, schemas, stateFor } from './clinicSetup.js';
import { stateCodeOf } from './clinicProfile.js';
import { DAYS, TIME, minutes, reopenRooms } from './clinicWorkspace.js';
import { clinicToday } from './staff.js';
import { clinicalRecordsOn, loadBookingData, offering } from './availability.js';
import { rulesSummary } from './bookingRules.js';
import { OFFERED } from '../lib/offered.js';

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
export const logoUrl = (c) => (c.logo_path ? uploadUrl(c.logo_path) : null);

/** Change log entry the platform admins see in the clinic's activity log ("Clinic details changed"). */
const logChange = (t, { clinic, user, ip }, section, changed) =>
  audit(
    { actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section, changed } },
    t,
  );

// ---------------------------------------------------------------- A02.1 clinic profile
/** What the profile page shows and edits. */
export async function profileJson(c) {
  const country = c.address_country ?? c.country;
  return {
    name: c.display_name,
    legalName: c.legal_name,
    registrationNo: c.registration_no,
    about: c.about ?? '',
    logoUrl: logoUrl(c),
    specialties: describeSpecialties(c.specialties).map((s) => s.label),
    timezone: c.timezone,
    address: {
      country, countryName: WORLD_COUNTRY_BY_CODE[country]?.name ?? country, stateCode: await stateCodeOf(c), state: c.state ?? '', city: c.city,
      postalCode: c.postal_code ?? '', addressLine: c.address_line, addressLine2: c.address_line2 ?? '', phone: c.phone, email: c.email,
    },
    hours: c.opening_hours,
    clinicalRecords: clinicalRecordsOn(c),
    location: c.latitude == null ? null : { latitude: c.latitude, longitude: c.longitude },
  };
}

const PROFILE_FIELDS = {
  displayName: 'clinic name', phone: 'phone', email: 'email', about: 'about the clinic',
  addressLine: 'address line 1', addressLine2: 'address line 2', city: 'city', state: 'state', postalCode: 'postal code',
  location: 'map location', clinicalRecords: 'clinical records',
};
/** A coordinate: blank clears it; left out keeps what is saved. */
const coordinate = (min, max, what) => z.preprocess(
  (v) => (v === '' || v === null ? null : typeof v === 'string' ? Number(v.trim()) : v),
  z.number({ error: `Enter the ${what} as a number` }).min(min, `Enter a ${what} from ${min} to ${max}`).max(max, `Enter a ${what} from ${min} to ${max}`).nullable(),
).optional();
const profileSchema = schemas[1]
  .pick({ displayName: true, phone: true, email: true, addressLine: true, addressLine2: true, city: true, stateCode: true, state: true, postalCode: true })
  .extend({
    about: z.string().trim().max(300, 'Use at most 300 characters').default(''),
    latitude: coordinate(-90, 90, 'latitude'),
    longitude: coordinate(-180, 180, 'longitude'),
    clinicalRecords: z.boolean().optional(),
  });

/** Saves the clinic profile: the name and contact details patients see, and the address (its country stays). */
export async function saveProfile(ctx, body) {
  const c = ctx.clinic;
  const country = c.address_country ?? c.country;
  let value;
  try {
    value = parse(profileSchema, body ?? {});
  } catch (err) {
    // Report a missing state with the other field errors, as the wizard does.
    if (err.extra?.fields && !err.extra.fields.stateCode) {
      const { error } = await stateFor(country, body?.stateCode);
      if (error) err.extra.fields.stateCode = error;
    }
    throw err;
  }
  value.country = country;
  const fields = {};
  await checkAddress(value, fields);
  // The map location: both numbers or neither. Left out of the request, it stays as saved.
  const keepLocation = value.latitude === undefined && value.longitude === undefined;
  const lat = keepLocation ? c.latitude : value.latitude ?? null;
  const lng = keepLocation ? c.longitude : value.longitude ?? null;
  if ((lat == null) !== (lng == null)) fields[lat == null ? 'latitude' : 'longitude'] = 'Enter both numbers, or leave both blank';
  if (Object.keys(fields).length) throw validationError(fields);

  const before = {
    displayName: c.display_name, phone: c.phone, email: c.email, about: c.about ?? '', addressLine: c.address_line,
    addressLine2: c.address_line2 ?? '', city: c.city, state: c.state ?? '', postalCode: c.postal_code ?? '',
    location: c.latitude == null ? '' : `${c.latitude},${c.longitude}`, clinicalRecords: clinicalRecordsOn(c),
  };
  value.clinicalRecords ??= before.clinicalRecords;
  value.location = lat == null ? '' : `${lat},${lng}`;
  const changed = Object.keys(PROFILE_FIELDS).filter((k) => (before[k] ?? '') !== (value[k] ?? ''));
  if (!changed.length) return { changed: [] };
  await tx(async (t) => {
    await t.query(
      `UPDATE clinics SET display_name = $2, phone = $3, email = $4, about = $5, address_line = $6, address_line2 = $7, city = $8,
                          state = $9, postal_code = $10, address_country = $11, latitude = $12, longitude = $13,
                          settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('clinicalRecords', $14::boolean) WHERE id = $1`,
      [c.id, value.displayName, value.phone, value.email, value.about, value.addressLine, value.addressLine2 || null, value.city,
        value.state || null, value.postalCode || null, country, lat, lng, value.clinicalRecords],
    );
    await logChange(t, ctx, 'Clinic profile', changed.map((k) => PROFILE_FIELDS[k]).join(', '));
  });
  const labels = changed.map((k) => PROFILE_FIELDS[k]);
  return { changed: labels.map((l) => l[0].toUpperCase() + l.slice(1)) };
}

/** A new logo (PNG or SVG, checked by its bytes); the old file is removed. */
export async function saveLogo(ctx, file, { uploadsDir, sniffLogo }) {
  const c = ctx.clinic;
  if (!file) throw new HttpError(400, 'NO_FILE', 'Choose a PNG or SVG file.');
  const ext = sniffLogo(file.buffer);
  if (!ext) throw new HttpError(400, 'BAD_FILE_TYPE', 'The logo must be a PNG or SVG file.');
  const rel = `logos/${crypto.randomUUID()}.${ext}`;
  fs.mkdirSync(path.join(uploadsDir, 'logos'), { recursive: true });
  fs.writeFileSync(path.join(uploadsDir, rel), file.buffer);
  await tx(async (t) => {
    await t.query('UPDATE clinics SET logo_path = $2 WHERE id = $1', [c.id, rel]);
    await logChange(t, ctx, 'Clinic profile', c.logo_path ? 'logo replaced' : 'logo added');
  });
  if (c.logo_path) fs.rm(path.join(uploadsDir, c.logo_path), { force: true }, () => {});
  return { logoUrl: uploadUrl(rel) };
}

export async function removeLogo(ctx, { uploadsDir }) {
  const c = ctx.clinic;
  if (!c.logo_path) return { logoUrl: null };
  await tx(async (t) => {
    await t.query('UPDATE clinics SET logo_path = NULL WHERE id = $1', [c.id]);
    await logChange(t, ctx, 'Clinic profile', 'logo removed');
  });
  fs.rm(path.join(uploadsDir, c.logo_path), { force: true }, () => {});
  return { logoUrl: null };
}

// ---------------------------------------------------------------- A02.2 holidays and closures
const fmtDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const HOLIDAY_SELECT = `SELECT id, to_char(day, 'YYYY-MM-DD') AS day, name, open_from, open_to FROM clinic_holidays`;
const holidayJson = (h) => ({ id: h.id, date: h.day, name: h.name, closed: !h.open_from, from: h.open_from, to: h.open_to });

/** Today's and coming holidays, soonest first. Past ones drop off the list. */
export async function listHolidays(clinic) {
  const { rows } = await query(`${HOLIDAY_SELECT} WHERE clinic_id = $1 AND day >= $2::date ORDER BY day`, [clinic.id, clinicToday(clinic)]);
  return rows.map(holidayJson);
}

const holidaySchema = z.object({
  date: z.string({ message: 'Choose the date' }).regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the date'),
  name: z.string({ message: 'Name the holiday' }).trim().min(2, 'Name the holiday').max(60, 'Use at most 60 characters'),
  closed: z.boolean().default(true),
  from: z.string().default(''),
  to: z.string().default(''),
});

/** The date must be today or later (and within two years); shorter hours must sit inside a sensible day. */
function checkHoliday(clinic, body) {
  const v = parse(holidaySchema, body ?? {});
  const fields = {};
  const today = clinicToday(clinic);
  const limit = `${Number(today.slice(0, 4)) + 2}${today.slice(4)}`;
  if (Number.isNaN(Date.parse(`${v.date}T00:00:00Z`))) fields.date = 'Choose the date';
  else if (v.date < today) fields.date = 'Choose today or a later date';
  else if (v.date > limit) fields.date = 'Choose a date within the next two years';
  if (!v.closed) {
    if (!TIME.test(v.from)) fields.from = 'Enter the opening time';
    if (!TIME.test(v.to)) fields.to = 'Enter the closing time';
    else if (TIME.test(v.from) && minutes(v.to) <= minutes(v.from)) fields.to = 'Close after it opens';
  }
  if (Object.keys(fields).length) throw validationError(fields);
  return { ...v, from: v.closed ? null : v.from, to: v.closed ? null : v.to };
}

const dateTaken = (err, date) => {
  if (err.code === '23505') throw validationError({ date: `There is already an entry for ${fmtDay(date)}. Edit that one instead.` });
  throw err;
};
const describe = (v) => `${fmtDay(v.date)} ${v.name}: ${v.closed ? 'closed' : `${v.from}–${v.to}`}`;

export async function addHoliday(ctx, body) {
  const { clinic, user } = ctx;
  const v = checkHoliday(clinic, body);
  await tx(async (t) => {
    await t.query('INSERT INTO clinic_holidays (clinic_id, day, name, open_from, open_to, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [
      clinic.id, v.date, v.name, v.from, v.to, user.id,
    ]).catch((err) => dateTaken(err, v.date));
    await logChange(t, ctx, 'Holidays and closures', `added ${describe(v)}`);
  });
  return { holidays: await listHolidays(clinic), message: `${v.name} added.` };
}

export async function updateHoliday(ctx, id, body) {
  const { clinic } = ctx;
  const v = checkHoliday(clinic, body);
  await tx(async (t) => {
    const before = (await t.query(`${HOLIDAY_SELECT} WHERE id = $1 AND clinic_id = $2 FOR UPDATE`, [id, clinic.id])).rows[0];
    if (!before) throw new HttpError(404, 'NOT_FOUND', 'That holiday was removed. Reload the page.');
    await t.query('UPDATE clinic_holidays SET day = $2, name = $3, open_from = $4, open_to = $5, updated_at = now() WHERE id = $1', [
      id, v.date, v.name, v.from, v.to,
    ]).catch((err) => dateTaken(err, v.date));
    await logChange(t, ctx, 'Holidays and closures', `changed ${describe(holidayJson(before))} to ${describe(v)}`);
  });
  return { holidays: await listHolidays(clinic), message: `${v.name} saved.` };
}

export async function deleteHoliday(ctx, id) {
  const { clinic } = ctx;
  await tx(async (t) => {
    const r = (await t.query(`DELETE FROM clinic_holidays WHERE id = $1 AND clinic_id = $2 RETURNING to_char(day, 'YYYY-MM-DD') AS day, name, open_from, open_to`, [id, clinic.id])).rows[0];
    if (!r) throw new HttpError(404, 'NOT_FOUND', 'That holiday was already removed.');
    await logChange(t, ctx, 'Holidays and closures', `removed ${describe(holidayJson(r))}`);
  });
  return { holidays: await listHolidays(clinic) };
}

// ---------------------------------------------------------------- A02 overview
const SHORT_DAY = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const sessionsText = (list) => list.map((s) => `${s.from}–${s.to}`).join(', ');

/**
 * The opening hours in a line: "Mon–Sat 09:00–19:00" when the open days run in a row with the same hours,
 * "Mon–Fri 09:00–13:00 · Sat 10:00–14:00" for two groups, else "Open 5 days a week".
 */
export function hoursSummary(week) {
  const open = DAYS.filter((d) => week?.[d]?.length);
  if (!open.length) return null;
  const groups = [];
  for (const d of DAYS) {
    const text = week[d]?.length ? sessionsText(week[d]) : null;
    const last = groups[groups.length - 1];
    if (text && last && last.text === text && DAYS.indexOf(last.to) === DAYS.indexOf(d) - 1) last.to = d;
    else if (text) groups.push({ from: d, to: d, text });
  }
  if (groups.length > 2) return `Open ${plural(open.length, 'day')} a week`;
  return groups.map((g) => `${SHORT_DAY[g.from]}${g.to !== g.from ? `–${SHORT_DAY[g.to]}` : ''} ${g.text}`).join(' · ');
}

/** Every section of the setup, each with whether it is done and a line about what is saved (A02 overview). */
export async function setupOverview(clinic) {
  await reopenRooms(clinic.id);
  const { rows: [n] } = await query(
    `SELECT
       (SELECT count(*)::int FROM clinic_rooms WHERE clinic_id = $1 AND is_active AND category = 'room') AS rooms,
       (SELECT count(*)::int FROM clinic_rooms WHERE clinic_id = $1 AND is_active AND category = 'equipment') AS equipment,
       (SELECT count(*)::int FROM clinic_services WHERE clinic_id = $1 AND is_active AND kind = 'regular' AND ${OFFERED()}) AS services,
       (SELECT count(DISTINCT specialty)::int FROM clinic_services WHERE clinic_id = $1 AND is_active AND kind = 'regular' AND ${OFFERED()}) AS specialties,
       (SELECT count(*)::int FROM clinic_services WHERE clinic_id = $1 AND is_active AND kind = 'regular' AND price IS NULL AND ${OFFERED()}) AS unpriced,
       (SELECT count(*)::int FROM clinic_holidays WHERE clinic_id = $1 AND day >= $2::date) AS holidays`,
    [clinic.id, clinicToday(clinic)],
  );
  const hours = hoursSummary(clinic.opening_hours);
  const place = [clinic.city, WORLD_COUNTRY_BY_CODE[clinic.address_country ?? clinic.country]?.name].filter(Boolean).join(', ');
  const sections = [
    {
      key: 'profile', label: 'Clinic profile', path: 'setup/profile', done: true,
      detail: [clinic.display_name, place, clinic.logo_path ? 'logo added' : 'no logo yet'].join(' · '),
    },
    {
      key: 'hours', label: 'Hours & holidays', path: 'setup/hours', done: !!hours,
      detail: hours ? `${hours} · ${plural(n.holidays, 'holiday')}` : 'Opening hours not set',
    },
    {
      key: 'rooms', label: 'Rooms & equipment', path: 'setup/rooms', done: n.rooms > 0,
      detail: n.rooms || n.equipment
        ? [n.rooms && plural(n.rooms, 'room'), n.equipment && `${plural(n.equipment, 'piece')} of equipment`].filter(Boolean).join(' · ')
        : 'No rooms yet',
    },
    {
      key: 'services', label: 'Services & prices', path: 'setup/services', done: n.services > 0,
      detail: !n.services
        ? 'No services yet'
        : `${plural(n.services, 'service')} in ${plural(n.specialties, 'specialty', 'specialties')}${n.unpriced ? ` · ${n.unpriced} without a price` : ''}`,
    },
    { key: 'booking', label: 'Booking rules', path: 'setup/booking', done: !!clinic.settings?.booking_rules, detail: clinic.settings?.booking_rules ? rulesSummary(clinic) : 'Notice, cancellation and no-shows' },
    { key: 'tax', label: 'Tax & invoices', path: 'setup/tax', done: !!clinic.settings?.invoicing, detail: clinic.settings?.invoicing ? await taxSummary(clinic) : 'Rates, tax number and invoice numbering' },
    { key: 'payments', label: 'Payments', path: 'setup/payments', done: !!clinic.settings?.payments?.methods, detail: clinic.settings?.payments?.methods ? paymentsSummary(clinic) : 'Online gateway and clinic methods' },
    { key: 'forms', label: 'Forms & consent', path: 'setup/forms', ...(await formsSummary(clinic)) },
  ];
  return {
    sections,
    done: sections.filter((s) => s.done).length,
    total: sections.length,
    booking: { address: clinicBookingUrl(clinic.slug), live: !!clinic.onboarding?.booking_published, blocked: await publishBlocker(clinic) },
  };
}

/** Why the booking page can't open yet, or null: patients need a service they can book and someone who does it. */
async function publishBlocker(clinic) {
  if (clinic.status !== 'active') return 'The clinic workspace isn’t active.';
  if (!Object.values(clinic.opening_hours ?? {}).some((d) => d?.length)) return 'Set the opening hours first.';
  const services = (await query(`SELECT * FROM clinic_services WHERE clinic_id = $1 AND is_active AND online_booking AND kind = 'regular' AND ${OFFERED()}`, [clinic.id])).rows;
  if (!services.length) return 'Turn on online booking for at least one service.';
  const today = clinicToday(clinic);
  const data = await loadBookingData(clinic, today, today);
  if (!services.some((s) => offering(data, s).length)) {
    return 'No practitioner with working hours offers an online service. Set their hours and services in Staff & roles.';
  }
  return null;
}

/** Opens or closes the patient booking page. */
export async function setBookingPublished(c, on) {
  const { clinic } = c;
  if (on) {
    const blocked = await publishBlocker(clinic);
    if (blocked) throw new HttpError(409, 'CANT_PUBLISH', blocked);
  }
  await tx(async (t) => {
    await t.query(`UPDATE clinics SET onboarding = onboarding || jsonb_build_object('booking_published', $2::boolean) WHERE id = $1`, [clinic.id, !!on]);
    await logChange(t, c, 'Booking page', [on ? 'Opened online booking' : 'Closed online booking']);
  });
  return { live: !!on };
}
