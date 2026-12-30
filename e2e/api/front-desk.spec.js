// Front desk through the API (R01–R05): registering patients (checks, guardians, possible duplicates), search and the
// patient record, booking at the desk (a time, a repeat series around a holiday, a walk-in, moving a booking), the
// visit day (check in, send in, complete, no-show, cancel), the waiting list, the desk note, the calendar, forms filled
// at the desk, and what each role may do.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn, watchOutbox } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, freeTime, hold, makeBookable, publish, removePatients, signInPatient } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Desk Dental', slug: 'qa-e2e-desk', ownerEmail: 'qa-desk-owner@example.test' };
const PORTAL_MOBILE = '+91 98450 20001';
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let c;
let svc;

const todayIn = (tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await removeClinics([C.slug]);
  await removePatients([PORTAL_MOBILE]);
  await q(`DELETE FROM patients WHERE clinic_id IS NULL AND account_id IS NULL`);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
  // Everything is on the desk: no minimum notice is needed there anyway.
  await q(`UPDATE clinics SET settings = jsonb_set(settings, '{booking_rules}', coalesce(settings->'booking_rules', '{}') || '{"waitlist": true}') WHERE id = $1`, [c.clinicId]);
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
  await removePatients([PORTAL_MOBILE]);
});

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}

/** Reception, invited by the owner and signed in. */
async function reception(newClient, ownerClient) {
  const res = await ownerClient.post(at('/staff'), { name: 'Anita R', email: 'qa-desk-anita@example.test', role: 'reception', mobile: '+91 98450 22222', mobileCountry: 'IN' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Front-Desk-2026');
  expect((await client.post(at('/auth/login'), { email: 'qa-desk-anita@example.test', password: 'Front-Desk-2026' })).status).toBe(200);
  const mfa = await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) });
  expect(mfa.status, JSON.stringify(mfa.json)).toBe(200);
  return { client, id: res.json.staff.id };
}

const ADULT = { firstName: 'Priya', lastName: 'Sharma', dateOfBirth: '1990-04-12', gender: 'Female', mobile: '98450 31001', email: 'priya@example.test' };
async function register(client, body = ADULT) {
  const res = await client.post(at('/patients'), body);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.patient;
}

test('registering a patient makes their portal account and emails the sign-in; the desk may correct it until they sign in', async ({ newClient }) => {
  const desk = await owner(newClient);
  const outbox = watchOutbox();
  const passwords = (email) => outbox.to(email).map((m) => m.match(/Your password: (\S+)/)?.[1]).filter(Boolean);
  const post = async (body) => {
    const res = await desk.post(at('/patients'), body);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json;
  };
  const login = async (email, password) => (await newClient()).post(P('/auth/login'), { email, password });
  const who = { ...ADULT, email: 'qa-desk-typo@example.test' };

  const { patient, signIn: sent } = await post(who);
  expect(sent).toEqual({ status: 'sent', email: who.email });
  expect(patient).toMatchObject({ email: who.email, hasAccount: true, deskManaged: true });
  const [first] = passwords(who.email);
  expect(first).toBeTruthy();

  // A wrong address is corrected: a new password goes to the new one, and the first stops working.
  const right = 'qa-desk-right@example.test';
  const fixed = await desk.put(at(`/patients/${patient.id}`), { ...who, email: right });
  expect(fixed.json).toMatchObject({ changed: ['Email'], signIn: { status: 'sent', email: right }, patient: { email: right } });
  expect((await login(who.email, first)).status).toBe(401);
  // Changing something else sends nothing.
  expect((await desk.put(at(`/patients/${patient.id}`), { ...who, email: right, mobile: '98450 31077' })).json.signIn).toBeNull();
  expect(passwords(right)).toHaveLength(1);

  // Signed in, it is the patient's own: they see their record, and the desk can't change the email any more.
  const phone = await newClient();
  expect((await phone.post(P('/auth/login'), { email: right, password: passwords(right)[0] })).status).toBe(200);
  expect((await phone.get(P('/me'))).json.self).toMatchObject({ id: patient.id, name: 'Priya Sharma' });
  const late = await desk.put(at(`/patients/${patient.id}`), { ...who, email: 'qa-desk-other@example.test' });
  expect(late.json).toMatchObject({ signIn: null, patient: { email: right, mobile: '+91 98450 31077', deskManaged: false } });

  // An email or mobile another patient here has is refused, on a new record and on an edit, also with "not the same".
  const RAVI = { ...ADULT, name: 'Ravi Kumar', dateOfBirth: '1978-08-03', gender: 'Male', mobile: '98450 31078', email: 'qa-desk-ravi@example.test', notDuplicate: true };
  const sameEmail = await desk.post(at('/patients'), { ...RAVI, email: right.toUpperCase() });
  expect(sameEmail.status).toBe(409);
  expect(sameEmail.json.error).toMatchObject({ code: 'CONTACT_TAKEN', fields: { email: `Already used by Priya Sharma (${patient.patientNo})` }, candidates: [{ id: patient.id, has: ['email'] }] });
  expect(Object.keys((await desk.post(at('/patients'), { ...RAVI, mobile: '+91 98450 31077' })).json.error.fields)).toEqual(['mobile']);
  // Two people saving the same number at the same moment: one gets it.
  const both = await Promise.all([1, 2].map((n) => desk.post(at('/patients'), { ...RAVI, name: `Ravi ${n}`, email: `qa-desk-ravi${n}@example.test` })));
  expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  const ravi = both.find((r) => r.status === 201).json.patient;
  const taken = await desk.put(at(`/patients/${ravi.id}`), { ...RAVI, name: ravi.name, email: right });
  expect(taken.json.error).toMatchObject({ code: 'CONTACT_TAKEN', candidates: [{ id: patient.id }] });
  // An email with an account from another clinic: registered, but not put on that account.
  await q(`INSERT INTO patient_accounts (email, password_hash) VALUES ('qa-desk-elsewhere@example.test', 'x') ON CONFLICT DO NOTHING`);
  const meera = await post({ ...ADULT, name: 'Meera Rao', dateOfBirth: '1981-01-01', mobile: '98450 31079', email: 'qa-desk-elsewhere@example.test' });
  expect(meera).toMatchObject({ signIn: { status: 'exists' }, patient: { hasAccount: false } });
  await q(`DELETE FROM patient_accounts WHERE email = 'qa-desk-elsewhere@example.test'`);
  // A family member needs no email and gets no sign-in; the guardian's own contact isn't kept twice.
  const child = await post({ name: 'Aarav Sharma', dateOfBirth: addDays(todayIn(), -9 * 365), gender: 'Male', guardianId: patient.id, relation: 'child', mobile: '98450 31077', email: right });
  expect(child).toMatchObject({ signIn: null, patient: { hasAccount: false, mobile: '', email: '' } });
});

