// Urgent visits (chart 6). Online, "Need to be seen today?": the patient says what the problem is, how bad the pain is
// and whether any danger sign applies (then the emergency number comes first), and books one of today's emergency
// times, or asks the clinic to call back and follows the request on its own page. At the desk, the requests wait on
// Today; each is called back, booked, squeezed in (seeing first who is delayed and by how long), or sent to an
// emergency department. A clinic is not an emergency department: every screen shows the number of its country.
import { z } from 'zod';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { checkPhone } from '../lib/phone.js';
import { addDays, dayKeyOf, localParts, mins, zonedInstant } from '../lib/zonedTime.js';
import { specialtyInfo } from '../catalog.js';
import { WORLD_COUNTRY_BY_CODE } from '../worldCountries.js';
import { assignPractitioner, careChoices, clinicNow, loadBookingData, offering, requireCare, roomsNow, sessionsOn, termsNow, timesOn } from './availability.js';
import { clashes, limitOf, manageScope, mayTouch, whenOf } from './desk.js';
import { queueMessage, sendForAppointment } from './messages.js';
import { notify } from './notifications.js';
import { appointmentChanged, patientArrived, tellPatient } from './notifyEvents.js';
import { whoMay } from './ownScope.js';
import { loadPatient, patientBrief, searchPatients } from './patients.js';
import { settleWaitlist } from './waitlist.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const lockClinic = (t, clinicId) => t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`booking:${clinicId}`]);

export const PROBLEMS = ['Pain', 'Swelling', 'Bleeding', 'Injury', 'Fever or infection', 'Something else'];
export const RED_FLAGS = [
  { key: 'breathing', label: 'Trouble breathing, or swelling that makes it hard to breathe or swallow' },
  { key: 'bleeding', label: 'Heavy bleeding that doesn’t stop' },
  { key: 'chest', label: 'Chest pain, or weakness on one side of the body' },
  { key: 'fainting', label: 'Fainting, confusion or a fit' },
  { key: 'injury', label: 'A serious injury to the head, neck or eyes' },
  { key: 'self_harm', label: 'Thoughts of harming yourself' },
];
const FLAG_LABEL = Object.fromEntries(RED_FLAGS.map((f) => [f.key, f.label]));

// The number to call for an ambulance. 112 also works from mobile phones in most of the world, so it is the default.
const EMERGENCY_NUMBER = {
  US: '911', CA: '911', MX: '911', PH: '911', GB: '999', IE: '999', MY: '999', HK: '999', KE: '999', BD: '999', GH: '112', AU: '000', NZ: '111',
  SG: '995', AE: '998', SA: '997', QA: '999', KW: '112', BH: '999', OM: '9999', LK: '1990', NP: '102', PK: '1122', ZA: '112', NG: '112', JP: '119', KR: '119', CN: '120', TH: '1669', ID: '119', VN: '115', BR: '192',
};
export const emergencyNumberOf = (clinic) => EMERGENCY_NUMBER[clinic.address_country ?? clinic.country] ?? '112';

const emergencyService = async (clinicId) =>
  (await query(`SELECT * FROM clinic_services WHERE clinic_id = $1 AND kind = 'emergency' AND is_active LIMIT 1`, [clinicId])).rows[0] ?? null;

function requireUrgent(clinic) {
  if (!clinic.settings?.emergency?.enabled) throw new HttpError(409, 'NO_URGENT', `${clinic.display_name} doesn’t take urgent requests online. Call ${clinic.phone}.`);
}

// ---------------------------------------------------------------- the patient's side
/** GET /portal/c/:slug/urgent: the questions, the emergency number and what is still free today. */
export async function urgentInfo(clinic) {
  requireUrgent(clinic);
  const today = clinicNow(clinic).date;
  const service = await emergencyService(clinic.id);
  const data = await loadBookingData(clinic, today, today);
  const care = careChoices(data, service);
  const free = (key) => (service?.online_booking ? timesOn(data, { ...service, care: key }, today).times.filter((t) => t.free).map((t) => t.time) : []);
  return {
    emergencyNumber: emergencyNumberOf(clinic), problems: PROBLEMS, flags: RED_FLAGS, today, serviceId: service?.id ?? null,
    // The kind of care needed, with the times of each; none to choose: `times`.
    care: care.map((k) => ({ ...k, times: free(k.key) })), times: care.length ? [] : free(null),
    durationMin: service?.duration_min ?? null, price: service?.price == null ? null : Number(service.price),
    callback: callbackLabel(clinic, await callbackDue(clinic)),
  };
}

