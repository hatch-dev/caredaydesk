// What patients browse before booking (P01–P04): clinics that take online bookings, their services, who offers
// each one, and the free days and times.
import { uploadUrl } from '../config.js';
import { query } from '../db.js';
import { SPECIALTIES, isCustomSpecialty, specialtyInfo } from '../catalog.js';
import { HttpError } from '../lib/http.js';
import { addDays, dayKeyOf, localParts, mins } from '../lib/zonedTime.js';
import { careChoices, clinicNow, combineServices, depositFor, leaveOn, loadBookingData, nextFree, offering, rulesOf, sessionsOn, timesOn } from './availability.js';
import { policyText } from './bookingRules.js';
import { emergencyTimesText } from './specialBookings.js';
import { OFFERED } from '../lib/offered.js';

const SPECIALTY = Object.fromEntries(SPECIALTIES.map((s) => [s.key, s]));
/** How far ahead patients can book (A02.6). */
const aheadOf = (c) => rulesOf(c).maxDaysAhead;

export const isPublished = (c) => c.status === 'active' && !!c.onboarding?.booking_published;
const areaOf = (c) => [c.address_line2, c.city].filter(Boolean).join(', ') || c.city || '';
export const initials = (name) => name.replace(/^dr\.?\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
export const titleOf = (p) => (p.specialties?.length ? p.specialties : [p.specialty]).map((k) => k && specialtyInfo(k).practitioner).filter(Boolean).join(', ') || p.practitioner_type || '';

/** "today 16:15", "tomorrow 09:00", "Wed 11:00", "4 Jan 10:30" from a clinic date and time. */
export function whenLabel(clinic, { date, time }) {
  const today = clinicNow(clinic).date;
  if (date === today) return `Today ${time}`;
  if (date === addDays(today, 1)) return `Tomorrow ${time}`;
  const d = new Date(`${date}T00:00:00Z`);
  const days = (d - new Date(`${today}T00:00:00Z`)) / 86_400_000;
  return days < 7
    ? `${d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })} ${time}`
    : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })} ${time}`;
}

/** The clinic as patients see it at the top of each step. */
export function clinicInfo(c) {
  const now = clinicNow(c);
  const today = c.opening_hours?.[dayKeyOf(now.date)] ?? [];
  const rules = rulesOf(c);
  return {
    slug: c.slug,
    name: c.display_name,
    area: areaOf(c),
    address: [c.address_line, c.address_line2, c.city, c.postal_code].filter(Boolean).join(', '),
    phone: c.phone,
    email: c.email,
    logoUrl: c.logo_path ? uploadUrl(c.logo_path) : null,
    // The clinic's country (ISO code): the sign-in phone box starts on it.
    country: c.address_country ?? c.country,
    currency: c.currency,
    timezone: c.timezone,
    today: now.date,
    todayHours: today.length ? `${today[0].from} to ${today[today.length - 1].to}` : null,
    specialties: (c.specialties ?? []).map((k) => SPECIALTY[k]?.label ?? k),
    published: isPublished(c),
    paused: c.status === 'suspended',
    rules: {
      holdMinutes: rules.checkoutHoldMinutes, minNoticeHours: rules.minNoticeHours, freeCancellationHours: rules.freeCancellationHours,
      maxDaysAhead: rules.maxDaysAhead, waitlist: rules.waitlist, policy: policyText(rules),
    },
  };
}

export async function clinicBySlug(slug) {
  const c = /^[a-z0-9-]{3,40}$/.test(String(slug)) ? (await query('SELECT * FROM clinics WHERE slug = $1', [slug])).rows[0] : null;
  if (!c || c.status === 'archived') throw new HttpError(404, 'CLINIC_NOT_FOUND', 'We couldn’t find that clinic. Check the link.');
  return c;
}

export function requirePublished(c) {
  // A suspended clinic (by the platform) shows a contact message instead; nothing is deleted.
  if (c.status === 'suspended') throw new HttpError(409, 'NOT_PUBLISHED', `${c.display_name} has paused online booking. Call ${c.phone} to book or change an appointment.`);
  if (!isPublished(c)) throw new HttpError(409, 'NOT_PUBLISHED', `${c.display_name} doesn’t take online bookings yet. Call ${c.phone} to book.`);
}

// The clinic's own services; the emergency visit and "Others" (kind) are listed apart.
const activeServices = (clinicId, kinds = ['regular']) =>
  query(`SELECT * FROM clinic_services WHERE clinic_id = $1 AND is_active AND kind = ANY($2) AND ${OFFERED()} ORDER BY specialty, lower(name)`, [clinicId, kinds]).then((r) => r.rows);

/** A location from the patient's browser: { latitude, longitude }, or null when missing or not a real place. */
export function nearOf(lat, lng) {
  if (lat == null || lng == null || lat === '' || lng === '') return null;
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

/** P01: clinics by name, area or doctor, and specialty, with the next free time of each. With `near`, the nearest first, each with its distance. */
export async function searchClinics({ q = '', specialty = '', near = null }) {
  const needle = String(q).trim().toLowerCase().slice(0, 80);
  const { rows } = await query(
    `SELECT c.*,
            CASE WHEN $3::float8 IS NULL OR c.latitude IS NULL THEN NULL
                 ELSE 2 * 6371 * asin(sqrt(
                   power(sin(radians(c.latitude - $3::float8) / 2), 2)
                   + cos(radians($3::float8)) * cos(radians(c.latitude)) * power(sin(radians(c.longitude - $4::float8) / 2), 2)))
            END AS distance_km
       FROM clinics c
      WHERE c.status = 'active'
        AND ($2 = '' OR $2 = ANY(c.specialties))
        AND ($1 = '' OR lower(concat_ws(' ', c.display_name, c.address_line, c.address_line2, c.city, c.state, c.postal_code)) LIKE '%' || $1 || '%'
             OR EXISTS (SELECT 1 FROM clinic_users u WHERE u.clinic_id = c.id AND u.is_practitioner AND u.status = 'active' AND u.show_online
                          AND lower(coalesce(u.display_name, u.name)) LIKE '%' || $1 || '%'))
      ORDER BY (c.onboarding->>'booking_published')::boolean IS TRUE DESC, distance_km ASC NULLS LAST, lower(c.display_name)
      LIMIT 30`,
    [needle, String(specialty), near?.latitude ?? null, near?.longitude ?? null],
  );
  const clinics = await Promise.all(
    rows.map(async (c) => {
      const info = clinicInfo(c);
      const card = {
        slug: c.slug, name: info.name, area: info.area, specialties: info.specialties, logoUrl: info.logoUrl, phone: c.phone, published: info.published,
        distanceKm: c.distance_km == null ? null : Math.round(c.distance_km * 10) / 10,
      };
      if (!info.published) return card;
      const services = (await activeServices(c.id)).filter((s) => s.online_booking);
      const today = clinicNow(c).date;
      const data = await loadBookingData(c, today, addDays(today, 13));
      const bookable = services.filter((s) => offering(data, s).length);
      // The next time anyone is free, for the shortest service (the soonest a patient could come in).
      const shortest = [...bookable].sort((a, b) => a.duration_min - b.duration_min)[0];
      const next = shortest ? nextFree(data, shortest, today, 14) : null;
      const rules = rulesOf(c);
      return { ...card, next: next ? whenLabel(c, next) : null, deposits: bookable.some((s) => depositFor(rules, s) > 0), bookable: bookable.length > 0 };
    }),
  );
  const used = new Set(rows.flatMap((c) => c.specialties ?? []));
  return {
    clinics,
    specialties: [
      ...SPECIALTIES.filter((s) => used.has(s.key) || s.key === specialty),
      ...[...new Set([...used, ...(specialty ? [specialty] : [])])].filter(isCustomSpecialty).sort((a, b) => a.localeCompare(b)).map(specialtyInfo),
    ].map((s) => ({ key: s.key, label: s.label })),
  };
}

const serviceJson = (s, count, rules) => ({
  id: s.id,
  ids: s.ids ?? [s.id],
  kind: s.kind ?? 'regular',
  name: s.name,
  description: s.description ?? '',
  specialty: SPECIALTY[s.specialty]?.label ?? s.specialty,
  durationMin: s.duration_min,
  price: s.price == null ? null : Number(s.price),
  deposit: depositFor(rules, s),
  practitioners: count,
  online: !!s.online_booking && count > 0,
});

/** P02: the clinic's services marked "Patients can book online", by specialty. One nobody offers yet is greyed. */
export async function clinicServices(c) {
  const today = clinicNow(c).date;
  const data = await loadBookingData(c, today, today);
  const services = (await activeServices(c.id, ['regular', 'emergency', 'other'])).filter((s) => s.online_booking);
  const rules = rulesOf(c);
  // The emergency visit comes with the clinic's emergency times; without any it can't be booked.
  return services.map((s) => {
    const json = serviceJson(s, offering(data, s).length, rules);
    if (s.kind !== 'regular') json.care = careChoices(data, s);
    if (s.kind !== 'emergency') return json;
    const times = emergencyTimesText(c);
    return { ...json, times, online: json.online && !!times };
  });
}

/** One service, or several in one visit ("id,id"): see combineServices. `care`: the kind of care an emergency or "Others" visit needs. */
export async function serviceFor(c, id, care = null) {
  const ids = String(id ?? '').split(',');
  const ok = ids.length <= 5 && new Set(ids).size === ids.length && ids.every((x) => /^[0-9a-f-]{36}$/i.test(x));
  const rows = ok ? (await query(`SELECT * FROM clinic_services WHERE id = ANY($1) AND clinic_id = $2 AND is_active AND ${OFFERED()}`, [ids, c.id])).rows : [];
  const list = ids.map((x) => rows.find((r) => r.id === x));
  if (!list.length || list.some((s) => !s)) throw new HttpError(404, 'SERVICE_NOT_FOUND', 'That service isn’t offered any more. Choose another.');
  const off = list.find((s) => !s.online_booking);
  if (off) throw new HttpError(409, 'NOT_ONLINE', `${off.name} is booked by the clinic. Call ${c.phone} to book.`);
  if (list.length > 1 && list.some((s) => s.kind !== 'regular')) throw new HttpError(422, 'NOT_COMBINED', 'Book an emergency or “Others” visit on its own.');
  if (care && list[0].kind !== 'regular') return { ...list[0], care: String(care) };
  return combineServices(list);
}

/** P03: "Any available" and each practitioner who offers the service, with their next free time. */
export async function servicePractitioners(c, service) {
  const today = clinicNow(c).date;
  const ahead = aheadOf(c);
  const data = await loadBookingData(c, today, addDays(today, ahead - 1));
  const who = offering(data, service);
  const any = nextFree(data, service, today, ahead);
  return {
    service: { ...serviceJson(service, who.length, rulesOf(c)), care: service.care ? specialtyInfo(service.care).label : null },
    any: any ? whenLabel(c, any) : null,
    aheadDays: ahead,
    practitioners: who.map((p) => {
      const next = nextFree(data, service, today, ahead, { practitionerId: p.id });
      const away = leaveOn(data, p, today);
      const name = p.display_name || p.name;
      return {
        id: p.id,
        name,
        initials: initials(name),
        photoUrl: p.photo_path ? uploadUrl(p.photo_path) : null,
        title: titleOf(p),
        qualifications: p.qualifications ?? '',
        languages: p.languages ?? [],
        next: next ? whenLabel(c, next) : null,
        onLeaveUntil: away ? away.end_date : null,
      };
    }),
  };
}

/** Checks a practitioner choice: null means "any available". */
export function practitionerFor(data, service, id) {
  if (!id || id === 'any') return null;
  const p = offering(data, service).find((x) => x.id === id);
  if (!p) throw new HttpError(404, 'PRACTITIONER_NOT_FOUND', 'That practitioner doesn’t offer this service online any more. Choose again.');
  return p;
}

/** P04 day strip: 14 days from `from` with open | full | closed | holiday. */
export async function serviceDays(c, service, practitionerId, from, { skip = [] } = {}) {
  const today = clinicNow(c).date;
  const start = !from || from < today ? today : from > addDays(today, aheadOf(c)) ? today : from;
  const data = await loadBookingData(c, start, addDays(start, 13));
  const p = practitionerFor(data, service, practitionerId);
  const days = [];
  for (let i = 0; i < 14; i++) {
    const date = addDays(start, i);
    const r = date > addDays(today, aheadOf(c)) ? { closed: 'later', times: [] } : timesOn(data, service, date, { practitionerId: p?.id, skip });
    const free = r.times.filter((t) => t.free).length;
    days.push({ date, status: r.closed === 'holiday' ? 'holiday' : r.closed ? 'closed' : free ? 'open' : 'full', free, holiday: r.holiday });
  }
  return { from: start, today, lastDay: addDays(today, aheadOf(c)), days };
}

/** P04 times on a date: free ones, and taken ones (crossed out) when someone works then. */
export async function serviceTimes(c, service, practitionerId, date, { skip = [] } = {}) {
  const today = clinicNow(c).date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || date < today || date > addDays(today, aheadOf(c))) {
    throw new HttpError(422, 'BAD_DATE', `Choose a day in the next ${aheadOf(c)} days.`);
  }
  const data = await loadBookingData(c, date, date);
  const p = practitionerFor(data, service, practitionerId);
  const r = timesOn(data, service, date, { practitionerId: p?.id, skip });
  const part = (t) => (mins(t) < 12 * 60 ? 'Morning' : mins(t) < 17 * 60 ? 'Afternoon' : 'Evening');
  return { date, closed: r.closed, holiday: r.holiday, times: r.times.map((t) => ({ time: t.time, free: t.free, part: part(t.time) })) };
}

export { localParts, sessionsOn };