test('register patients: checks, guardians for minors, possible duplicates, search, edit and the record', async ({ newClient }) => {
  const desk = await owner(newClient);

  const empty = await desk.post(at('/patients'), {});
  expect(empty.status).toBe(422);
  expect(empty.json.error.fields).toMatchObject({ firstName: 'Enter the first name', lastName: 'Enter the last name', dateOfBirth: 'Enter the date of birth', gender: 'Choose the gender' });
  // The desk form sends the full name, as the portal does.
  expect((await desk.post(at('/patients'), { name: ' ', dateOfBirth: '1990-04-12', gender: 'Female', mobile: '98450 31001', email: 'p9845031001@example.test' })).json.error.fields).toEqual({ name: 'Enter the full name' });
  expect((await desk.post(at('/patients'), { ...ADULT, gender: 'F' })).json.error.fields).toEqual({ gender: 'Choose the gender' });
  const noMobile = await desk.post(at('/patients'), { ...ADULT, mobile: '' });
  expect(noMobile.json.error.fields).toEqual({ mobile: 'Enter the mobile number' });
  expect((await desk.post(at('/patients'), { ...ADULT, email: '' })).json.error.fields).toEqual({ email: 'Enter the email: their sign-in details are sent to it' });
  expect((await desk.post(at('/patients'), { ...ADULT, dateOfBirth: '2999-01-01' })).json.error.fields.dateOfBirth).toBe('Enter a real date of birth');
  // The form sends the number with the country code picked in front of it, checked against that country.
  expect((await desk.post(at('/patients'), { ...ADULT, mobile: '+91 12345' })).json.error.fields.mobile).toEqual(expect.any(String));
  const abroad = await register(desk, { ...ADULT, name: 'Olivia Brown', dateOfBirth: '1988-02-03', mobile: '+44 7911 123456', email: 'olivia@example.test' });
  expect(abroad.mobile).toBe('+44 7911 123456');
  await one('DELETE FROM patients WHERE id = $1 RETURNING id', [abroad.id]); // not part of the lists checked below

  const form = await desk.get(at('/patients/form'));
  expect(form.json.privacy).toMatchObject({ title: expect.any(String), version: expect.any(String) });
  expect(form.json.relations.map((r) => r.key)).toEqual(['child', 'spouse', 'parent', 'sibling', 'other']);

  const priya = await register(desk, { ...ADULT, alerts: [{ kind: 'allergy', text: 'Penicillin' }], privacyAccepted: true });
  expect(priya).toMatchObject({
    name: 'Priya Sharma', patientNo: expect.stringMatching(/^CDD-P-\d{5}$/), mobile: '+91 98450 31001', email: 'priya@example.test', hasAccount: true, deskManaged: true,
    alerts: [{ kind: 'allergy', text: 'Penicillin', label: 'Allergy: Penicillin' }], prefs: { whatsapp: false, sms: false, email: false, marketing: false },
  });
  const audit = await one(`SELECT * FROM audit_log WHERE action = 'patient.registered' AND target_id = $1`, [priya.id]);
  expect(audit.meta.patientNo).toBe(priya.patientNo);

  // A minor needs a guardian; with one, no mobile is needed.
  const child = { name: 'Aarav  Sharma', dateOfBirth: addDays(todayIn(), -9 * 365), gender: 'Male', mobile: '' };
  expect((await desk.post(at('/patients'), child)).json.error.fields.guardianId).toMatch(/under 18 needs a guardian/);
  const aarav = await register(desk, { ...child, guardianId: priya.id, relation: 'child' });
  expect(aarav.guardian).toMatchObject({ id: priya.id, name: 'Priya Sharma', relation: 'child' });

  // Same name and date of birth: a possible duplicate, unless the desk says it isn't.
  const dup = await desk.post(at('/patients'), { ...ADULT, mobile: '98450 31003', email: 'p.sharma@example.test' });
  expect(dup.status).toBe(409);
  expect(dup.json.error.code).toBe('POSSIBLE_DUPLICATE');
  expect(dup.json.error.candidates).toEqual([{ id: priya.id, name: 'Priya Sharma', patientNo: priya.patientNo, lastVisit: null, guardian: null }]);
  const twin = await register(desk, { ...ADULT, firstName: 'P', lastName: 'Sharma', mobile: '98450 31003', email: 'p.sharma@example.test', notDuplicate: true });

  // Search by name, mobile digits or patient ID.
  const names = async (qs) => (await desk.get(at(`/patients/search?q=${encodeURIComponent(qs)}`))).json.patients.map((p) => p.name);
  expect(await names('sharma')).toEqual(expect.arrayContaining(['Priya Sharma', 'Aarav Sharma', 'P Sharma']));
  expect(await names('31003')).toEqual(['P Sharma']);
  expect(await names(priya.patientNo.toLowerCase())).toEqual(['Priya Sharma']);
  expect(await names('a')).toEqual([]);
  const listed = (await desk.get(at('/patients'))).json;
  expect(listed.patients.map((p) => p.name)).toEqual(['P Sharma', 'Aarav Sharma', 'Priya Sharma']);
  expect(listed.total).toBe(3);
  expect(listed.patients[2]).toMatchObject({ nextVisit: null, lastVisit: null, guardian: null });
  expect(listed.patients[1].guardian).toBe('Priya Sharma');
  // Filters, each counted for the same search: Priya has an alert, all three are new this month, none has a visit booked.
  expect(listed).toMatchObject({ show: 'all', counts: { all: 3, booked: 0, new: 3, alerts: 1 } });
  const withAlerts = (await desk.get(at('/patients?show=alerts'))).json;
  expect(withAlerts).toMatchObject({ show: 'alerts', total: 1, pages: 1 });
  expect(withAlerts.patients.map((p) => p.name)).toEqual(['Priya Sharma']);
  expect((await desk.get(at('/patients?q=sharma&show=new'))).json).toMatchObject({ total: 3, counts: { all: 3, alerts: 1 } });
  expect((await desk.get(at('/patients?show=nonsense'))).json).toMatchObject({ show: 'all', total: 3 });

  // Edit: what changed is listed and audited.
  const edit = await desk.put(at(`/patients/${twin.id}`), { ...ADULT, firstName: 'Pooja', lastName: 'Sharma', dateOfBirth: '1991-05-01', mobile: '98450 31002', email: 'p.sharma@example.test', language: 'Hindi', alerts: [{ kind: 'condition', text: 'Diabetic' }] });
  expect(edit.status, JSON.stringify(edit.json)).toBe(200);
  expect(edit.json.changed).toEqual(['Name', 'Date of birth', 'Language', 'Mobile', 'Medical alerts']);
  const again = await desk.put(at(`/patients/${twin.id}`), { ...ADULT, firstName: 'Pooja', lastName: 'Sharma', dateOfBirth: '1991-05-01', mobile: '98450 31002', email: 'p.sharma@example.test', language: 'Hindi', alerts: edit.json.patient.alerts });
  expect(again.json.changed).toEqual([]);

  // The record: family both ways, the privacy notice captured at the desk, forms still to fill.
  const rec = (await desk.get(at(`/patients/${priya.id}`))).json;
  expect(rec.family).toEqual([{ id: aarav.id, name: 'Aarav Sharma', patientNo: aarav.patientNo, age: 8, label: 'child' }]);
  expect(rec.forms.signed).toEqual([expect.objectContaining({ title: form.json.privacy.title, capturedBy: 'Dr QA Owner' })]);
  expect((await desk.get(at(`/patients/${aarav.id}`))).json.family).toEqual([expect.objectContaining({ id: priya.id, label: 'guardian' })]);
  expect((await desk.get(at('/patients/00000000-0000-0000-0000-000000000000'))).status).toBe(404);
});

