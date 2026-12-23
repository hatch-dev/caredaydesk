// Emergency booking (its own weekly times, kept from regular bookings), several services in one visit, and
// "Others", last in the list, where the patient writes the service they want.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, freeTime, hold, makeBookable, publish, removePatients, signInPatient } from '../support/portal.js';
import { q } from '../support/db.js';

freshApiServerPerFile();

const C = { name: 'QA Emergency Dental', slug: 'qa-e2e-emergency', ownerEmail: 'qa-emergency-owner@example.test' };
const MOBILES = ['+91 98450 70001', '+91 98450 70002', '+91 98450 70003'];
const at = (path) => `/api/clinic/${C.slug}${path}`;
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const details = (extra = {}) => ({ agree: true, details: { name: 'Meena Rao', dateOfBirth: '1988-02-11', gender: 'Female' }, ...extra });
let c;
let svc;

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
  await publish(c);
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
});

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}
const timesOf = async (client, ids, date) => (await client.get(P(`/c/${C.slug}/services/${ids}/times?practitioner=any&date=${date}`))).json.times;

test('emergency booking: its own times, kept from regular bookings, no notice, and the patient says what is wrong', async ({ newClient }) => {
  const desk = await owner(newClient);
  let res = await desk.get(at('/special-bookings'));
  expect(res.json).toMatchObject({ emergency: { enabled: false, windows: [] }, other: { enabled: false } });

  // Checked: times are needed, with days, an end after the start, and room for a visit.
  const put = (emergency, other = { enabled: false }) => desk.put(at('/special-bookings'), { emergency, other });
  res = await put({ enabled: true, durationMin: 30, windows: [] });
  expect(res.status).toBe(422);
  expect(res.json.error.fields['emergency.windows']).toBe('Add the times kept for emergencies');
  res = await put({ enabled: true, durationMin: 30, windows: [{ days: [], from: '13:00', to: '14:00' }, { days: ['mon'], from: '14:00', to: '13:00' }, { days: ['mon'], from: '13:00', to: '13:15' }] });
  expect(res.json.error.fields).toEqual({
    'emergency.windows.0': 'Choose the days',
    'emergency.windows.1': 'The end must be after the start',
    'emergency.windows.2': 'Make it at least 30 minutes, the length of an emergency visit',
  });

  res = await put({ enabled: true, durationMin: 30, price: 800, windows: [{ days: ALL, from: '13:00', to: '14:00' }] });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  expect(res.json).toMatchObject({ changed: ['Emergency booking'], emergency: { enabled: true, durationMin: 30, price: 800, times: 'Every day 13:00–14:00' } });
  // Not one of the clinic's services in setup.
  expect((await desk.get(at('/services'))).json.services.map((s) => s.name)).not.toContain('Emergency visit');

  const patient = await newClient();
  const list = (await patient.get(P(`/c/${C.slug}/services`))).json.services;
  const emergency = list.find((s) => s.kind === 'emergency');
  expect(emergency).toMatchObject({ name: 'Emergency visit', durationMin: 30, price: 800, deposit: 0, online: true, times: 'Every day 13:00–14:00' });
  expect(list.filter((s) => s.kind === 'regular').length).toBe(svc.services.length);

  // A day after tomorrow: regular times stay out of 13:00–14:00, emergency ones stay in it.
  const { date } = await freeTime(patient, C.slug, svc.plain.id);
  const plainMin = svc.plain.duration_min;
  const regular = (await timesOf(patient, svc.plain.id, date)).filter((t) => t.free);
  expect(regular.length).toBeGreaterThan(0);
  for (const t of regular) expect(mins(t.time) + plainMin <= 13 * 60 || mins(t.time) >= 14 * 60, t.time).toBe(true);
  expect(regular.some((t) => t.time === '14:00')).toBe(true);
  expect((await timesOf(patient, emergency.id, date)).map((t) => t.time)).toEqual(['13:00', '13:30']);
  // Regular bookings can't be held in it either.
  const inside = await patient.post(P(`/c/${C.slug}/holds`), { serviceId: svc.plain.id, practitionerId: 'any', date, time: '13:00' });
  expect(inside.status).toBe(409);

  // Booked: the reason is required; no deposit, so it's confirmed at once.
  await signInPatient(patient, '98450 70002');
  const h = await hold(patient, C.slug, { serviceId: emergency.id, practitionerId: 'any', date, time: '13:00' });
  expect(h.hold).toMatchObject({ kind: 'emergency', service: 'Emergency visit', durationMin: 30, deposit: 0, price: 800 });
  res = await patient.post(P(`/holds/${h.hold.id}/details`), details(), { headers: h.headers });
  expect(res.json.error.fields).toEqual({ reason: 'Tell the clinic what the emergency is' });
  res = await patient.post(P(`/holds/${h.hold.id}/details`), details({ reason: 'Broken tooth, bleeding' }), { headers: h.headers });
  expect(res.json.next, JSON.stringify(res.json)).toBe('confirmed');
  expect((await timesOf(patient, emergency.id, date)).find((t) => t.time === '13:00').free).toBe(false);
  // The desk sees what it's for.
  expect((await desk.get(at(`/appointments/${h.hold.id}`))).json.appointment).toMatchObject({ service: 'Emergency visit', reason: 'Broken tooth, bleeding' });

  // Off again: the emergency visit is gone and regular bookings may use those times.
  res = await put({ enabled: false, durationMin: 30, price: 800, windows: [{ days: ALL, from: '13:00', to: '14:00' }] });
  expect(res.json.changed).toEqual(['Emergency booking']);
  expect((await patient.get(P(`/c/${C.slug}/services`))).json.services.some((s) => s.kind === 'emergency')).toBe(false);
  expect((await patient.get(P(`/c/${C.slug}/services/${emergency.id}/times?practitioner=any&date=${date}`))).status).toBe(404);
  const later = (await timesOf(patient, svc.plain.id, date)).filter((t) => t.free).map((t) => mins(t.time));
  expect(later.some((m) => m + plainMin > 13 * 60 && m < 14 * 60)).toBe(true);
});

