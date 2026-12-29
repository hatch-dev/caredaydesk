// A02 clinic setup: opening hours, rooms, service prices, practitioner schedules, and the checklist that tracks them.
import { z } from 'zod';
import { ONBOARDING_ITEMS, SPECIALTIES } from '../catalog.js';
import { query, tx } from '../db.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { defaultTaxRateId, listTaxRates } from './taxInvoices.js';
import { OFFERED } from '../lib/offered.js';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const DAY_LABEL = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
const MAX_SESSIONS = 3;

export const ROOM_KINDS = [
  { value: 'consultation', label: 'Consultation room' },
  { value: 'procedure', label: 'Procedure room' },
  { value: 'treatment', label: 'Treatment room' },
  { value: 'dental_chair', label: 'Dental chair' },
  { value: 'therapy', label: 'Therapy room' },
  { value: 'diagnostics', label: 'Lab / diagnostics' },
  { value: 'other', label: 'Other' },
];
const ROOM_KIND_VALUES = ROOM_KINDS.map((k) => k.value);

/**
 * Rooms and equipment most clinics of a specialty book, to add in one click (A02.3). [name, category, capacity, kind]
 * A name already used in the clinic isn't suggested again.
 */
const ROOM_SUGGESTIONS = {
  _: [['Consultation room 1', 'room', 1, 'consultation'], ['Consultation room 2', 'room', 1, 'consultation'], ['Procedure room', 'room', 1, 'procedure']],
  general: [['ECG machine', 'equipment', 1, 'diagnostics'], ['Nebuliser', 'equipment', 1, 'other']],
  dental: [['Dental chair 1', 'room', 1, 'dental_chair'], ['Dental chair 2', 'room', 1, 'dental_chair'], ['Dental X-ray (RVG)', 'equipment', 1, 'diagnostics'], ['OPG machine', 'equipment', 1, 'diagnostics']],
  physiotherapy: [['Physio gym', 'room', 4, 'therapy'], ['Treatment cubicle 1', 'room', 1, 'therapy'], ['Treatment cubicle 2', 'room', 1, 'therapy'], ['Electrotherapy unit', 'equipment', 1, 'therapy'], ['Ultrasound therapy unit', 'equipment', 1, 'therapy']],
  dermatology: [['Laser machine', 'equipment', 1, 'procedure'], ['Dermatoscope', 'equipment', 1, 'diagnostics']],
  mental_health: [['Counselling room 1', 'room', 1, 'consultation'], ['Group therapy room', 'room', 8, 'therapy']],
  eye_care: [['Eye exam room', 'room', 1, 'consultation'], ['Slit lamp', 'equipment', 1, 'diagnostics'], ['OCT scanner', 'equipment', 1, 'diagnostics']],
  nutrition: [['Body composition analyser', 'equipment', 1, 'diagnostics']],
  ent: [['Audiometry booth', 'room', 1, 'diagnostics'], ['ENT endoscope', 'equipment', 1, 'diagnostics']],
  paediatrics: [['Vaccination room', 'room', 1, 'treatment']],
  obgyn: [['Ultrasound room', 'room', 1, 'diagnostics'], ['Ultrasound machine', 'equipment', 1, 'diagnostics']],
  orthopaedics: [['Plaster room', 'room', 1, 'procedure'], ['X-ray machine', 'equipment', 1, 'diagnostics']],
  cardiology: [['ECG room', 'room', 1, 'diagnostics'], ['Echo machine', 'equipment', 1, 'diagnostics'], ['Treadmill (TMT)', 'equipment', 1, 'diagnostics']],
  neurology: [['EEG machine', 'equipment', 1, 'diagnostics']],
  pulmonology: [['Spirometer', 'equipment', 1, 'diagnostics']],
  gastroenterology: [['Endoscopy room', 'room', 1, 'procedure']],
  urology: [['Uroflowmetry machine', 'equipment', 1, 'diagnostics']],
  general_surgery: [['Minor OT', 'room', 1, 'procedure']],
  oncology: [['Private consultation room', 'room', 1, 'consultation']],
  ayush: [['Therapy room', 'room', 1, 'therapy']],
  diagnostics: [['Sample room', 'room', 1, 'diagnostics'], ['X-ray room', 'room', 1, 'diagnostics'], ['Ultrasound machine', 'equipment', 1, 'diagnostics']],
};