test('the Patients list comes in pages of 20, newest first or by search, and a page past the end gives the last', async ({ newClient }) => {
  const desk = await owner(newClient);
  const name = (i) => `Paging Patient ${String(i).padStart(2, '0')}`;
  for (let i = 1; i <= 23; i += 1) {
    const res = await desk.post(at('/patients'), { name: name(i), dateOfBirth: '1985-01-15', gender: 'Female', mobile: `98450 5${String(i).padStart(4, '0')}`, email: `paging${i}@example.test` });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
  }
  const list = async (qs) => (await desk.get(at(`/patients${qs}`))).json;
  const first = await list('');
  expect(first).toMatchObject({ total: 23, page: 1, pages: 2, pageSize: 20, q: '' });
  expect(first.patients).toHaveLength(20);
  expect(first.patients[0].name).toBe(name(23));
  const second = await list('?page=2');
  expect(second.patients.map((p) => p.name)).toEqual([name(3), name(2), name(1)]);
  expect(new Set([...first.patients, ...second.patients].map((p) => p.id)).size).toBe(23);
  expect(await list('?page=9')).toMatchObject({ page: 2, pages: 2 });
  expect(await list('?page=abc')).toMatchObject({ page: 1 });
  const found = await list('?q=paging%20patient%201&page=1');
  expect(found).toMatchObject({ total: 10, pages: 1, q: 'paging patient 1' });
  expect(found.patients[0].name).toBe(name(10));
  expect(await list('?q=paging&page=2')).toMatchObject({ total: 23, page: 2, pages: 2 });
  expect((await list('?q=p')).total).toBe(23);
  // The pickers' search still gives twenty at most.
  expect((await desk.get(at('/patients/search?q=paging'))).json.patients).toHaveLength(20);
});

