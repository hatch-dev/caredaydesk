// Urgent visits (chart 6): "Need to be seen today?" online (the emergency number of the clinic's country, today's
// emergency times, or a call-back request with its own page), and the desk handling it: called, booked, squeezed in with
// the patients it delays told, or sent to an emergency department.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, makeBookable, publish, removePatients } from '../support/portal.js';

freshApiServerPerFile();
test.describe.configure({ timeout: 120_000 });

const C = { name: 'QA Urgent Dental', slug: 'qa-e2e-urgent', ownerEmail: 'qa-urgent-owner@example.test' };
const MOBILES = ['+91 98450 71001', '+91 98450 71002', '+91 98450 71003'];
const at = (path) => `/api/clinic/${C.slug}${path}`;
const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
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
  const allDay = JSON.stringify(Object.fromEntries(ALL.map((d) => [d, [{ from: '00:00', to: '23:55' }]])));
  await q('UPDATE clinics SET opening_hours = $2 WHERE id = $1', [c.clinicId, allDay]);
  await q('UPDATE clinic_users SET weekly_schedule = $2 WHERE id = $1', [c.ownerId, allDay]);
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
const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};
const register = async (desk, name, mobile) => ok(await desk.post(at('/patients'), { name, dateOfBirth: '1988-02-11', gender: 'Female', mobile, email: `p${mobile.replace(/\D/g, '')}@example.test`, prefs: { whatsapp: true, sms: true, email: false } }), 201).patient;