/** Suggestions for the clinic's specialties that it hasn't added yet. */
export function roomSuggestions(clinic, rooms) {
  const taken = new Set(rooms.map((r) => r.name.toLowerCase()));
  const seen = new Set();
  const out = [];
  for (const key of ['_', ...clinic.specialties]) {
    for (const [name, category, capacity, kind] of ROOM_SUGGESTIONS[key] ?? []) {
      const lower = name.toLowerCase();
      if (taken.has(lower) || seen.has(lower)) continue;
      seen.add(lower);
      out.push({ name, category, capacity, kind, specialty: key === '_' ? null : SPECIALTY_LABEL[key] });
    }
  }
  return out;
}

const SPECIALTY_LABEL = Object.fromEntries(SPECIALTIES.map((s) => [s.key, s.label]));

/** Change log entry the platform admins see in the clinic's activity log ("Clinic details changed"). */
const logChange = (t, { clinic, user, ip, section, changed }) =>
  audit(
    { actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section, changed } },
    t,
  );

// ---------------------------------------------------------------- weekly hours
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const span = (s) => `${s.from}–${s.to}`;

/**
 * A week of opening or working hours: { mon: [{ from, to }], ... }, every day present, an empty list for a day off.
 * Times are HH:MM, each session ends after it starts, sessions don't overlap, at most three a day. Returns the
 * cleaned week (sessions sorted) and per-day error messages keyed by day.
 */
export function checkWeek(input, { withRoom = false } = {}) {
  const week = {};
  const fields = {};
  if (!input || typeof input !== 'object') throw validationError({ _: 'Send the hours for each day of the week' });
  for (const day of DAYS) {
    const list = Array.isArray(input[day]) ? input[day] : [];
    if (list.length > MAX_SESSIONS) {
      fields[day] = `${DAY_LABEL[day]}: up to ${MAX_SESSIONS} sessions a day`;
      continue;
    }
    const sessions = [];
    for (const s of list) {
      const from = String(s?.from ?? '');
      const to = String(s?.to ?? '');
      if (!TIME.test(from) || !TIME.test(to)) {
        fields[day] = `${DAY_LABEL[day]}: enter a start and end time`;
        break;
      }
      if (minutes(to) <= minutes(from)) {
        fields[day] = `${DAY_LABEL[day]}: ${span({ from, to })} ends before it starts`;
        break;
      }
      sessions.push(withRoom ? { from, to, roomId: s.roomId || null } : { from, to });
    }
    sessions.sort((a, b) => minutes(a.from) - minutes(b.from));
    for (let i = 1; i < sessions.length && !fields[day]; i++) {
      if (minutes(sessions[i].from) < minutes(sessions[i - 1].to)) {
        fields[day] = `${DAY_LABEL[day]}: ${span(sessions[i - 1])} and ${span(sessions[i])} overlap`;
      }
    }
    week[day] = sessions;
  }
  return { week, fields };
}

/** A day's sessions as text, for comparing: the database reorders keys inside JSON objects. */
const dayKey = (list) => (list ? list.map((s) => `${s.from}-${s.to}-${s.roomId ?? ''}`).join(',') : 'unset');
const changedDaysOf = (before, after) => DAYS.filter((d) => dayKey(before?.[d]) !== dayKey(after[d]));

const openDays = (week) => (week ? DAYS.filter((d) => week[d]?.length).length : 0);

/** Every working session must fit inside one of the clinic's opening sessions that day. */
function checkWithinHours(schedule, hours, fields) {
  for (const day of DAYS) {
    if (fields[day]) continue;
    const open = hours?.[day] ?? [];
    for (const s of schedule[day]) {
      if (!open.length) {
        fields[day] = `${DAY_LABEL[day]}: the clinic is closed`;
        break;
      }
      if (!open.some((o) => minutes(o.from) <= minutes(s.from) && minutes(s.to) <= minutes(o.to))) {
        fields[day] = `${DAY_LABEL[day]}: ${span(s)} is outside clinic hours (${open.map(span).join(', ')})`;
        break;
      }
    }
  }
}

export async function saveOpeningHours({ clinic, user, ip }, body) {
  const { week, fields } = checkWeek(body?.hours);
  if (!Object.keys(fields).length && !openDays(week)) fields._ = 'Open the clinic on at least one day';
  if (Object.keys(fields).length) throw validationError(fields);
  const changedDays = changedDaysOf(clinic.opening_hours, week);
  if (!changedDays.length) return { changed: [] };
  await tx(async (t) => {
    await t.query('UPDATE clinics SET opening_hours = $2 WHERE id = $1', [clinic.id, week]);
    await logChange(t, { clinic, user, ip, section: 'Opening hours', changed: changedDays.map((d) => DAY_LABEL[d]).join(', ') });
  });
  return { changed: changedDays.map((d) => DAY_LABEL[d]) };
}