/** When the clinic calls back by: its call-back time from now, or from when it next opens. */
async function callbackDue(clinic, now = Date.now()) {
  const wait = (clinic.settings?.emergency?.callbackMinutes ?? 30) * 60_000;
  const p = clinicNow(clinic);
  const data = await loadBookingData(clinic, p.date, addDays(p.date, 7));
  if (!clinic.opening_hours) return new Date(now + wait);
  for (let i = 0; i <= 7; i++) {
    const date = addDays(p.date, i);
    const h = data.holidays.get(date);
    if (h && !h.open_from) continue;
    const open = h ? [{ from: h.open_from, to: h.open_to }] : clinic.opening_hours[dayKeyOf(date)] ?? [];
    for (const s of [...open].sort((a, b) => mins(a.from) - mins(b.from))) {
      const from = zonedInstant(date, s.from, data.tz).getTime();
      const to = zonedInstant(date, s.to, data.tz).getTime();
      if (now < to) return new Date(Math.max(now, from) + wait);
    }
  }
  return new Date(now + wait);
}

const callbackLabel = (clinic, at) => {
  const w = whenOf(clinic, at);
  const today = clinicNow(clinic).date;
  return w.date === today ? `by ${w.time} today` : `by ${w.time} on ${w.label.split(',')[0]}`;
};

const requestSchema = z.object({
  problem: z.enum(PROBLEMS, { error: 'Choose what the problem is' }),
  care: z.string().max(60).default(''),
  description: z.string().trim().max(500, 'Use at most 500 characters').default(''),
  pain: z.number({ error: 'Choose how bad the pain is' }).int().min(0).max(10),
  flags: z.array(z.enum(RED_FLAGS.map((f) => f.key))).default([]),
  name: z.string({ error: 'Enter your name' }).trim().min(2, 'Enter your name').max(80, 'Use at most 80 characters'),
  mobile: z.string({ error: 'Enter your mobile number' }).trim().min(4, 'Enter your mobile number').max(30),
});