test('book at the desk: free times, a taken time, a repeat series around a holiday, a walk-in and moving a booking', async ({ newClient }) => {
  const desk = await owner(newClient);
  const priya = await register(desk);
  const today = todayIn();
  const day = addDays(today, 3);
  const s = svc.plain;

  const form = (await desk.get(at(`/desk/book?patientId=${priya.id}`))).json;
  expect(form.patient).toMatchObject({ id: priya.id, name: 'Priya Sharma' });
  // A service of a specialty the clinic no longer offers isn't offered at the desk either, nor can it be booked.
  await q("UPDATE clinic_services SET specialty = 'dermatology' WHERE id = $1", [s.id]);
  expect((await desk.get(at(`/desk/book?patientId=${priya.id}`))).json.services.map((x) => x.id)).not.toContain(s.id);
  expect((await desk.get(at(`/desk/times?serviceId=${s.id}&practitionerId=any&date=${day}`))).error.fields.serviceId).toBe('Choose a service');
  await q("UPDATE clinic_services SET specialty = 'dental' WHERE id = $1", [s.id]);
  expect(form.practitioners).toEqual([{ id: c.ownerId, name: 'Dr. QA Owner', serviceIds: expect.arrayContaining([s.id]) }]);
  // Services not bookable online are still booked at the desk.
  await q('UPDATE clinic_services SET online_booking = false WHERE id = $1', [s.id]);
  const times = (await desk.get(at(`/desk/times?serviceId=${s.id}&practitionerId=any&date=${day}`))).json;
  expect(times.times[0]).toEqual({ time: '09:00', free: true, part: 'Morning', practitionerId: c.ownerId, practitioner: 'Dr. QA Owner', rooms: [] });
  // The steps the booking page shows, like the portal: who offers it and their next free time, then a day strip.
  const who = (await desk.get(at(`/desk/practitioners?serviceId=${s.id}`))).json;
  expect(who).toEqual({
    any: expect.any(String),
    practitioners: [{ id: c.ownerId, name: 'Dr. QA Owner', initials: 'QO', photoUrl: null, title: expect.any(String), qualifications: expect.any(String), languages: expect.any(Array), next: who.any, onLeaveUntil: null }],
  });
  const strip = (await desk.get(at(`/desk/days?serviceId=${s.id}&practitionerId=${c.ownerId}&from=${day}`))).json;
  expect(strip).toMatchObject({ from: day, today });
  expect(strip.days).toHaveLength(14);
  expect(strip.days[0]).toMatchObject({ date: day, status: 'open' });
  expect(strip.days.every((d) => ['open', 'full', 'closed', 'holiday'].includes(d.status))).toBe(true);
  // A date before today starts the strip at today; a practitioner who doesn't offer the service is refused.
  expect((await desk.get(at(`/desk/days?serviceId=${s.id}&practitionerId=any&from=${addDays(today, -5)}`))).json.from).toBe(today);
  expect((await desk.get(at(`/desk/days?serviceId=${s.id}&practitionerId=${crypto.randomUUID()}`))).status).toBe(422);

  const booked = await desk.post(at('/appointments'), { patientId: priya.id, serviceId: s.id, practitionerId: 'any', date: day, time: '09:00', note: 'Sensitivity lower left' });
  expect(booked.status, JSON.stringify(booked.json)).toBe(201);
  // The Patients list's Visit booked filter now finds her, with the visit on her row.
  const bookedList = (await desk.get(at('/patients?show=booked'))).json;
  expect(bookedList).toMatchObject({ show: 'booked', total: 1, counts: { booked: 1 } });
  expect(bookedList.patients[0]).toMatchObject({ id: priya.id, portal: false, nextVisit: expect.any(String) });
  expect(booked.json.appointments).toEqual([expect.objectContaining({ date: day, time: '09:00', practitioner: 'Dr. QA Owner', status: 'confirmed', statusLabel: 'Scheduled' })]);
  // She ticked no channels: a confirmation still goes, on the first channel that reaches her.
  expect(booked.json.sent).toEqual(['WhatsApp']);
  const row = await one('SELECT * FROM appointments WHERE id = $1', [booked.json.appointments[0].id]);
  expect(row).toMatchObject({ source: 'desk', booked_by: c.ownerId, desk_note: 'Sensitivity lower left', status: 'confirmed', patient_id: priya.id });

  const taken = await desk.post(at('/appointments'), { patientId: priya.id, serviceId: s.id, date: day, time: '09:00' });
  expect(taken.status).toBe(409);
  expect(taken.json.error.code).toBe('TAKEN');
  expect((await desk.get(at(`/desk/times?serviceId=${s.id}&date=${day}`))).json.times[0]).toEqual({ time: '09:00', free: false, part: 'Morning' });
  expect((await desk.post(at('/appointments'), { patientId: priya.id, serviceId: s.id, date: addDays(today, -1), time: '10:00' })).json.error.fields.time).toBe('Choose a time from now on');

  // A weekly series of 3 from day+0 at 11:00; the second week is a clinic holiday, so it moves to the next free time.
  await q(`INSERT INTO clinic_holidays (clinic_id, day, name) VALUES ($1, $2, 'Founders day')`, [c.clinicId, addDays(day, 7)]);
  const plan = (await desk.get(at(`/desk/times?serviceId=${s.id}&date=${day}&time=11:00&everyWeeks=1&count=3`))).json.series;
  const short = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  expect(plan.map((v) => v.label)).toEqual([
    `${short(day)} 11:00 ok`, `${short(addDays(day, 7))} clinic holiday · moved to ${short(addDays(day, 8))} 09:00`, `${short(addDays(day, 14))} 11:00 ok`,
  ]);
  const series = await desk.post(at('/appointments'), { patientId: priya.id, serviceId: s.id, date: day, time: '11:00', repeat: { everyWeeks: 1, count: 3 }, notify: false });
  expect(series.status, JSON.stringify(series.json)).toBe(201);
  expect(series.json.appointments.map((a) => `${a.date} ${a.time}`)).toEqual([`${day} 11:00`, `${addDays(day, 8)} 09:00`, `${addDays(day, 14)} 11:00`]);
  expect(series.json.sent).toEqual([]);
  expect(await q('SELECT series_no, series_of FROM appointments WHERE id = ANY($1) ORDER BY starts_at', [series.json.appointments.map((a) => a.id)])).toEqual([
    { series_no: 1, series_of: 3 }, { series_no: 2, series_of: 3 }, { series_no: 3, series_of: 3 },
  ]);

  // A walk-in: now, already arrived.
  const walk = await desk.post(at('/appointments'), { patientId: priya.id, serviceId: s.id, mode: 'walk_in' });
  expect(walk.status, JSON.stringify(walk.json)).toBe(201);
  expect(walk.json.appointments[0]).toMatchObject({ date: today, status: 'arrived', statusLabel: 'Arrived' });
  expect((await one('SELECT source FROM appointments WHERE id = $1', [walk.json.appointments[0].id])).source).toBe('walk_in');

  // Move the first booking: the old one is cancelled as rescheduled, the note and the paid deposit go with it.
  const first = booked.json.appointments[0];
  await q(`INSERT INTO patient_payments (clinic_id, appointment_id, kind, amount, currency, provider, status) VALUES ($1, $2, 'deposit', 300, 'INR', 'test', 'paid')`, [c.clinicId, first.id]);
  const moveForm = (await desk.get(at(`/desk/book?reschedule=${first.id}`))).json;
  expect(moveForm.original).toMatchObject({ id: first.id, date: day, time: '09:00', note: 'Sensitivity lower left', insideCutoff: false });
  expect(moveForm.rescheduleReasons).toContain('Patient asked');
  const noReason = await desk.post(at('/appointments'), { patientId: priya.id, serviceId: s.id, date: day, time: '10:00', rescheduleOf: first.id });
  expect(noReason.json.error.fields).toEqual({ rescheduleReason: 'Choose a reason' });
  const moved = await desk.post(at('/appointments'), { patientId: priya.id, serviceId: s.id, date: day, time: '10:00', rescheduleOf: first.id, rescheduleReason: 'Patient asked' });
  expect(moved.status, JSON.stringify(moved.json)).toBe(201);
  const newId = moved.json.appointments[0].id;
  expect(await one('SELECT status, cancel_reason, cancelled_by FROM appointments WHERE id = $1', [first.id])).toEqual({ status: 'cancelled', cancel_reason: 'Rescheduled', cancelled_by: 'clinic' });
  expect(await one('SELECT desk_note, rescheduled_from, reschedules FROM appointments WHERE id = $1', [newId])).toEqual({ desk_note: 'Sensitivity lower left', rescheduled_from: first.id, reschedules: 1 });
  expect((await one('SELECT appointment_id FROM patient_payments WHERE clinic_id = $1', [c.clinicId])).appointment_id).toBe(newId);
  expect((await desk.post(at('/appointments'), { patientId: priya.id, serviceId: s.id, date: day, time: '12:00', rescheduleOf: first.id })).json.error.code).toBe('NOT_MOVABLE');
  expect((await one(`SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action LIKE 'appointment.%'`, [c.clinicId])).n).toBe(4);

  // The record lists them, newest first, with the series.
  const rec = (await desk.get(at(`/patients/${priya.id}`))).json;
  expect(rec.appointments.map((a) => a.statusLabel)).toEqual(['Scheduled', 'Scheduled', 'Scheduled', 'Scheduled', 'Cancelled', 'Arrived']);
  expect(rec.appointments[0].series).toBe('3 of 3');

  // Several services in one visit, as in the portal ("id,id"): one longer visit with all of them, the prices added.
  const extra = svc.services.find((x) => x.id !== s.id && x.id !== svc.withDeposit.id);
  const both = `${s.id},${extra.id}`;
  const visitDay = addDays(today, 5);
  const free2 = (await desk.get(at(`/desk/times?serviceId=${both}&practitionerId=any&date=${visitDay}`))).json.times.find((t) => t.free);
  const two = await desk.post(at('/appointments'), { patientId: priya.id, serviceId: both, practitionerId: c.ownerId, date: visitDay, time: free2.time, notify: false });
  expect(two.status, JSON.stringify(two.json)).toBe(201);
  const twoRow = await one(
    'SELECT service_id, extra_service_ids, service_label, price::float AS price, extract(epoch FROM ends_at - starts_at)::int / 60 AS mins FROM appointments WHERE id = $1',
    [two.json.appointments[0].id],
  );
  expect(twoRow).toEqual({ service_id: s.id, extra_service_ids: [extra.id], service_label: `${s.name} + ${extra.name}`, price: 1000, mins: s.duration_min + extra.duration_min });
  // Moving it keeps both; the same service twice, or more than 5, is refused.
  expect((await desk.get(at(`/desk/book?reschedule=${two.json.appointments[0].id}`))).json.original.serviceIds).toEqual([s.id, extra.id]);
  const twice = await desk.post(at('/appointments'), { patientId: priya.id, serviceId: `${s.id},${s.id}`, date: visitDay, time: '15:00' });
  expect(twice.json.error.fields).toEqual({ serviceId: 'Choose up to 5 different services' });
});