// ---------------------------------------------------------------- rooms
const roomJson = (r) => ({
  id: r.id, name: r.name, category: r.category, capacity: r.capacity, kind: r.kind, equipment: r.equipment, isActive: r.is_active,
  outUntil: r.out_until ? isoDate(r.out_until) : null, usedBy: r.used_by ?? [], neededBy: r.needed_by ?? [],
});
const isoDate = (d) => (typeof d === 'string' ? d.slice(0, 10) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
const todayAt = (clinic) => new Intl.DateTimeFormat('en-CA', { timeZone: clinic.timezone || 'UTC' }).format(new Date());

/** Rooms out of service until a date that has come are available again. */
export async function reopenRooms(clinicId) {
  await query(
    `UPDATE clinic_rooms r SET is_active = true, out_until = NULL FROM clinics c
      WHERE c.id = r.clinic_id AND r.clinic_id = $1 AND NOT r.is_active AND r.out_until <= (now() AT TIME ZONE c.timezone)::date`,
    [clinicId],
  );
}

const roomSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(60, 'Use at most 60 characters'),
  category: z.enum(['room', 'equipment'], { error: 'Choose room or equipment' }).default('room'),
  capacity: z.number({ error: 'Enter how many bookings at once' }).int('A whole number').min(1, 'At least 1').max(50, 'At most 50').default(1),
  kind: z.enum(ROOM_KIND_VALUES, { error: 'Choose a type' }).default('other'),
  equipment: z.array(z.string().trim().min(1).max(40, 'Keep each item under 40 characters')).max(20, 'Up to 20 items').default([]),
  isActive: z.boolean().default(true),
  // Out of service (isActive false) until this date, when it is available again. None: until someone puts it back.
  outUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date').nullable().default(null),
});

/** Checks "out of service until": a later date, within a year; none while the room is in service. */
function checkOutUntil(clinic, v) {
  if (v.isActive || !v.outUntil) return { ...v, outUntil: null };
  const today = todayAt(clinic);
  const yearOn = new Date(Date.parse(`${today}T00:00:00Z`) + 366 * 86_400_000).toISOString().slice(0, 10);
  if (v.outUntil <= today) throw validationError({ outUntil: 'Choose a date after today' });
  if (v.outUntil > yearOn) throw validationError({ outUntil: 'Choose a date within a year' });
  return v;
}

/** Rooms first, then equipment; with the practitioners whose working hours use each one, and the services that need it. */
export async function listRooms(clinicId) {
  await reopenRooms(clinicId);
  const { rows } = await query(
    `SELECT r.*, COALESCE((SELECT array_agg(u.name ORDER BY u.name) FROM clinic_users u
                            WHERE u.clinic_id = r.clinic_id AND u.status <> 'disabled' AND u.weekly_schedule::text LIKE '%' || r.id::text || '%'), '{}') AS used_by,
            COALESCE((SELECT array_agg(s.name ORDER BY s.name) FROM clinic_services s
                       WHERE s.clinic_id = r.clinic_id AND s.is_active AND r.id = ANY(s.resource_ids)), '{}') AS needed_by
       FROM clinic_rooms r WHERE r.clinic_id = $1 ORDER BY r.category = 'equipment', lower(r.name)`,
    [clinicId],
  );
  return rows.map(roomJson);
}

const nameTaken = (err) => {
  if (err.code === '23505') throw validationError({ name: 'There is already a room or equipment with this name' });
  throw err;
};

export async function addRoom({ clinic, user, ip }, body) {
  const v = parse(roomSchema, body);
  const equipment = [...new Set(v.equipment)];
  const room = await tx(async (t) => {
    const r = (
      await t.query('INSERT INTO clinic_rooms (clinic_id, name, kind, equipment, is_active, category, capacity) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *', [
        clinic.id, v.name, v.kind, equipment, v.isActive, v.category, v.capacity,
      ]).catch(nameTaken)
    ).rows[0];
    await logChange(t, { clinic, user, ip, section: 'Rooms', changed: `${v.name} added` });
    return r;
  });
  return roomJson(room);
}