/** POST /portal/c/:slug/urgent: asks the clinic to call back. Returns the token of the request's own page. */
export async function requestCallback(clinic, account, body, ip) {
  requireUrgent(clinic);
  const v = parse(requestSchema, body ?? {});
  const country = WORLD_COUNTRY_BY_CODE[clinic.address_country ?? clinic.country];
  const checked = checkPhone(v.mobile.startsWith('+') ? v.mobile : `${country?.dialCode ?? '+91'} ${v.mobile.replace(/^0+/, '')}`, {});
  if (checked.error) throw validationError({ mobile: checked.error });
  const open = (await query(
    `SELECT due_at FROM urgent_requests WHERE clinic_id = $1 AND mobile = $2 AND status = 'waiting' AND created_at > now() - interval '1 day' ORDER BY created_at DESC LIMIT 1`,
    [clinic.id, checked.phone],
  )).rows[0];
  if (open) throw new HttpError(409, 'ALREADY_ASKED', `The clinic already has your request and will call ${callbackLabel(clinic, open.due_at)}. If you can’t wait, call ${clinic.phone}.`);
  const today = clinicNow(clinic).date;
  const kinds = careChoices(await loadBookingData(clinic, today, today), await emergencyService(clinic.id));
  const care = kinds.find((k) => k.key === v.care)?.key ?? null;
  if (kinds.length && !care) throw validationError({ care: 'Choose the kind of care you need' });
  const token = randomToken(24);
  const due = await callbackDue(clinic);
  await tx(async (t) => {
    // Asked for someone else ("Your name" can be changed): matched to that person on the account, or left for the desk to find.
    const self = account
      ? (await t.query(`SELECT id FROM patients WHERE account_id = $1 AND removed_at IS NULL AND lower(btrim(name)) = lower($2) ORDER BY relation <> 'self' LIMIT 1`, [account.id, v.name])).rows[0]?.id
      : null;
    const id = (await t.query(
      `INSERT INTO urgent_requests (clinic_id, token_hash, account_id, patient_id, name, mobile, problem, description, pain, red_flags, due_at, care_specialty)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [clinic.id, sha256(token), account?.id ?? null, self ?? null, v.name, checked.phone, v.problem, v.description, v.pain, v.flags, due, care],
    )).rows[0].id;
    await audit({ actorType: account ? 'patient' : 'system', actorId: account?.id ?? null, action: 'urgent.requested', clinicId: clinic.id, targetType: 'urgent_request', targetId: id, ip, meta: { pain: v.pain, flags: v.flags.length } }, t);
    await notify(t, clinic.id, await whoMay(t, clinic.id, 'appointments.manage'), {
      kind: 'urgent', title: `Urgent: ${v.name} asked for a call back`, body: `Call ${callbackLabel(clinic, due)}. Pain ${v.pain} of 10${v.flags.length ? ', with danger signs' : ''}.`, path: `urgent?request=${id}`,
    });
  });
  return { token };
}

/** GET /portal/urgent/:token: where the request is. */
export async function requestStatus(token) {
  const r = (await query(
    `SELECT r.*, a.starts_at, a.status AS appt_status, coalesce(u.display_name, u.name) AS practitioner FROM urgent_requests r
       LEFT JOIN appointments a ON a.id = r.appointment_id LEFT JOIN clinic_users u ON u.id = a.practitioner_id
      WHERE r.token_hash = $1 AND r.created_at > now() - interval '7 days'`,
    [sha256(String(token))],
  )).rows[0];
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'That request couldn’t be found. Call the clinic instead.');
  const clinic = (await query('SELECT * FROM clinics WHERE id = $1', [r.clinic_id])).rows[0];
  const booked = r.status === 'booked' && r.starts_at && r.appt_status !== 'cancelled';
  return {
    status: r.status, problem: r.problem, pain: r.pain, mobile: r.mobile, askedAt: whenOf(clinic, r.created_at).label,
    callBy: r.status === 'waiting' ? callbackLabel(clinic, r.due_at) : null, late: r.status === 'waiting' && new Date(r.due_at) < new Date(),
    booking: booked ? { when: whenOf(clinic, r.starts_at).label, practitioner: r.practitioner } : null,
    emergencyNumber: emergencyNumberOf(clinic),
    clinic: { slug: clinic.slug, name: clinic.display_name, phone: clinic.phone, country: clinic.address_country ?? clinic.country },
  };
}

// ---------------------------------------------------------------- the desk's side
const rowOf = (clinic, r) => ({
  id: r.id, name: r.name, mobile: r.mobile, care: r.care_specialty, careLabel: r.care_specialty ? specialtyInfo(r.care_specialty).label : null, problem: r.problem, description: r.description, pain: r.pain,
  flags: r.red_flags.map((k) => FLAG_LABEL[k] ?? k), status: r.status, patientId: r.patient_id,
  waitingMin: Math.max(0, Math.floor((Date.now() - new Date(r.created_at)) / 60_000)),
  callBy: callbackLabel(clinic, r.due_at), overdue: r.status === 'waiting' && new Date(r.due_at) < new Date(),
  calledAt: r.called_at ? whenOf(clinic, r.called_at).time : null, outcome: r.outcome ?? '', handledBy: r.handled_by_name ?? null,
});

/** The open requests for Today: danger signs first, then the longest waiting. */
export async function openRequests(clinic) {
  const { rows } = await query(
    `SELECT * FROM urgent_requests WHERE clinic_id = $1 AND status IN ('waiting', 'called') AND created_at > now() - CASE WHEN status = 'waiting' THEN interval '30 days' ELSE interval '3 days' END
      ORDER BY status = 'called', cardinality(red_flags) = 0, created_at LIMIT 50`,
    [clinic.id],
  );
  return rows.map((r) => rowOf(clinic, r));
}

const maySqueeze = (user) => user.permissions?.['appointments.urgent'] === true;

/** GET /urgent?request=&patient=: what the urgent page needs, for a request or for an emergency walk-in at the desk. */
export async function urgentDesk(clinic, user, { request, patient } = {}) {
  const limit = await limitOf(user, manageScope(user));
  let r = null;
  if (request) {
    r = isUuid(request) ? (await query('SELECT r.*, u.name AS handled_by_name FROM urgent_requests r LEFT JOIN clinic_users u ON u.id = r.handled_by WHERE r.id = $1 AND r.clinic_id = $2', [request, clinic.id])).rows[0] : null;
    if (!r) throw new HttpError(404, 'NOT_FOUND', 'That request couldn’t be found.');
  }
  const now = clinicNow(clinic);
  const service = await emergencyService(clinic.id);
  const data = await loadBookingData(clinic, now.date, now.date, undefined, { desk: true });
  data.practitioners = data.practitioners.filter((p) => mayTouch(limit, p.id));
  const who = data.practitioners;
  const care = careChoices(data, service);
  const free = (key) => (service ? timesOn(data, { ...service, care: key }, now.date, { notice: 0 }).times.filter((t) => t.free).map((t) => t.time) : []);
  // The patient: chosen, from the account, or those with the same mobile number.
  let chosen = null;
  const id = isUuid(patient) ? patient : r?.patient_id;
  if (id) chosen = await patientBrief(clinic, user, id).catch(() => null);
  const matches = r && !chosen ? (await searchPatients(clinic, user, r.mobile.replace(/\D/g, '').slice(-10)).catch(() => [])) : [];
  return {
    request: r ? rowOf(clinic, r) : null,
    patient: chosen, matches,
    emergencyNumber: emergencyNumberOf(clinic),
    now: localParts(Date.now(), clinic.timezone || 'UTC').time,
    care: care.map((k) => ({ ...k, slots: free(k.key) })), slots: care.length ? [] : free(null),
    services: (await query(`SELECT id, name, duration_min, kind FROM clinic_services WHERE clinic_id = $1 AND is_active AND kind <> 'other' ORDER BY kind <> 'emergency', lower(name)`, [clinic.id])).rows
      .map((s) => ({ id: s.id, name: s.name, durationMin: s.duration_min, kind: s.kind })),
    practitioners: who.map((p) => ({ id: p.id, name: p.display_name || p.name, serviceIds: p.service_ids ?? [], specialties: p.specialties ?? [], working: sessionsOn(data, p, now.date).length > 0 })),
    canSqueeze: maySqueeze(user),
    canRegister: user.permissions?.['patients.edit'] === true,
  };
}

/** Visits an urgent one from `start` to `until` pushes back: each waits for the one before it to finish. */
async function delaysOf(clinic, practitionerId, start, until, db = { query }) {
  const end = zonedInstant(addDays(localParts(start, clinic.timezone || 'UTC').date, 1), '00:00', clinic.timezone || 'UTC');
  const { rows } = await db.query(
    `SELECT a.id, a.ref, a.starts_at, a.busy_until, a.status, p.name AS patient, coalesce(a.service_label, s.name) AS service
       FROM appointments a JOIN clinic_services s ON s.id = a.service_id LEFT JOIN patients p ON p.id = a.patient_id
      WHERE a.clinic_id = $1 AND a.practitioner_id = $2 AND a.status IN ('confirmed', 'arrived') AND a.busy_until > $3 AND a.starts_at < $4 ORDER BY a.starts_at`,
    [clinic.id, practitionerId, new Date(start), end],
  );
  const out = [];
  let free = until;
  for (const a of rows) {
    const from = new Date(a.starts_at).getTime();
    const begins = Math.max(from, free);
    const minutes = Math.ceil((begins - from) / 60_000);
    if (minutes <= 0) break;
    out.push({
      id: a.id, ref: a.ref, patient: a.patient ?? 'Patient', service: a.service, time: whenOf(clinic, a.starts_at).time, here: a.status === 'arrived',
      minutes, newTime: whenOf(clinic, begins).time,
    });
    free = begins + (new Date(a.busy_until).getTime() - from);
  }
  return out;
}

async function squeezeOf(clinic, user, body) {
  const limit = await limitOf(user, manageScope(user));
  if (!maySqueeze(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include squeezing in urgent visits. Ask a manager.');
  const now = clinicNow(clinic);
  const data = await loadBookingData(clinic, now.date, now.date, undefined, { desk: true });
  const fields = {};
  const p = data.practitioners.find((x) => x.id === body?.practitionerId && mayTouch(limit, x.id));
  if (!p) fields.practitionerId = 'Choose who sees the patient';
  const service = isUuid(body?.serviceId) ? (await query(`SELECT * FROM clinic_services WHERE id = $1 AND clinic_id = $2 AND is_active`, [body.serviceId, clinic.id])).rows[0] : null;
  if (!service) fields.serviceId = 'Choose the service';
  const tz = clinic.timezone || 'UTC';
  let start = Math.floor(Date.now() / 60_000) * 60_000;
  if (body?.time) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time)) fields.time = 'Enter a time like 15:30';
    else {
      const at = zonedInstant(now.date, body.time, tz).getTime();
      if (at < start - 5 * 60_000) fields.time = 'Choose a time from now on';
      else start = Math.max(at, start);
    }
  }
  if (Object.keys(fields).length) throw validationError(fields);
  return { data, p, service, start, ends: start + service.duration_min * 60_000, until: start + (service.duration_min + service.buffer_min) * 60_000, date: now.date };
}

/** GET /urgent/delays: who would wait longer, and how long. Nothing is booked. */
export async function squeezePreview(clinic, user, q) {
  const s = await squeezeOf(clinic, user, q);
  return { from: whenOf(clinic, s.start).time, to: whenOf(clinic, s.ends).time, delays: await delaysOf(clinic, s.p.id, s.start, s.until) };
}

const openRequest = async (t, clinic, id) => {
  const r = isUuid(id) ? (await t.query('SELECT * FROM urgent_requests WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id])).rows[0] : null;
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'That request couldn’t be found.');
  if (!['waiting', 'called'].includes(r.status)) throw new HttpError(409, 'HANDLED', 'Someone already handled this request.');
  return r;
};

/**
 * POST /urgent/book { requestId?, patientId, mode: 'slot' | 'squeeze', time, care, practitionerId, serviceId, here, tell, note }
 * slot: one of today's emergency times. squeeze: now or at a time today, on top of what is booked; the patients it
 * delays are told, and the audit trail keeps who did it and who was delayed.
 */
export async function bookUrgent({ clinic, user, ip }, body) {
  const limit = await limitOf(user, manageScope(user));
  if (!isUuid(body?.patientId)) throw validationError({ patientId: 'Choose the patient, or register them first' });
  const patient = await loadPatient(clinic, user, body.patientId);
  const note = String(body?.note ?? '').trim().slice(0, 300) || null;
  const squeeze = body?.mode === 'squeeze';
  const here = squeeze && body?.here === true;
  const out = await tx(async (t) => {
    await lockClinic(t, clinic.id);
    const request = body?.requestId ? await openRequest(t, clinic, body.requestId) : null;
    let x;
    let overlap = false;
    let delays = [];
    if (squeeze) {
      const s = await squeezeOf(clinic, user, body);
      const resources = roomsNow(s.data, s.date, s.start, s.until, s.service, s.p);
      overlap = clashes(s.data, s.p.id, resources, s.start, s.until);
      delays = await delaysOf(clinic, s.p.id, s.start, s.until, t);
      x = { service: s.service, practitionerId: s.p.id, practitioner: s.p.display_name || s.p.name, start: s.start, resources, tell: body?.tell !== false };
    } else {
      const found = await emergencyService(clinic.id);
      if (!found) throw new HttpError(409, 'NO_URGENT', 'Emergency booking is turned off in Booking rules.');
      const service = { ...found, care: String(body?.care || request?.care_specialty || '') || null };
      const date = clinicNow(clinic).date;
      const data = await loadBookingData(clinic, date, date, t, { desk: true });
      data.practitioners = data.practitioners.filter((p) => mayTouch(limit, p.id));
      requireCare(data, service);
      const entry = timesOn(data, service, date, { notice: 0 }).times.find((e) => e.time === body?.time);
      const who = entry?.free ? entry.who : [];
      if (!who.length) throw new HttpError(409, 'TAKEN', 'That emergency time isn’t free any more. Choose another.');
      const practitionerId = assignPractitioner(data, date, { ...entry, who });
      const p = offering(data, service).find((y) => y.id === practitionerId);
      x = { service, practitionerId, practitioner: p.display_name || p.name, start: zonedInstant(date, entry.time, data.tz).getTime(), resources: entry.resources[practitionerId] ?? [] };
    }
    const ends = new Date(x.start + x.service.duration_min * 60_000);
    // The danger signs come first: the practitioner must not miss them.
    const signs = (request?.red_flags ?? []).map((k) => FLAG_LABEL[k] ?? k);
    const reason = request ? [signs.length && `Danger signs: ${signs.join('; ')}`, request.problem, `pain ${request.pain}/10`, request.description].filter(Boolean).join(' · ').slice(0, 1000) : note;
    const a = (await t.query(
      `INSERT INTO appointments (clinic_id, account_id, patient_id, service_id, practitioner_id, chose_practitioner, starts_at, ends_at, busy_until, resource_ids, status,
                                 confirmed_at, arrived_at, price, deposit, source, booked_by, desk_note, reason, terms, overlap_ok, urgent, care_specialty)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), $12, $13, 0, $14, $15, $16, $17, $18, $19, true, $20) RETURNING *`,
      [
        clinic.id, patient.account_id ?? null, patient.id, x.service.id, x.practitionerId, squeeze, new Date(x.start), ends, new Date(ends.getTime() + x.service.buffer_min * 60_000),
        // At the desk the note is what the problem is; with a request it is the desk's own remark next to the patient's words.
        x.resources, here ? 'arrived' : 'confirmed', here ? new Date() : null, x.service.price, here ? 'walk_in' : 'desk', user.id, request ? note : null, reason,
        JSON.stringify(termsNow(clinic)), overlap, x.service.care ?? null,
      ],
    )).rows[0];
    await settleWaitlist(t, a);
    await t.query('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [clinic.id, patient.id]);
    if (request) {
      await t.query(`UPDATE urgent_requests SET status = 'booked', handled_at = now(), handled_by = $2, appointment_id = $3, patient_id = $4, called_at = coalesce(called_at, now()), called_by = coalesce(called_by, $2) WHERE id = $1`, [
        request.id, user.id, a.id, patient.id,
      ]);
    }
    if (here) await patientArrived(t, a.id, { actorId: user.id, walkIn: true });
    else {
      await queueMessage(t, clinic.id, 'booking_confirmed', { appointmentId: a.id });
      await appointmentChanged(t, a.id, 'booked', { actorId: user.id });
      await tellPatient(t, a.id, 'booked');
    }
    // Those not in the clinic yet get a message; those in the waiting room are told by the desk.
    const told = x.tell ? delays.filter((d) => !d.here && d.minutes >= 5) : [];
    for (const d of told) {
      await queueMessage(t, clinic.id, 'running_late', { appointmentId: d.id, vars: { minutes: String(d.minutes), new_time: d.newTime, reason: ' because of an urgent visit' } });
      await tellPatient(t, d.id, 'late', { minutes: d.minutes, newTime: d.newTime });
    }
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: squeeze ? 'appointment.squeezed_in' : 'appointment.booked', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip,
      meta: {
        ref: a.ref, patient: patient.patient_no, service: x.service.name, when: whenOf(clinic, a.starts_at).label, visits: 1, urgent: true,
        ...(squeeze ? { delayed: delays.map((d) => `${d.ref} +${d.minutes} min`), told: told.length } : {}),
      },
    }, t);
    return { a, told, delays, practitioner: x.practitioner };
  });
  const sent = here ? [] : (await sendForAppointment(clinic, 'booking_confirmed', out.a.id)).sent;
  let told = 0;
  for (const d of out.told) if ((await sendForAppointment(clinic, 'running_late', d.id)).sent.length) told++;
  return { appointment: { id: out.a.id, ref: out.a.ref, when: whenOf(clinic, out.a.starts_at).label, practitioner: out.practitioner }, sent, delayed: out.delays, told };
}

const HANDLE = {
  called: { action: 'urgent.called' },
  emergency: { action: 'urgent.sent_to_emergency', reason: 'Write why they were sent to an emergency department' },
  closed: { action: 'urgent.closed', reason: 'Write what was agreed' },
};
/** POST /urgent-requests/:id { action: 'called' | 'emergency' | 'closed', reason } */
export async function handleRequest({ clinic, user, ip }, id, body) {
  manageScope(user);
  const act = HANDLE[body?.action];
  if (!act) throw validationError({ action: 'Choose what was done' });
  const reason = String(body?.reason ?? '').trim();
  if (act.reason && reason.length < 3) throw validationError({ reason: act.reason });
  if (reason.length > 300) throw validationError({ reason: 'Use at most 300 characters' });
  return tx(async (t) => {
    const r = await openRequest(t, clinic, id);
    if (body.action === 'called') await t.query(`UPDATE urgent_requests SET status = 'called', called_at = now(), called_by = $2 WHERE id = $1`, [r.id, user.id]);
    else {
      await t.query(`UPDATE urgent_requests SET status = $2, handled_at = now(), handled_by = $3, outcome = $4, called_at = coalesce(called_at, now()), called_by = coalesce(called_by, $3) WHERE id = $1`, [r.id, body.action, user.id, reason]);
    }
    await audit({ actorType: 'clinic_user', actorId: user.id, action: act.action, clinicId: clinic.id, targetType: r.patient_id ? 'patient' : 'urgent_request', targetId: r.patient_id ?? r.id, ip, meta: { name: r.name, ...(reason ? { reason } : {}) } }, t);
    return { ok: true, status: body.action };
  });
}