test('a time picked at the desk is held: one person gets it, nobody else can use or drop it, and the answers are kept', async ({ newClient }) => {
  const desk = await owner(newClient);
  const { client: anita } = await reception(newClient, desk);
  const priya = await register(desk);
  const day = addDays(todayIn(), 3);
  const s = svc.plain;
  const pick = { serviceId: s.id, practitionerId: 'any', date: day, time: '10:00' };
  const at10 = async (client, hold = '') => (await client.get(at(`/desk/times?serviceId=${s.id}&practitionerId=any&date=${day}${hold && `&hold=${hold}`}`))).json.times.find((t) => t.time === '10:00').free;

  // Both pick 10:00 at once: one holds it, the other is told.
  const tries = await Promise.all([desk, anita].map(async (client) => ({ client, res: await client.post(at('/desk/hold'), pick) })));
  expect(tries.map((t) => t.res.status).sort()).toEqual([201, 409]);
  const mine = tries.find((t) => t.res.status === 201);
  const other = tries.find((t) => t.res.status === 409);
  expect(other.res.json.error.code).toBe('TAKEN');
  const { hold: held } = mine.res.json;
  expect(held).toMatchObject({ date: day, time: '10:00', practitionerId: c.ownerId, practitioner: 'Dr. QA Owner' });
  expect(held.secondsLeft).toBeGreaterThan(0);

  // Taken for everyone else, still free for the one holding it; no one else can drop it or book over it.
  expect(await at10(other.client)).toBe(false);
  expect(await at10(mine.client, held.id)).toBe(true);
  expect(await at10(other.client, held.id)).toBe(false);
  await other.client.del(at(`/desk/hold/${held.id}`));
  expect((await one('SELECT status FROM appointments WHERE id = $1', [held.id])).status).toBe('held');
  expect((await other.client.post(at('/appointments'), { ...pick, patientId: priya.id, holdId: held.id, notify: false })).json.error.code).toBe('TAKEN');

  // The holder books it, with why they come and the health answers; new ones join the patient's alerts.
  const res = await mine.client.post(at('/appointments'), { ...pick, patientId: priya.id, holdId: held.id, notify: false, reason: 'Cold drinks hurt', allergies: 'Penicillin', conditions: 'Asthma' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  expect((await one('SELECT reason FROM appointments WHERE id = $1', [res.json.appointments[0].id])).reason).toBe('Cold drinks hurt');
  const { alerts } = await one('SELECT alerts FROM clinic_patients WHERE clinic_id = $1 AND patient_id = $2', [c.clinicId, priya.id]);
  expect(alerts.map((a) => `${a.kind}: ${a.text}`)).toEqual(['allergy: Penicillin', 'condition: Asthma']);
  expect(await q(`SELECT id FROM appointments WHERE clinic_id = $1 AND status = 'held'`, [c.clinicId])).toEqual([]);

  // Another time replaces the one held; dropping it frees it.
  const first = (await desk.post(at('/desk/hold'), { ...pick, time: '14:00' })).json.hold;
  const next = (await desk.post(at('/desk/hold'), { ...pick, time: '15:00', replaceHoldId: first.id })).json.hold;
  expect((await q(`SELECT id FROM appointments WHERE clinic_id = $1 AND status = 'held'`, [c.clinicId])).map((r) => r.id)).toEqual([next.id]);
  expect((await desk.del(at(`/desk/hold/${next.id}`))).json).toEqual({ ok: true });
  expect(await q(`SELECT id FROM appointments WHERE clinic_id = $1 AND status = 'held'`, [c.clinicId])).toEqual([]);
});

test('the visit day: check in, send in, complete, no-show and cancel; Today, the desk note, the waiting list and the calendar', async ({ newClient }) => {
  const desk = await owner(newClient);
  const priya = await register(desk);
  const ravi = await register(desk, { firstName: 'Ravi', lastName: 'Kumar', dateOfBirth: '1978-08-03', gender: 'Male', mobile: '98450 31003' });
  const s = svc.plain;
  const today = todayIn();
  const book = async (p, date, time) => (await desk.post(at('/appointments'), { patientId: p.id, serviceId: s.id, date, time, notify: false })).json.appointments[0];
  // Two of today's appointments: booked ahead, then their time moved to just now (the clock decides what's left today).
  const a1 = await book(priya, addDays(today, 3), '09:00');
  const a2 = await book(ravi, addDays(today, 3), '10:00');
  await q(`UPDATE appointments SET starts_at = now() - interval '30 minutes', ends_at = now() + interval '5 minutes', busy_until = now() + interval '5 minutes', overlap_ok = true WHERE id = $1`, [a1.id]);
  await q(`UPDATE appointments SET starts_at = now() - interval '20 minutes', ends_at = now() + interval '10 minutes', busy_until = now() + interval '10 minutes', overlap_ok = true WHERE id = $1`, [a2.id]);
  const later = await book(priya, addDays(today, 4), '09:00');
  const status = (id, action, body = {}) => desk.post(at(`/appointments/${id}/status`), { action, ...body });

  expect((await status(later.id, 'check_in')).json.error.code).toBe('NOT_TODAY');
  expect((await status(later.id, 'no_show')).json.error.code).toBe('NOT_YET');
  expect((await status(a1.id, 'send_in')).json.error).toMatchObject({ code: 'WRONG_STATUS', message: 'This appointment is scheduled, so it can’t be sent in.' });
  expect((await status(a1.id, 'check_in')).json).toEqual({ status: 'arrived', statusLabel: 'Arrived', token: 1, depositOutcome: null });
  expect((await status(a1.id, 'send_in')).json.status).toBe('in_treatment');
  // The practitioner completes it by signing; the desk can only where the clinic keeps no clinical records here.
  expect((await status(a1.id, 'complete')).json.error.code).toBe('SIGN_TO_COMPLETE');
  await q(`UPDATE clinics SET settings = coalesce(settings, '{}') || '{"clinicalRecords": false}' WHERE id = $1`, [c.clinicId]);
  expect((await status(a1.id, 'complete')).json.status).toBe('completed');
  expect((await status(a2.id, 'no_show')).json.status).toBe('no_show');
  expect((await status(later.id, 'cancel')).json.error.fields).toEqual({ reason: 'Choose a reason' });
  expect((await status(later.id, 'cancel', { reason: 'Patient asked' })).json.status).toBe('cancelled');
  const times = await one('SELECT arrived_at, started_at, completed_at FROM appointments WHERE id = $1', [a1.id]);
  expect(times.arrived_at && times.started_at && times.completed_at).toBeTruthy();

  // Today: the counts and the queue with what can be done next.
  const walk = (await desk.post(at('/appointments'), { patientId: ravi.id, serviceId: s.id, mode: 'walk_in' })).json.appointments[0];
  const t = (await desk.get(at('/today'))).json;
  expect(t.counts).toEqual({ confirmed: 0, arrived: 1, in_treatment: 0, completed: 1, no_show: 1, cancelled: 0 });
  expect(t.queue.map((a) => [a.patient.name, a.statusLabel, a.actions])).toEqual([
    ['Priya Sharma', 'Completed', []], ['Ravi Kumar', 'No-show', ['undo_no_show', 'rebook']], ['Ravi Kumar', 'Arrived', ['send_in', 'complete', 'leave']],
  ]);
  expect(t.queue[2]).toMatchObject({ id: walk.id, walkIn: true, waitingMin: 0 });

  await q(`UPDATE clinics SET settings = settings - 'clinicalRecords' WHERE id = $1`, [c.clinicId]);
  expect((await desk.get(at('/today'))).json.queue[2].actions).toEqual(['send_in', 'leave']);

  const note = await desk.put(at('/desk-note'), { text: 'Dr. Rao running 10 min late' });
  expect(note.status).toBe(200);
  expect((await desk.get(at('/today'))).json.deskNote).toBe('Dr. Rao running 10 min late');

  // The waiting list: added at the desk, offered the next free time on her channel (SMS), cleared once booked.
  const w = await desk.post(at('/waitlist'), { patientId: priya.id, serviceId: s.id, practitionerId: 'any' });
  expect(w.status).toBe(201);
  expect((await desk.post(at('/waitlist'), { patientId: priya.id, serviceId: s.id })).json.already).toBe(true);
  const noChannel = await desk.post(at(`/waitlist/${w.json.id}/offer`));
  expect(noChannel.status).toBe(409);
  expect(noChannel.json.error.message).toMatch(/couldn’t be sent on any of the patient’s channels/);
  await q(`UPDATE patient_accounts SET prefs = prefs || '{"whatsapp": false, "sms": true, "email": true}' WHERE id = (SELECT account_id FROM patients WHERE id = $1)`, [priya.id]);
  const offer = await desk.post(at(`/waitlist/${w.json.id}/offer`));
  expect(offer.status, JSON.stringify(offer.json)).toBe(200);
  expect(offer.json.sent).toEqual(['SMS']);
  expect((await one(`SELECT count(*)::int AS n FROM message_log WHERE clinic_id = $1 AND template = 'waitlist_offer'`, [c.clinicId])).n).toBe(1);
  expect((await desk.get(at('/today'))).json.waitlist).toEqual([expect.objectContaining({ patient: 'Priya Sharma', service: s.name, practitioner: 'any practitioner', offeredAt: expect.any(String) })]);
  await book(priya, addDays(today, 5), '09:00');
  expect((await desk.get(at('/today'))).json.waitlist).toEqual([]);

  // The calendar: one column per practitioner with their hours, or per room.
  const cal = (await desk.get(at(`/calendar?date=${addDays(today, 5)}`))).json;
  expect(cal.columns).toEqual([expect.objectContaining({ id: c.ownerId, name: 'Dr. QA Owner', sessions: [{ from: '09:00', to: '18:00' }] })]);
  expect(cal.columns[0].appointments.map((a) => [a.time, a.patient.name, a.statusLabel])).toEqual([['09:00', 'Priya Sharma', 'Scheduled']]);
  expect(cal).toMatchObject({ from: 540, to: 1080, by: 'practitioner' });
  const room = await one('SELECT id, name FROM clinic_rooms WHERE clinic_id = $1 ORDER BY name LIMIT 1', [c.clinicId]);
  if (room) {
    await q('UPDATE appointments SET resource_ids = $2 WHERE clinic_id = $1', [c.clinicId, [room.id]]);
    const byRoom = (await desk.get(at(`/calendar?date=${addDays(today, 5)}&by=room`))).json;
    expect(byRoom.columns.find((x) => x.id === room.id).appointments).toHaveLength(1);
  }
  const detail = (await desk.get(at(`/appointments/${cal.columns[0].appointments[0].id}`))).json.appointment;
  expect(detail).toMatchObject({ patient: { name: 'Priya Sharma' }, booked: expect.stringMatching(/^At the desk by Dr QA Owner · /), actions: ['reschedule', 'cancel'] });

  // The week: Monday to Sunday with the booking on its day; one practitioner's hours shade their days.
  const week = (await desk.get(at(`/calendar?view=week&date=${addDays(today, 5)}`))).json;
  expect(week).toMatchObject({ view: 'week', who: '', options: [{ id: c.ownerId, name: 'Dr. QA Owner' }] });
  expect(week.days).toHaveLength(7);
  expect(new Date(`${week.start}T00:00:00Z`).getUTCDay(), 'the week starts on Monday').toBe(1);
  expect(week.days.map((d) => d.date)).toEqual(Array.from({ length: 7 }, (_, i) => addDays(week.start, i)));
  const bookedDay = week.days.find((d) => d.date === addDays(today, 5));
  expect(bookedDay.appointments.map((a) => [a.time, a.patient.name])).toEqual(expect.arrayContaining([['09:00', 'Priya Sharma']]));
  const mine = (await desk.get(at(`/calendar?view=week&date=${addDays(today, 5)}&who=${c.ownerId}`))).json;
  expect(mine.who).toBe(c.ownerId);
  expect(mine.days.find((d) => d.date === addDays(today, 5)).sessions).toEqual([{ from: '09:00', to: '18:00' }]);
  expect((await desk.get(at(`/calendar?view=week&who=nobody`))).json.who, 'an unknown filter shows everyone').toBe('');
});

test('forms filled at the desk, portal patients join the clinic, and what each role may do', async ({ newClient }) => {
  const desk = await owner(newClient);
  const priya = await register(desk);
  await q(`UPDATE clinic_forms SET status = 'ready' WHERE clinic_id = $1 AND key = 'general_intake'`, [c.clinicId]);
  const intake = await one(`SELECT id, version FROM clinic_forms WHERE clinic_id = $1 AND key = 'general_intake'`, [c.clinicId]);
  const due = (await desk.get(at(`/patients/${priya.id}`))).json.forms.due;
  expect(due.map((f) => f.id)).toContain(intake.id);
  const f = (await desk.get(at(`/patients/${priya.id}/forms/${intake.id}`))).json;
  expect(f).toMatchObject({ patient: { id: priya.id }, done: false, form: { id: intake.id } });
  const bad = await desk.post(at(`/patients/${priya.id}/forms/${intake.id}`), { answers: [] });
  expect(bad.status).toBe(422);
  const answers = f.form.questions.map((qq) => (qq.type === 'yesno' ? 'no' : qq.type === 'date' ? '2026-01-01' : 'None'));
  expect((await desk.post(at(`/patients/${priya.id}/forms/${intake.id}`), { answers })).status).toBe(200);
  const rec = (await desk.get(at(`/patients/${priya.id}`))).json.forms;
  expect(rec.due.map((x) => x.id)).not.toContain(intake.id);
  expect(rec.signed).toEqual([expect.objectContaining({ capturedBy: 'Dr QA Owner' })]);
  expect((await desk.post(at(`/patients/${priya.id}/forms/${intake.id}`), { answers })).json.error.code).toBe('ALREADY_DONE');

  // A patient who books online becomes one of the clinic's patients; desk bookings show in their My bookings.
  await publish(c);
  const patient = await newClient();
  await signInPatient(patient, '98450 20001');
  const time = await freeTime(patient, C.slug, svc.plain.id);
  const h = await hold(patient, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...time });
  const done = await patient.post(P(`/holds/${h.hold.id}/details`), { agree: true, details: { name: 'Meena Iyer', dateOfBirth: '1985-02-02', gender: 'Female' } }, { headers: h.headers });
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  const meena = (await desk.get(at('/patients/search?q=meena'))).json.patients;
  expect(meena).toEqual([expect.objectContaining({ name: 'Meena Iyer', mobile: '+91 98450 20001' })]);
  const viaDesk = await desk.post(at('/appointments'), { patientId: meena[0].id, serviceId: svc.plain.id, date: addDays(todayIn(), 6), time: '15:00', notify: false });
  expect(viaDesk.status).toBe(201);
  const mine = (await patient.get(P('/bookings'))).json;
  expect(mine.upcoming.map((b) => b.ref)).toContain(viaDesk.json.appointments[0].ref);
  // A portal patient's mobile and email stay the account's.
  const edit = await desk.put(at(`/patients/${meena[0].id}`), { firstName: 'Meena', lastName: 'Iyer', dateOfBirth: '1985-02-02', gender: 'Female', mobile: '98450 99999' });
  expect(edit.json.patient.mobile).toBe('+91 98450 20001');

  // Reception books and registers; without the calendar or patients in their role, they get a plain 403.
  const { client: anita } = await reception(newClient, desk);
  expect((await anita.get(at('/today'))).status).toBe(200);
  const byAnita = await anita.post(at('/appointments'), { patientId: priya.id, serviceId: svc.plain.id, date: addDays(todayIn(), 6), time: '09:00', notify: false });
  expect(byAnita.status).toBe(201);
  // Moving a booking inside the cancellation cutoff needs "Move bookings inside the cutoff" (FD-08).
  const lateOne = byAnita.json.appointments[0];
  await q(`UPDATE appointments SET starts_at = now() + interval '1 hour', ends_at = now() + interval '90 minutes', busy_until = now() + interval '90 minutes', overlap_ok = true WHERE id = $1`, [lateOne.id]);
  await q(`UPDATE clinic_roles SET settings = settings || '{"appointments.late_move": false}' WHERE clinic_id = $1 AND key = 'reception'`, [c.clinicId]);
  expect((await anita.get(at(`/desk/book?reschedule=${lateOne.id}`))).json.original).toMatchObject({ insideCutoff: true, mayMoveLate: false });
  const blocked = await anita.post(at('/appointments'), { patientId: priya.id, serviceId: svc.plain.id, date: addDays(todayIn(), 6), time: '10:00', rescheduleOf: lateOne.id, rescheduleReason: 'Patient asked' });
  expect(blocked.json.error.code).toBe('INSIDE_CUTOFF');
  await q(`UPDATE clinic_roles SET settings = settings || '{"calendar.view": "none", "patients.view": "none", "appointments.manage": "none"}' WHERE clinic_id = $1 AND key = 'reception'`, [c.clinicId]);
  for (const path of ['/today', '/calendar', '/patients', `/patients/${priya.id}`, '/desk/book']) {
    const res = await anita.get(at(path));
    expect(res.status, path).toBe(403);
    expect(res.json.error.code).toBe('FORBIDDEN');
  }
});