export async function updateRoom({ clinic, user, ip }, id, body) {
  const v = checkOutUntil(clinic, parse(roomSchema, body));
  const before = (await query('SELECT is_active FROM clinic_rooms WHERE id = $1 AND clinic_id = $2', [id, clinic.id])).rows[0];
  const room = await tx(async (t) => {
    const r = (
      await t.query('UPDATE clinic_rooms SET name = $3, kind = $4, equipment = $5, is_active = $6, category = $7, capacity = $8, out_until = $9 WHERE id = $1 AND clinic_id = $2 RETURNING *', [
        id, clinic.id, v.name, v.kind, [...new Set(v.equipment)], v.isActive, v.category, v.capacity, v.outUntil,
      ]).catch(nameTaken)
    ).rows[0];
    if (!r) throw new HttpError(404, 'NOT_FOUND', "That room doesn't exist.");
    const what = before && before.is_active !== v.isActive
      ? v.isActive ? 'back in service' : `out of service${v.outUntil ? ` until ${v.outUntil}` : ''}`
      : 'changed';
    await logChange(t, { clinic, user, ip, section: 'Rooms', changed: `${v.name} ${what}` });
    return r;
  });
  return roomJson(room);
}

export async function deleteRoom({ clinic, user, ip }, id) {
  await tx(async (t) => {
    const r = (await t.query('DELETE FROM clinic_rooms WHERE id = $1 AND clinic_id = $2 RETURNING name', [id, clinic.id])).rows[0];
    if (!r) throw new HttpError(404, 'NOT_FOUND', "That room doesn't exist.");
    // Services that needed it no longer do; schedules that used the room keep their hours, without a room.
    await t.query('UPDATE clinic_services SET resource_ids = array_remove(resource_ids, $2::uuid) WHERE clinic_id = $1 AND $2::uuid = ANY(resource_ids)', [clinic.id, id]);
    await t.query(
      `UPDATE clinic_users u SET weekly_schedule = (
         SELECT jsonb_object_agg(d.key, (
           SELECT COALESCE(jsonb_agg(CASE WHEN s->>'roomId' = $2 THEN s || '{"roomId": null}'::jsonb ELSE s END), '[]'::jsonb)
             FROM jsonb_array_elements(d.value) s))
           FROM jsonb_each(u.weekly_schedule) d)
        WHERE u.clinic_id = $1 AND u.weekly_schedule::text LIKE '%' || $2 || '%'`,
      [clinic.id, id],
    );
    await logChange(t, { clinic, user, ip, section: 'Rooms', changed: `${r.name} removed` });
  });
}

// ---------------------------------------------------------------- services and prices
const money = (v) => (v == null ? null : Number(v));
const serviceJson = (s) => ({
  id: s.id, specialty: s.specialty, specialtyLabel: SPECIALTY_LABEL[s.specialty] ?? s.specialty, name: s.name,
  durationMin: s.duration_min, bufferMin: s.buffer_min, price: money(s.price), isActive: s.is_active,
  description: s.description ?? '', taxRateId: s.tax_rate_id ?? null, deposit: money(s.deposit), onlineBooking: s.online_booking ?? true, testOnly: !!s.test_only,
  resourceIds: s.resource_ids ?? [], resources: s.resources ?? [], offeredBy: s.offered_by ?? [],
  offered: s.offered !== false, // false: its specialty was removed from the clinic, so nobody can book it
});

const amount = (what) => z.union([z.number(), z.null()], { error: `Enter ${what}` })
  .refine((p) => p == null || (Number.isFinite(p) && p >= 0 && p <= 10_000_000), `Enter ${what} from 0 to 1,00,00,000`)
  .transform((p) => (p == null ? null : Math.round(p * 100) / 100));
const price = amount('a price');
const serviceFields = {
  name: z.string().trim().min(1, 'Enter a name').max(80, 'Use at most 80 characters'),
  durationMin: z.number({ error: 'Enter the minutes' }).int('Whole minutes').min(5, 'At least 5 minutes').max(480, 'At most 8 hours'),
  bufferMin: z.number({ error: 'Enter the minutes' }).int('Whole minutes').min(0, 'Zero or more').max(120, 'At most 120 minutes').default(0),
  price,
  isActive: z.boolean().default(true),
};
// One service as the editor saves it: also what patients read, tax, deposit, online booking, who offers it and what it needs.
const serviceSchema = z.object({
  ...serviceFields,
  price, // optional: a service without a price is booked and billed at 0
  specialty: z.string({ error: 'Choose a specialty' }),
  description: z.string().trim().max(200, 'Use at most 200 characters').default(''),
  taxRateId: z.string({ error: 'Choose the tax' }).uuid('Choose the tax').nullable().default(null),
  deposit: amount('a deposit').default(null),
  onlineBooking: z.boolean().default(true),
  testOnly: z.boolean().default(false),
  practitionerIds: z.array(z.string().uuid()).max(200).optional(),
  resourceIds: z.array(z.string().uuid()).max(10, 'Up to 10 rooms and equipment').default([]),
});