test('several services in one visit, and "Others"', async ({ newClient }) => {
  const desk = await owner(newClient);
  const res = await desk.put(at('/special-bookings'), { emergency: { enabled: false }, other: { enabled: true, durationMin: 20, price: 300 } });
  expect(res.json.changed).toContain('Others');
  const patient = await newClient();
  const list = (await patient.get(P(`/c/${C.slug}/services`))).json.services;
  const other = list.find((s) => s.kind === 'other');
  expect(other).toMatchObject({ name: 'Others', durationMin: 20, price: 300, deposit: 0 });

  // Two services: one practitioner who does both, the times and prices added up, both deposits.
  const [a, b] = [svc.plain, svc.withDeposit];
  const ids = `${a.id},${b.id}`;
  const both = (await patient.get(P(`/c/${C.slug}/services/${ids}/practitioners`))).json;
  expect(both.service).toMatchObject({ ids: [a.id, b.id], name: `${a.name} + ${b.name}`, durationMin: a.duration_min + b.duration_min, price: 5000, deposit: 300 });
  expect(both.practitioners.map((p) => p.name)).toEqual(['Dr. QA Owner']);
  expect((await patient.get(P(`/c/${C.slug}/services/${a.id},${a.id}/practitioners`))).status).toBe(404);
  expect((await patient.get(P(`/c/${C.slug}/services/${a.id},${other.id}/practitioners`))).json.error.code).toBe('NOT_COMBINED');

  await signInPatient(patient, '98450 70001');
  const slot = await freeTime(patient, C.slug, ids);
  const h = await hold(patient, C.slug, { serviceId: ids, practitionerId: 'any', ...slot });
  expect(h.hold).toMatchObject({ kind: 'regular', service: `${a.name} + ${b.name}`, durationMin: a.duration_min + b.duration_min, price: 5000, deposit: 300 });
  const row = await one('SELECT service_id, extra_service_ids, service_label, ends_at - starts_at AS len FROM appointments WHERE id = $1', [h.hold.id]);
  expect(row).toMatchObject({ service_id: a.id, extra_service_ids: [b.id], service_label: `${a.name} + ${b.name}` });
  // The waiting list is for one service at a time.
  expect((await patient.post(P(`/c/${C.slug}/waitlist`), { serviceId: ids, practitionerId: 'any' })).json.error.code).toBe('NO_WAITLIST');

  // Nobody does both: no one to book.
  await q('UPDATE clinic_users SET service_ids = array_remove(service_ids, $2) WHERE id = $1', [c.ownerId, b.id]);
  expect((await patient.get(P(`/c/${C.slug}/services/${ids}/practitioners`))).json.practitioners).toEqual([]);
  await q('UPDATE clinic_users SET service_ids = service_ids || $2::uuid WHERE id = $1', [c.ownerId, b.id]);

  // Others: the service the patient wrote on the list comes with the hold, and can't be left out.
  const slot2 = await freeTime(patient, C.slug, other.id, { n: 3 });
  const h2 = await hold(patient, C.slug, { serviceId: other.id, practitionerId: 'any', ...slot2, reason: 'Braces consultation' });
  expect(h2.hold).toMatchObject({ kind: 'other', service: 'Others', reason: 'Braces consultation' });
  let r = await patient.post(P(`/holds/${h2.hold.id}/details`), details({ reason: ' ' }), { headers: h2.headers });
  expect(r.json.error.fields).toEqual({ reason: 'Write the service you need' });
  r = await patient.post(P(`/holds/${h2.hold.id}/details`), details({ reason: 'Braces consultation' }), { headers: h2.headers });
  expect(r.json.next).toBe('confirmed');
  expect((await desk.get(at(`/appointments/${h2.hold.id}`))).json.appointment).toMatchObject({ service: 'Others', reason: 'Braces consultation' });
});