test('an urgent request: off until turned on, the number of the country, call back, and the request’s own page', async ({ newClient }) => {
  const desk = await owner(newClient);
  const phone = await newClient();
  expect((await phone.get(P(`/c/${C.slug}/urgent`))).json.error.code).toBe('NO_URGENT');
  const on = await desk.put(at('/special-bookings'), { emergency: { enabled: true, durationMin: 20, price: 800, windows: [{ days: ALL, from: '00:00', to: '23:55' }], callbackMinutes: 15, releaseMinutes: 0 }, other: { enabled: false } });
  expect(ok(on).emergency).toMatchObject({ callbackMinutes: 15, releaseMinutes: 0 });

  const info = ok(await phone.get(P(`/c/${C.slug}/urgent`)));
  expect(info).toMatchObject({ emergencyNumber: '112', durationMin: 20, price: 800 });
  expect(info.flags.length).toBeGreaterThan(3);
  await q(`UPDATE clinics SET address_country = 'GB' WHERE id = $1`, [c.clinicId]);
  expect(ok(await phone.get(P(`/c/${C.slug}/urgent`))).emergencyNumber).toBe('999');
  await q(`UPDATE clinics SET address_country = 'IN' WHERE id = $1`, [c.clinicId]);

  const bad = await phone.post(P(`/c/${C.slug}/urgent`), { problem: 'Pain', mobile: '12' });
  expect(Object.keys(bad.json.error.fields).sort()).toEqual(['mobile', 'name', 'pain']);
  const ask = { problem: 'Swelling', description: 'Swollen cheek since morning', pain: 8, flags: ['breathing'], name: 'Meena Rao', mobile: '98450 71001' };
  const { token } = ok(await phone.post(P(`/c/${C.slug}/urgent`), ask), 201);
  expect((await phone.post(P(`/c/${C.slug}/urgent`), ask)).json.error.code).toBe('ALREADY_ASKED');
  expect(ok(await phone.get(P(`/urgent/${token}`)))).toMatchObject({ status: 'waiting', problem: 'Swelling', pain: 8, late: false, emergencyNumber: '112', clinic: { name: 'QA Urgent Dental' } });
  expect((await phone.get(P('/urgent/nope'))).status).toBe(404);

  // On Today: the count, the danger sign, and how long they wait.
  expect((await desk.get(at('/notifications'))).json.items.filter((n) => n.kind === 'urgent')).toEqual([expect.objectContaining({ path: expect.stringMatching(/^urgent\?request=/), body: expect.stringContaining('Pain 8 of 10') })]);
  const [r] = ok(await desk.get(at('/today'))).urgent;
  expect(r).toMatchObject({ name: 'Meena Rao', mobile: '+91 98450 71001', problem: 'Swelling', pain: 8, status: 'waiting', overdue: false });
  expect(r.flags).toEqual(['Trouble breathing, or swelling that makes it hard to breathe or swallow']);
  ok(await desk.post(at(`/urgent-requests/${r.id}`), { action: 'called' }));
  expect(ok(await phone.get(P(`/urgent/${token}`))).status).toBe('called');
  // Sent to an emergency department: a reason is needed, kept in the audit trail.
  expect((await desk.post(at(`/urgent-requests/${r.id}`), { action: 'emergency' })).json.error.fields.reason).toMatch(/why/);
  ok(await desk.post(at(`/urgent-requests/${r.id}`), { action: 'emergency', reason: 'Airway at risk' }));
  expect(ok(await phone.get(P(`/urgent/${token}`))).status).toBe('emergency');
  expect(ok(await desk.get(at('/today'))).urgent).toEqual([]);
  expect((await desk.post(at(`/urgent-requests/${r.id}`), { action: 'called' })).json.error.code).toBe('HANDLED');
  expect((await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'urgent.sent_to_emergency'`, [c.clinicId])).meta).toMatchObject({ reason: 'Airway at risk' });
});

test('the desk books an emergency time, or squeezes in and tells those it delays; only with the permission', async ({ newClient }) => {
  const desk = await owner(newClient);
  const meena = await register(desk, 'Meena Rao', '98450 71001');
  const ravi = await register(desk, 'Ravi Kumar', '98450 71002');
  const asha = await register(desk, 'Asha Iyer', '98450 71003');
  const phone = await newClient();
  const { token } = ok(await phone.post(P(`/c/${C.slug}/urgent`), { problem: 'Pain', pain: 9, flags: [], name: 'Meena', mobile: '+91 98450 71001', description: '' }), 201);
  const [r] = ok(await desk.get(at('/today'))).urgent;
  const page = ok(await desk.get(at(`/urgent?request=${r.id}`)));
  expect(page.matches.map((p) => p.name)).toEqual(['Meena Rao']); // found by the mobile number
  expect(page).toMatchObject({ canSqueeze: true, emergencyNumber: '112', practitioners: [expect.objectContaining({ id: c.ownerId, working: true })] });

  // Two visits later today, back to back, starting in 10 minutes; an urgent visit of 20 minutes now delays both by 10.
  const soon = async (p, from, to) => (await one(
    `INSERT INTO appointments (clinic_id, patient_id, service_id, practitioner_id, starts_at, ends_at, busy_until, status, confirmed_at)
     VALUES ($1, $2, $3, $4, date_trunc('minute', now()) + make_interval(mins => $5), date_trunc('minute', now()) + make_interval(mins => $6), date_trunc('minute', now()) + make_interval(mins => $6), 'confirmed', now()) RETURNING id`,
    [c.clinicId, p.id, svc.plain.id, c.ownerId, from, to],
  )).id;
  const a1 = await soon(ravi, 10, 40);
  await soon(asha, 40, 60);
  const service = page.services.find((s) => s.kind === 'emergency');
  const preview = ok(await desk.get(at(`/urgent/delays?practitionerId=${c.ownerId}&serviceId=${service.id}`)));
  expect(preview.delays.map((d) => d.patient)).toEqual(['Ravi Kumar', 'Asha Iyer']);
  for (const d of preview.delays) expect(d.minutes).toBeGreaterThanOrEqual(9);

  expect((await desk.post(at('/urgent/book'), { mode: 'squeeze' })).json.error.fields).toHaveProperty('patientId');
  const done = ok(await desk.post(at('/urgent/book'), { requestId: r.id, patientId: meena.id, mode: 'squeeze', practitionerId: c.ownerId, serviceId: service.id, here: true }), 201);
  expect(done.delayed).toHaveLength(2);
  expect(done.told).toBe(2);
  const row = await one('SELECT status, urgent, overlap_ok, reason FROM appointments WHERE id = $1', [done.appointment.id]);
  expect(row).toEqual({ status: 'arrived', urgent: true, overlap_ok: true, reason: 'Pain · pain 9/10' });
  expect(ok(await phone.get(P(`/urgent/${token}`)))).toMatchObject({ status: 'booked', booking: { practitioner: 'Dr. QA Owner' } });
  expect(ok(await desk.get(at('/today'))).queue.find((a) => a.id === done.appointment.id)).toMatchObject({ urgent: true });
  const [late] = await q(`SELECT body FROM message_log WHERE clinic_id = $1 AND template = 'running_late' AND patient_id = $2`, [c.clinicId, ravi.id]);
  expect(late.body).toMatch(/^Ravi, Dr\. QA Owner is running about \d+ minutes late today because of an urgent visit\./);
  expect((await one(`SELECT meta FROM audit_log WHERE action = 'appointment.squeezed_in' AND target_id = $1`, [done.appointment.id])).meta).toMatchObject({ told: 2, delayed: [expect.stringMatching(/ \+\d+ min$/), expect.anything()] });
  // The visits delayed keep their booked time.
  expect((await one('SELECT status FROM appointments WHERE id = $1', [a1])).status).toBe('confirmed');

  // A time kept free: booked like any other, and not twice.
  const slots = ok(await desk.get(at('/urgent'))).slots;
  if (slots.length) {
    ok(await desk.post(at('/urgent/book'), { patientId: ravi.id, mode: 'slot', time: slots.at(-1) }), 201);
    expect((await desk.post(at('/urgent/book'), { patientId: asha.id, mode: 'slot', time: slots.at(-1) })).json.error.code).toBe('TAKEN');
  }

  // Without "Fit in urgent patients" the desk still books emergency times, but can't squeeze in.
  const invited = ok(await desk.post(at('/staff'), { name: 'Anita R', email: 'qa-urgent-desk@example.test', role: 'reception', mobile: '+91 98450 23334', mobileCountry: 'IN' }), 201);
  const anita = await newClient();
  const { secret } = await acceptInvite(anita.ctx, invited.staff.id, 'Counter-Desk-2026');
  ok(await anita.post(at('/auth/login'), { email: 'qa-urgent-desk@example.test', password: 'Counter-Desk-2026' }));
  ok(await anita.post(at('/auth/mfa'), { code: await freshClinicCode(secret, invited.staff.id) }));
  expect(ok(await anita.get(at('/urgent'))).canSqueeze).toBe(true);
  await q(`UPDATE clinic_roles SET settings = settings || '{"appointments.urgent": false}' WHERE clinic_id = $1 AND key = 'reception'`, [c.clinicId]);
  expect(ok(await anita.get(at('/urgent'))).canSqueeze).toBe(false);
  expect((await anita.post(at('/urgent/book'), { patientId: asha.id, mode: 'squeeze', practitionerId: c.ownerId, serviceId: service.id })).status).toBe(403);
});

test('unused emergency times open to regular bookings a set time before', async ({ newClient }) => {
  const desk = await owner(newClient);
  const day = new Date(Date.now() + 86_400_000 * 2).toISOString().slice(0, 10);
  const save = (releaseMinutes) => desk.put(at('/special-bookings'), { emergency: { enabled: true, durationMin: 20, windows: [{ days: ALL, from: '00:00', to: '23:55' }], callbackMinutes: 30, releaseMinutes }, other: { enabled: false } });
  const count = async () => ok(await desk.get(at(`/desk/times?serviceId=${svc.plain.id}&practitionerId=any&date=${day}`))).times.length;
  ok(await save(60));
  expect(await count()).toBe(0); // two days ahead: kept for emergencies
  await q(`UPDATE clinics SET settings = jsonb_set(settings, '{emergency,releaseMinutes}', '10000') WHERE id = $1`, [c.clinicId]);
  expect(await count()).toBeGreaterThan(5);
  expect((await save(45)).json.error.fields).toEqual({ 'emergency.releaseMinutes': 'Choose when unused times open' });
});