/** Services with the practitioners who offer each one and the rooms or equipment it needs. */
export async function listServices(clinicId, id = null) {
  const { rows } = await query(
    `SELECT s.*, ${OFFERED('s')} AS offered,
       COALESCE((SELECT array_agg(COALESCE(NULLIF(u.display_name, ''), u.name) ORDER BY u.name) FROM clinic_users u
                  WHERE u.clinic_id = s.clinic_id AND u.is_practitioner AND u.status <> 'disabled' AND s.id = ANY(u.service_ids)), '{}') AS offered_by,
       COALESCE((SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'category', r.category, 'isActive', r.is_active)
                                 ORDER BY r.category = 'equipment', lower(r.name))
                   FROM clinic_rooms r WHERE r.clinic_id = s.clinic_id AND r.id = ANY(s.resource_ids)), '[]') AS resources
       FROM clinic_services s WHERE s.clinic_id = $1 AND s.kind = 'regular' AND ($2::uuid IS NULL OR s.id = $2)
      ORDER BY s.specialty, s.created_at, s.name`,
    [clinicId, id],
  );
  return rows.map(serviceJson);
}

/** What the service editor offers: the clinic's practitioners (with their specialty) and its rooms and equipment. */
export async function serviceForm(clinic, service = null) {
  const clinicId = clinic.id;
  const practitioners = (
    await query(
      `SELECT id, name, display_name, specialty, specialties, status, service_ids FROM clinic_users
        WHERE clinic_id = $1 AND is_practitioner AND status <> 'disabled' ORDER BY role = 'owner' DESC, name`,
      [clinicId],
    )
  ).rows.map((u) => ({
    id: u.id, name: u.name, label: u.display_name && u.display_name !== u.name ? u.display_name : '', specialty: u.specialty,
    specialties: u.specialties?.length ? u.specialties : u.specialty ? [u.specialty] : [], status: u.status,
    serviceIds: u.service_ids,
  }));
  const linked = new Set(service?.resourceIds ?? []);
  const rooms = (await listRooms(clinicId)).filter((r) => r.isActive || linked.has(r.id)).map((r) => ({ id: r.id, name: r.name, category: r.category }));
  const taxRates = (await listTaxRates(clinic)).map((r) => ({ id: r.id, name: r.name, rate: r.rate }));
  return { practitioners, rooms, taxRates };
}

/** Checks a service from the editor against the clinic: its specialty, practitioners, rooms and deposit. */
async function checkService(clinic, body, id = null) {
  const v = parse(serviceSchema, body);
  const fields = {};
  if (!clinic.specialties.includes(v.specialty)) fields.specialty = 'Choose one of the clinic’s specialties';
  else if ((await query('SELECT 1 FROM clinic_services WHERE clinic_id = $1 AND specialty = $2 AND lower(name) = lower($3) AND ($4::uuid IS NULL OR id <> $4)', [
    clinic.id, v.specialty, v.name, id,
  ])).rows.length) fields.name = 'There is already a service with this name';
  if (v.deposit != null && v.price != null && v.deposit > v.price) fields.deposit = 'The deposit can’t be more than the price';
  if (v.taxRateId == null) v.taxRateId = await defaultTaxRateId(clinic);
  else if (!(await query('SELECT 1 FROM clinic_tax_rates WHERE clinic_id = $1 AND id = $2', [clinic.id, v.taxRateId])).rows.length) {
    fields.taxRateId = 'Choose one of the clinic’s tax rates. Reload the page if the list changed.';
  }
  v.resourceIds = [...new Set(v.resourceIds)];
  if (v.resourceIds.length) {
    const found = (await query('SELECT id, category FROM clinic_rooms WHERE clinic_id = $1 AND id = ANY($2)', [clinic.id, v.resourceIds])).rows;
    if (found.length !== v.resourceIds.length) fields.resourceIds = 'Choose the clinic’s rooms and equipment. Reload the page if the list changed.';
    else if (found.filter((r) => r.category === 'room').length > 1) fields.resourceIds = 'Choose one room';
  }
  if (v.practitionerIds && !fields.specialty) {
    v.practitionerIds = [...new Set(v.practitionerIds)];
    const ok = v.practitionerIds.length
      ? (await query(`SELECT count(*)::int AS n FROM clinic_users WHERE clinic_id = $1 AND id = ANY($2) AND is_practitioner AND status <> 'disabled' AND $3 = ANY(specialties)`, [
        clinic.id, v.practitionerIds, v.specialty,
      ])).rows[0].n
      : 0;
    if (ok !== v.practitionerIds.length) fields.practitionerIds = 'Choose practitioners of this specialty. Reload the page if the list changed.';
  }
  if (Object.keys(fields).length) throw validationError(fields);
  return v;
}