test('emergency times count as working time on days the practitioner works, even in a lunch break', async ({ newClient }) => {
  const desk = await owner(newClient);
  // Mornings and evenings with a break from 13:00 to 17:00, and Sundays off.
  const week = Object.fromEntries(ALL.map((d) => [d, d === 'sun' ? [] : [{ from: '09:00', to: '13:00' }, { from: '17:00', to: '20:00' }]]));
  const regularIds = (await q(`SELECT id FROM clinic_services WHERE clinic_id = $1 AND kind = 'regular'`, [c.clinicId])).map((r) => r.id);
  const [ravi] = await q(
    `INSERT INTO clinic_users (clinic_id, name, display_name, email, role, is_practitioner, status, show_online, weekly_schedule, service_ids, specialty, specialties)
     VALUES ($1, 'Ravi Lunch', 'Dr. Ravi Lunch', 'qa-emergency-ravi@example.test', 'practitioner', true, 'active', true, $2, $3, 'dental', '{dental}') RETURNING id`,
    [c.clinicId, JSON.stringify(week), regularIds],
  );
  try {
    const res = await desk.put(at('/special-bookings'), {
      emergency: { enabled: true, durationMin: 30, windows: [{ days: ALL, from: '13:00', to: '14:00' }], practitionerIds: [ravi.id] },
      other: { enabled: false },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const patient = await newClient();
    const emergency = (await patient.get(P(`/c/${C.slug}/services`))).json.services.find((s) => s.kind === 'emergency');
    // The soonest emergency time is in his break; both half-hours of the window are offered on a day he works.
    const { date } = await freeTime(patient, C.slug, emergency.id);
    const day = new Date(`${date}T12:00:00Z`).getUTCDay();
    expect(day).not.toBe(0);
    expect((await timesOf(patient, emergency.id, date)).map((t) => [t.time, t.free])).toEqual([['13:00', true], ['13:30', true]]);
    // Not on his day off.
    const sunday = new Date(`${date}T12:00:00Z`);
    sunday.setUTCDate(sunday.getUTCDate() + ((7 - day) % 7));
    expect(await timesOf(patient, emergency.id, sunday.toISOString().slice(0, 10))).toEqual([]);
    // And it can be held.
    await signInPatient(patient, '98450 70003');
    const h = await hold(patient, C.slug, { serviceId: emergency.id, practitionerId: 'any', date, time: '13:30' });
    expect(h.hold).toMatchObject({ kind: 'emergency' });
    expect((await one('SELECT practitioner_id FROM appointments WHERE id = $1', [h.hold.id])).practitioner_id).toBe(ravi.id);
    await q('DELETE FROM appointments WHERE id = $1', [h.hold.id]);
  } finally {
    await q('DELETE FROM appointments WHERE practitioner_id = $1', [ravi.id]);
    await q('DELETE FROM clinic_users WHERE id = $1', [ravi.id]);
  }
});

test('the owner chooses who takes emergency visits; with everyone ticked, new practitioners join in', async ({ newClient }) => {
  const desk = await owner(newClient);
  const week = Object.fromEntries(ALL.map((d) => [d, [{ from: '09:00', to: '18:00' }]]));
  const regularIds = (await q(`SELECT id FROM clinic_services WHERE clinic_id = $1 AND kind = 'regular'`, [c.clinicId])).map((r) => r.id);
  const [neha] = await q(
    `INSERT INTO clinic_users (clinic_id, name, display_name, email, role, is_practitioner, status, show_online, weekly_schedule, service_ids, specialty, specialties)
     VALUES ($1, 'Neha Kulkarni', 'Dr. Neha Kulkarni', 'qa-emergency-neha@example.test', 'practitioner', true, 'active', true, $2, $3, 'dental', '{dental}') RETURNING id`,
    [c.clinicId, JSON.stringify(week), regularIds],
  );
  try {
    const put = (practitionerIds) => desk.put(at('/special-bookings'), {
      emergency: { enabled: true, durationMin: 30, price: 800, windows: [{ days: ALL, from: '13:00', to: '14:00' }], ...(practitionerIds ? { practitionerIds } : {}) },
      other: { enabled: true, durationMin: 20, price: 300 },
    });
    let res = await put();
    expect(res.json.emergency.practitionerIds.sort()).toEqual([c.ownerId, neha.id].sort());
    expect(res.json.practitioners.map((p) => p.name)).toEqual(['Dr. QA Owner', 'Dr. Neha Kulkarni']);
    expect((await put([])).json.error.fields).toEqual({ 'emergency.practitionerIds': 'Choose who takes emergency visits' });

    // Only Dr. Neha: the emergency visit is hers alone; regular services keep both.
    res = await put([neha.id]);
    expect(res.json).toMatchObject({ changed: ['Emergency booking'], emergency: { practitionerIds: [neha.id] } });
    const patient = await newClient();
    const emergency = (await patient.get(P(`/c/${C.slug}/services`))).json.services.find((s) => s.kind === 'emergency');
    expect(emergency.practitioners).toBe(1);
    expect((await patient.get(P(`/c/${C.slug}/services/${emergency.id}/practitioners`))).json.practitioners.map((p) => p.name)).toEqual(['Dr. Neha Kulkarni']);
    expect((await patient.get(P(`/c/${C.slug}/services/${svc.plain.id}/practitioners`))).json.practitioners).toHaveLength(2);
    // The desk books emergencies with her only.
    const { date } = await freeTime(patient, C.slug, emergency.id);
    const deskTimes = await desk.get(at(`/desk/times?serviceId=${emergency.id}&practitionerId=${c.ownerId}&date=${date}`));
    expect(deskTimes.status).toBe(422);
    expect((await put([neha.id])).json.changed).toEqual([]);

    // Everyone again: stored as "anyone", so a practitioner who joins later is included.
    res = await put([c.ownerId, neha.id]);
    expect(res.json.changed).toEqual(['Emergency booking']);
    expect((await one(`SELECT settings->'emergency'->'practitionerIds' AS ids FROM clinics WHERE id = $1`, [c.clinicId])).ids).toEqual([]);
  } finally {
    await q('DELETE FROM clinic_users WHERE id = $1', [neha.id]);
  }
});