/** Gives the service to exactly these practitioners: others stop offering it. */
async function setOfferedBy(t, clinicId, serviceId, ids) {
  await t.query(
    `UPDATE clinic_users SET service_ids = array_remove(service_ids, $2)
      WHERE clinic_id = $1 AND $2 = ANY(service_ids) AND NOT (id = ANY($3)) AND is_practitioner AND status <> 'disabled'`,
    [clinicId, serviceId, ids],
  );
  await t.query('UPDATE clinic_users SET service_ids = service_ids || $2::uuid WHERE clinic_id = $1 AND id = ANY($3) AND NOT ($2 = ANY(service_ids))', [clinicId, serviceId, ids]);
}

export async function addService({ clinic, user, ip }, body) {
  const v = await checkService(clinic, body);
  const id = await tx(async (t) => {
    const s = (
      await t.query(
        `INSERT INTO clinic_services (clinic_id, specialty, name, duration_min, buffer_min, price, is_active, description, tax_rate_id, deposit, online_booking, resource_ids, test_only)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [clinic.id, v.specialty, v.name, v.durationMin, v.bufferMin, v.price, v.isActive, v.description, v.taxRateId, v.deposit, v.onlineBooking, v.resourceIds, v.testOnly],
      )
    ).rows[0];
    if (v.practitionerIds) await setOfferedBy(t, clinic.id, s.id, v.practitionerIds);
    await logChange(t, { clinic, user, ip, section: 'Services and prices', changed: `${v.name} added` });
    return s.id;
  });
  return (await listServices(clinic.id, id))[0];
}

export async function getService(clinicId, id) {
  const s = (await listServices(clinicId, id))[0];
  if (!s) throw new HttpError(404, 'NOT_FOUND', "That service doesn't exist.");
  return s;
}

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
const SERVICE_LABELS = [
  ['name', 'Name'], ['specialty', 'Specialty'], ['durationMin', 'Length'], ['bufferMin', 'Buffer'], ['description', 'Description'],
  ['price', 'Price'], ['taxRateId', 'Tax'], ['deposit', 'Deposit'], ['onlineBooking', 'Online booking'], ['testOnly', 'Test or scan only'], ['isActive', 'Offered'],
];

/** Saves one service from the editor. Returns the labels of what changed. */
export async function updateService({ clinic, user, ip }, id, body) {
  const before = await getService(clinic.id, id);
  const v = await checkService(clinic, body, id);
  const offeredBefore = (await query('SELECT id FROM clinic_users WHERE clinic_id = $1 AND $2 = ANY(service_ids) AND is_practitioner AND status <> \'disabled\'', [clinic.id, id])).rows.map((r) => r.id);
  const changed = SERVICE_LABELS.filter(([k]) => before[k] !== v[k]).map(([, label]) => label);
  if (!sameSet(before.resourceIds, v.resourceIds)) changed.push('Room and equipment');
  // Moving a service to another specialty takes it away from practitioners of the old one.
  const offeredBy = v.practitionerIds ?? (v.specialty === before.specialty ? offeredBefore : []);
  if (!sameSet(offeredBefore, offeredBy)) changed.push('Practitioners');
  if (changed.length) {
    await tx(async (t) => {
      await t.query(
        `UPDATE clinic_services SET name = $3, specialty = $4, duration_min = $5, buffer_min = $6, price = $7, is_active = $8, description = $9,
                tax_rate_id = $10, deposit = $11, online_booking = $12, resource_ids = $13, test_only = $14, updated_at = now()
          WHERE id = $1 AND clinic_id = $2`,
        [id, clinic.id, v.name, v.specialty, v.durationMin, v.bufferMin, v.price, v.isActive, v.description, v.taxRateId, v.deposit, v.onlineBooking, v.resourceIds, v.testOnly],
      );
      if (changed.includes('Practitioners')) await setOfferedBy(t, clinic.id, id, offeredBy);
      await logChange(t, { clinic, user, ip, section: 'Services and prices', changed: `${v.name}: ${changed.join(', ').toLowerCase()}` });
    });
  }
  return { changed, service: await getService(clinic.id, id) };
}

/** Saves the whole price list at once. Field errors come back keyed "<serviceId>.<field>". */
export async function saveServices({ clinic, user, ip }, body) {
  const list = body?.services;
  if (!Array.isArray(list) || list.length > 500) throw validationError({ _: 'Send the list of services' });
  const schema = z.object({ id: z.string().uuid(), ...serviceFields });
  const fields = {};
  const values = [];
  for (const item of list) {
    const r = schema.safeParse(item);
    if (r.success) values.push(r.data);
    else for (const issue of r.error.issues) fields[`${item?.id}.${issue.path.join('.')}`] ??= issue.message;
  }
  if (Object.keys(fields).length) throw validationError(fields);
  const current = Object.fromEntries((await listServices(clinic.id)).map((s) => [s.id, s]));
  const changed = values.filter((v) => {
    const c = current[v.id];
    if (!c) throw new HttpError(404, 'NOT_FOUND', 'A service in the list no longer exists. Reload the page.');
    return c.name !== v.name || c.durationMin !== v.durationMin || c.bufferMin !== v.bufferMin || c.price !== v.price || c.isActive !== v.isActive;
  });
  if (!changed.length) return { changed: [] };
  await tx(async (t) => {
    for (const v of changed) {
      await t.query('UPDATE clinic_services SET name = $3, duration_min = $4, buffer_min = $5, price = $6, is_active = $7 WHERE id = $1 AND clinic_id = $2', [
        v.id, clinic.id, v.name, v.durationMin, v.bufferMin, v.price, v.isActive,
      ]);
    }
    await logChange(t, { clinic, user, ip, section: 'Services and prices', changed: changed.map((v) => v.name).join(', ') });
  });
  return { changed: changed.map((v) => v.name) };
}

// ---------------------------------------------------------------- practitioner schedules
export async function listPractitioners(clinicId) {
  const { rows } = await query(
    `SELECT id, name, role, practitioner_type, status, weekly_schedule FROM clinic_users
      WHERE clinic_id = $1 AND is_practitioner AND status <> 'disabled' ORDER BY role = 'owner' DESC, name`,
    [clinicId],
  );
  return rows.map((u) => ({ id: u.id, name: u.name, practitionerType: u.practitioner_type, status: u.status, schedule: u.weekly_schedule }));
}

/**
 * Someone's weekly hours. A practitioner's are what patients can book (weekly_schedule): inside the opening hours, with
 * rooms. Everyone else's are for attendance only (work_hours), and may start before the clinic opens.
 */
export async function saveSchedule({ clinic, user, ip }, practitionerId, body) {
  const p = (
    await query(`SELECT id, name, is_practitioner, weekly_schedule, work_hours FROM clinic_users WHERE id = $1 AND clinic_id = $2 AND status <> 'disabled'`, [
      practitionerId, clinic.id,
    ])
  ).rows[0];
  if (!p) throw new HttpError(404, 'NOT_FOUND', "That person isn't on this clinic's staff.");
  if (!p.is_practitioner) {
    const { week, fields } = checkWeek(body?.schedule);
    if (!Object.keys(fields).length && !openDays(week)) fields._ = 'Add working hours on at least one day';
    if (Object.keys(fields).length) throw validationError(fields);
    const changed = changedDaysOf(p.work_hours, week).map((d) => DAY_LABEL[d]);
    if (!changed.length) return { changed: [] };
    await tx(async (t) => {
      await t.query('UPDATE clinic_users SET work_hours = $2 WHERE id = $1', [p.id, week]);
      await logChange(t, { clinic, user, ip, section: `Working hours of ${p.name}`, changed: changed.join(', ') });
    });
    return { changed };
  }
  if (!clinic.opening_hours) throw new HttpError(409, 'NO_HOURS', 'Set the clinic’s opening hours first.');
  const { week, fields } = checkWeek(body?.schedule, { withRoom: true });
  checkWithinHours(week, clinic.opening_hours, fields);
  const roomIds = new Set((await query('SELECT id FROM clinic_rooms WHERE clinic_id = $1 AND (is_active OR out_until IS NOT NULL)', [clinic.id])).rows.map((r) => r.id));
  for (const day of DAYS) {
    if (!fields[day] && week[day].some((s) => s.roomId && !roomIds.has(s.roomId))) fields[day] = `${DAY_LABEL[day]}: choose one of the clinic’s rooms`;
  }
  if (!Object.keys(fields).length && !openDays(week)) fields._ = 'Add working hours on at least one day';
  if (Object.keys(fields).length) throw validationError(fields);
  const changedDays = changedDaysOf(p.weekly_schedule, week);
  if (!changedDays.length) return { changed: [] };
  await tx(async (t) => {
    await t.query('UPDATE clinic_users SET weekly_schedule = $2 WHERE id = $1', [p.id, week]);
    await logChange(t, { clinic, user, ip, section: `Schedule of ${p.name}`, changed: changedDays.map((d) => DAY_LABEL[d]).join(', ') });
  });
  return { changed: changedDays.map((d) => DAY_LABEL[d]) };
}

// ---------------------------------------------------------------- the setup checklist
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/**
 * Where the clinic is with its setup, worked out from what is actually saved (so it can't drift).
 * Also keeps clinics.onboarding in step, which the platform admins see.
 */
export async function setupChecklist(clinic) {
  await reopenRooms(clinic.id);
  const { rows: [n] } = await query(
    `SELECT
       (SELECT status FROM clinic_users WHERE clinic_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1) AS owner_status,
       (SELECT count(*)::int FROM clinic_rooms WHERE clinic_id = $1 AND is_active) AS rooms,
       (SELECT count(*)::int FROM clinic_services WHERE clinic_id = $1 AND is_active AND kind = 'regular' AND ${OFFERED()}) AS services,
       (SELECT count(*)::int FROM clinic_services WHERE clinic_id = $1 AND is_active AND kind = 'regular' AND price IS NULL AND ${OFFERED()}) AS unpriced,
       (SELECT count(*)::int FROM clinic_users WHERE clinic_id = $1 AND is_practitioner AND status <> 'disabled') AS practitioners,
       (SELECT count(*)::int FROM clinic_users WHERE clinic_id = $1 AND role <> 'owner' AND status <> 'disabled') AS staff`,
    [clinic.id],
  );
  const days = openDays(clinic.opening_hours);
  const state = {
    invite_accepted: { done: n.owner_status === 'active', detail: 'Password and two-step verification are set.' },
    profile_hours: {
      done: days > 0,
      path: 'setup/hours',
      detail: days ? `Open ${plural(days, 'day')} a week.` : 'Check the address and contact details, then set the opening hours.',
    },
    rooms: {
      done: n.rooms > 0,
      path: 'setup/rooms',
      detail: n.rooms ? `${plural(n.rooms, 'room')} ready for bookings.` : 'Add the rooms or chairs where patients are seen.',
    },
    service_prices: {
      // Prices are optional: the step is done once there are services to book.
      done: n.services > 0,
      path: 'setup/services',
      detail: !n.services
        ? 'Add the services patients can book.'
        : n.unpriced
          ? `${plural(n.services, 'service')} ready; ${n.unpriced} without a price.`
          : `All ${plural(n.services, 'service')} have a price.`,
    },
    schedules: {
      // Until someone saves their own hours they work the clinic's opening hours.
      done: n.practitioners > 0 && days > 0,
      path: 'staff',
      blocked: !days ? 'Set the opening hours first.' : null,
      detail: !n.practitioners
        ? 'No practitioners yet. Invite them from Staff & roles.'
        : `Working hours set for ${plural(n.practitioners, 'practitioner')}.`,
    },
    staff_invited: {
      done: n.staff > 0,
      path: n.staff > 0 ? 'staff' : 'staff/invite',
      detail: n.staff ? `${plural(n.staff, 'person', 'people')} on the team besides the owner.` : 'Invite managers, reception, practitioners and nurses.',
    },
    booking_published: {
      done: !!clinic.onboarding?.booking_published,
      path: 'setup',
      detail: clinic.onboarding?.booking_published ? 'Patients can book online.' : 'Open the booking page so patients can book online.',
    },
  };
  const items = ONBOARDING_ITEMS.map((i) => ({ key: i.key, label: i.label, path: null, blocked: null, soon: false, ...state[i.key] }));

  const flags = Object.fromEntries(items.map((i) => [i.key, i.done]));
  if (ONBOARDING_ITEMS.some((i) => !!clinic.onboarding?.[i.key] !== flags[i.key])) {
    await query('UPDATE clinics SET onboarding = onboarding || $2::jsonb WHERE id = $1', [clinic.id, flags]);
  }
  return { items, done: items.filter((i) => i.done).length, total: items.length };
}
