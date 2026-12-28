// Patient portal through the API (P01–P10): opening the booking page, browsing, holding a time (no double booking),
// signing in with a code, confirming, deposits through the test payment provider (failed, paid, too late), My
// bookings with cancel and reschedule, the waiting list, and profile & family.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn, watchOutbox } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, PATIENT_PASSWORD, freeTime, hold, makeBookable, publish, bookingCodeIn, removePatients, signInPatient, verifyEmail } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Portal Dental', slug: 'qa-e2e-portal', ownerEmail: 'qa-portal-owner@example.test' };
const MOBILES = ['+91 98450 10001', '+91 98450 10002'];
const PRIYA = '98450 10001';
const RAVI = '98450 10002';
let adminSecret;
let c;
let svc;

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
});

const details = (extra = {}) => ({ agree: true, details: { name: 'Priya Sharma', dateOfBirth: '1990-05-14', gender: 'Female', allergies: 'Penicillin' }, reason: 'Sensitivity', ...extra });

test('the clinic turns its booking page on; patients find it and see services, practitioners and times', async ({ newClient }) => {
  const owner = await newClient();
  expect((await owner.post(`/api/clinic/${C.slug}/auth/login`, { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await owner.post(`/api/clinic/${C.slug}/auth/mfa`, { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  const patient = await newClient();

  // Off: listed, but no booking.
  let found = await patient.get(P(`/clinics?q=${encodeURIComponent('qa portal')}`));
  expect(found.json.clinics).toEqual([expect.objectContaining({ slug: C.slug, published: false })]);
  expect((await patient.get(P(`/c/${C.slug}/services`))).error.code).toBe('NOT_PUBLISHED');

  // Can't open it while no practitioner offers an online service.
  await q('UPDATE clinic_users SET service_ids = $2 WHERE id = $1', [c.ownerId, []]);
  let setup = await owner.get(`/api/clinic/${C.slug}/setup`);
  expect(setup.json.overview.booking).toEqual(expect.objectContaining({ live: false, blocked: expect.stringContaining('No practitioner') }));
  expect((await owner.put(`/api/clinic/${C.slug}/setup/booking-page`, { live: true })).error.code).toBe('CANT_PUBLISH');
  svc = await makeBookable(c);
  const opened = await owner.put(`/api/clinic/${C.slug}/setup/booking-page`, { live: true });
  expect(opened.status, JSON.stringify(opened.json)).toBe(200);
  setup = await owner.get(`/api/clinic/${C.slug}/setup`);
  expect(setup.json.overview.booking).toEqual(expect.objectContaining({ live: true, blocked: null }));
  expect(setup.json.checklist.items.find((i) => i.key === 'booking_published')).toEqual(expect.objectContaining({ done: true, soon: false }));

  found = await patient.get(P('/clinics?q=bengaluru&specialty=dental'));
  const card = found.json.clinics.find((x) => x.slug === C.slug);
  expect(card).toEqual(expect.objectContaining({ published: true, bookable: true, deposits: true, next: expect.any(String), distanceKm: null }));

  // Near me: with the patient's location, clinics come nearest first, each with its distance; a bad location is ignored.
  await q('UPDATE clinics SET latitude = 12.9716, longitude = 77.5946 WHERE id = $1', [c.clinicId]);
  const nearby = (await patient.get(P('/clinics?q=&lat=12.98&lng=77.6'))).json.clinics.filter((x) => x.published);
  expect(nearby.find((x) => x.slug === C.slug).distanceKm).toBeCloseTo(1.1, 1);
  const distances = nearby.map((x) => x.distanceKm);
  const placed = distances.filter((d) => d != null);
  expect(distances.slice(0, placed.length), 'clinics with a location come first').toEqual(placed);
  expect(placed, 'nearest first').toEqual([...placed].sort((a, b) => a - b));
  const ignored = (await patient.get(P(`/clinics?q=${encodeURIComponent('qa portal')}&lat=abc&lng=77.6`))).json.clinics;
  expect(ignored.find((x) => x.slug === C.slug).distanceKm).toBeNull();

  const services = await patient.get(P(`/c/${C.slug}/services`));
  expect(services.json.clinic).toEqual(expect.objectContaining({ name: C.name, todayHours: '09:00 to 18:00' }));
  expect(services.json.services.find((s) => s.id === svc.withDeposit.id)).toEqual(expect.objectContaining({ deposit: 300, price: 4500, online: true, practitioners: 1 }));

  // A service not booked online isn't listed, and can't be held.
  await q('UPDATE clinic_services SET online_booking = false WHERE id = $1', [svc.plain.id]);
  expect((await patient.get(P(`/c/${C.slug}/services`))).json.services.find((s) => s.id === svc.plain.id)).toBeUndefined();
  expect((await patient.get(P(`/c/${C.slug}/services/${svc.plain.id}/practitioners`))).error.code).toBe('NOT_ONLINE');
  await q('UPDATE clinic_services SET online_booking = true WHERE id = $1', [svc.plain.id]);
  // A service of a specialty the clinic no longer offers (removed in Clinic profile) isn't listed or bookable; it stays saved,
  // and offering the specialty again brings it back.
  const listed = async () => (await patient.get(P(`/c/${C.slug}/services`))).json.services.map((s) => s.id);
  const [{ specialties }] = await q('SELECT specialties FROM clinics WHERE id = $1', [c.clinicId]);
  const spot = await freeTime(patient, C.slug, svc.plain.id);
  await q("UPDATE clinic_services SET specialty = 'dermatology' WHERE id = $1", [svc.plain.id]);
  expect(await listed()).not.toContain(svc.plain.id);
  const refused = await patient.post(P(`/c/${C.slug}/holds`), { serviceId: svc.plain.id, practitionerId: 'any', ...spot });
  expect(refused.status, JSON.stringify(refused.json)).toBeGreaterThanOrEqual(400);
  await q("UPDATE clinics SET specialties = specialties || '{dermatology}' WHERE id = $1", [c.clinicId]);
  expect(await listed()).toContain(svc.plain.id);
  expect((await patient.get(P(`/c/${C.slug}/services`))).json.services.find((s) => s.id === svc.plain.id).specialty).toBe('Dermatology');
  await q('UPDATE clinics SET specialties = $2 WHERE id = $1', [c.clinicId, specialties]);
  await q("UPDATE clinic_services SET specialty = 'dental' WHERE id = $1", [svc.plain.id]);

  const who = await patient.get(P(`/c/${C.slug}/services/${svc.plain.id}/practitioners`));
  expect(who.json.practitioners).toEqual([expect.objectContaining({ id: c.ownerId, name: 'Dr. QA Owner', initials: 'QO', next: expect.any(String) })]);

  // A holiday shows in the day strip; times step by duration + buffer.
  const days = await patient.get(P(`/c/${C.slug}/services/${svc.plain.id}/days?practitioner=any`));
  const holidayDate = days.json.days[3].date;
  await q(`INSERT INTO clinic_holidays (clinic_id, day, name) VALUES ($1, $2, 'Founders day')`, [c.clinicId, holidayDate]);
  const again = await patient.get(P(`/c/${C.slug}/services/${svc.plain.id}/days?practitioner=any`));
  expect(again.json.days[3]).toEqual(expect.objectContaining({ status: 'holiday', holiday: 'Founders day' }));
  const tomorrow = days.json.days[1].date;
  const times = await patient.get(P(`/c/${C.slug}/services/${svc.plain.id}/times?practitioner=${c.ownerId}&date=${tomorrow}`));
  expect(times.json.times[0]).toEqual({ time: '09:00', free: true, part: 'Morning' });
  expect(times.json.times.some((t) => t.part === 'Afternoon')).toBe(true);

  // Turning it off again.
  expect((await owner.put(`/api/clinic/${C.slug}/setup/booking-page`, { live: false })).json.live).toBe(false);
  expect((await patient.get(P(`/c/${C.slug}/services`))).error.code).toBe('NOT_PUBLISHED');
});

test('a held time is not offered to anyone else; a first booking makes the account; sign in with email and password', async ({ newClient }) => {
  await publish(c);
  const priya = await newClient();
  const other = await newClient();
  const slot = await freeTime(priya, C.slug, svc.plain.id);
  const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...slot });
  expect(h.hold).toEqual(expect.objectContaining({ status: 'held', time: slot.time, practitioner: null, deposit: 0, clinic: expect.objectContaining({ slug: C.slug }) }));
  expect(h.hold.secondsLeft).toBeGreaterThan(590);

  // Taken for everyone else; still free for the holder (going back to change the time).
  const theirs = await other.get(P(`/c/${C.slug}/services/${svc.plain.id}/times?practitioner=any&date=${slot.date}`));
  expect(theirs.json.times.find((t) => t.time === slot.time).free).toBe(false);
  expect((await other.post(P(`/c/${C.slug}/holds`), { serviceId: svc.plain.id, practitionerId: 'any', ...slot })).error.code).toBe('TAKEN');
  const mine = await priya.get(P(`/c/${C.slug}/services/${svc.plain.id}/times?practitioner=any&date=${slot.date}&hold=${h.hold.id}`), { headers: h.headers });
  expect(mine.json.times.find((t) => t.time === slot.time).free).toBe(true);
  // Someone without the token can't see or use the hold.
  expect((await other.get(P(`/holds/${h.hold.id}`))).error.code).toBe('HOLD_NOT_FOUND');

  // A first booking needs no sign-in: the email and mobile on the form make the account.
  const guestDetails = (extra = {}) => details({ details: { ...details().details, mobile: PRIYA }, email: 'qa-priya@example.test', ...extra });
  const needs = await priya.post(P(`/holds/${h.hold.id}/details`), details(), { headers: h.headers });
  expect(needs.error.fields).toEqual(expect.objectContaining({ email: expect.any(String), mobile: expect.any(String) }));
  expect((await priya.post(P(`/holds/${h.hold.id}/details`), guestDetails({ email: 'not-an-email' }), { headers: h.headers })).error.fields.email).toBeTruthy();
  expect((await priya.post(P(`/holds/${h.hold.id}/details`), guestDetails({ agree: false }), { headers: h.headers })).error.fields.agree).toBeTruthy();
  expect((await priya.post(P(`/holds/${h.hold.id}/details`), guestDetails({ patientId: 'new', newMember: { name: 'Kid' } }), { headers: h.headers })).error.code).toBe('SIGN_IN');
  // The email is verified first: a code sent to it, typed back. Wrong ones are refused, and only this booking's counts.
  const EMAIL = 'qa-priya@example.test';
  const say = (path, body, who = priya, headers = h.headers) => who.post(P(`/holds/${h.hold.id}/${path}`), body, { headers });
  expect((await priya.post(P(`/holds/${h.hold.id}/details`), guestDetails(), { headers: h.headers })).error.fields).toEqual({ email: expect.stringContaining('Verify your email') });
  expect((await say('email-code', { email: 'nope' })).error.fields.email).toBe('Enter a valid email address');
  expect((await say('email-code', { email: EMAIL }, other, {})).error.code).toBe('HOLD_NOT_FOUND');
  const codes = watchOutbox();
  expect((await say('email-code', { email: ' QA-Priya@example.test ' })).json).toEqual({ sentTo: EMAIL, resendAfter: 30 });
  expect((await say('email-code', { email: EMAIL })).error).toMatchObject({ code: 'TOO_SOON', resendAfter: expect.any(Number) });
  const code = bookingCodeIn(codes, EMAIL);
  expect(code).toMatch(/^\d{6}$/);
  const bad = code === '000000' ? '111111' : '000000';
  expect((await say('email-verify', { email: EMAIL, code: '12' })).error.fields.code).toBe('Enter the 6-digit code');
  for (let i = 0; i < 5; i++) expect((await say('email-verify', { email: EMAIL, code: bad })).error.fields.code).toContain('doesn’t match');
  expect((await say('email-verify', { email: EMAIL, code })).error.fields.code).toBe('Too many tries. Send a new code.');
  await q("UPDATE patient_otps SET created_at = created_at - interval '1 minute' WHERE destination = $1", [EMAIL]);
  await verifyEmail(priya, h, EMAIL);
  expect((await say('email-code', { email: EMAIL })).json).toEqual({ verified: true });
  // Verified for that address only.
  expect((await priya.post(P(`/holds/${h.hold.id}/details`), guestDetails({ email: 'qa-other@example.test' }), { headers: h.headers })).error.fields.email).toContain('Verify your email');

  const outbox = watchOutbox();
  const booked = await priya.post(P(`/holds/${h.hold.id}/details`), guestDetails({ reminders: { whatsapp: true, sms: true } }), { headers: h.headers });
  expect(booked.status, JSON.stringify(booked.json)).toBe(200);
  expect(booked.json.next).toBe('confirmed');
  expect(booked.json.session).toBeUndefined();
  // The welcome email: where to sign in, the email and the password.
  const welcome = outbox.to('qa-priya@example.test').find((m) => m.includes('Your password: '));
  expect(welcome).toContain('/my/sign-in');
  const temp = welcome.match(/Your password: (\S+)/)[1];
  expect(temp).toHaveLength(10);
  // She is signed in now, and nothing asks her for a new password: her booking is there, and the emailed password signs her in elsewhere.
  expect((await priya.get(P('/me'))).json.signedIn).toBe(true);
  expect((await priya.get(P('/bookings'))).json.upcoming.map((b) => b.id)).toContain(h.hold.id);
  expect((await priya.get(P(`/holds/${h.hold.id}`))).json.hold.newAccount).toBe(true);
  const elsewhere = await newClient();
  expect((await elsewhere.post(P('/auth/login'), { email: 'qa-priya@example.test', password: temp })).json).toEqual({ ok: true });
  expect((await elsewhere.get(P('/bookings'))).json.upcoming.map((b) => b.id)).toContain(h.hold.id);
  // Changing it is her choice, and needs the emailed one.
  expect((await priya.put(P('/me/password'), { password: 'Priya#Own2026' })).error.fields.current).toBe('Enter your current password');
  expect((await priya.put(P('/me/password'), { current: temp, password: 'short' })).error.fields.password).toBeTruthy();
  expect((await priya.put(P('/me/password'), { current: temp, password: 'Priya#Own2026' })).status).toBe(200);
  expect((await priya.get(P(`/holds/${h.hold.id}`))).json.hold.newAccount).toBe(false);
  // Sign-in is by email and password; the emailed one no longer works, and five wrong tries lock it for a while.
  const fresh = await newClient();
  expect((await fresh.post(P('/auth/login'), { email: 'qa-priya@example.test', password: temp })).error.code).toBe('BAD_LOGIN');
  const signedIn = await fresh.post(P('/auth/login'), { email: 'QA-Priya@example.test', password: 'Priya#Own2026' });
  expect(signedIn.json).toEqual({ ok: true });
  expect((await fresh.get(P('/me'))).json.signedIn).toBe(true);
  // Once the password is her own, changing it (Profile) needs the current one, sent as current.
  expect((await fresh.put(P('/me/password'), { password: 'Priya#Next2026' })).error.fields.current).toBe('Enter your current password');
  expect((await fresh.put(P('/me/password'), { current: 'not-it-at-all', password: 'Priya#Next2026' })).error.fields.current).toBe('That isn’t your current password');
  expect((await fresh.put(P('/me/password'), { current: 'Priya#Own2026', password: 'Priya#Next2026' })).status).toBe(200);
  // Forgot password: a link by email; it works once and signs her in.
  const resetBox = watchOutbox();
  const forgot = await other.post(P('/auth/forgot'), { email: 'qa-priya@example.test' });
  expect(forgot.status).toBe(200);
  expect((await other.post(P('/auth/forgot'), { email: 'nobody@example.test' })).status).toBe(200);
  const link = resetBox.to('qa-priya@example.test').at(-1).match(/\/my\/reset-password\?token=([A-Za-z0-9_-]+)/)[1];
  const reset = await newClient();
  expect((await reset.post(P('/auth/reset'), { token: link, password: 'Priya#Reset26' })).status).toBe(200);
  expect((await reset.get(P('/me'))).json.signedIn).toBe(true);
  expect((await reset.post(P('/auth/reset'), { token: link, password: 'Priya#Again26' })).error.code).toBe('LINK_EXPIRED');
  // A reset signs out the other sessions.
  expect((await fresh.get(P('/me'))).json.signedIn).toBe(false);
  expect((await priya.get(P('/me'))).json.signedIn).toBe(false);
  expect((await priya.post(P('/auth/login'), { email: 'qa-priya@example.test', password: 'Priya#Reset26' })).status).toBe(200);
  // Another first booking with the same email is told to sign in instead.
  const slot2 = await freeTime(other, C.slug, svc.plain.id, { n: 3 });
  const h2 = await hold(other, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...slot2 });
  const dup = await other.post(P(`/holds/${h2.hold.id}/details`), guestDetails({ details: { ...details().details, mobile: RAVI } }), { headers: h2.headers });
  expect(dup.error.code).toBe('ACCOUNT_EXISTS');
  expect((await other.post(P(`/holds/${h2.hold.id}/email-code`), { email: EMAIL }, { headers: h2.headers })).error.code).toBe('ACCOUNT_EXISTS');
  // An old code, and more than five an hour to one address, are refused.
  const NEW = 'qa-late@example.test';
  const late = watchOutbox();
  const ask = () => other.post(P(`/holds/${h2.hold.id}/email-code`), { email: NEW }, { headers: h2.headers });
  expect((await ask()).status).toBe(200);
  await q("UPDATE patient_otps SET expires_at = now() - interval '1 second' WHERE destination = $1", [NEW]);
  expect((await other.post(P(`/holds/${h2.hold.id}/email-verify`), { email: NEW, code: bookingCodeIn(late, NEW) }, { headers: h2.headers })).error.fields.code).toContain('expired');
  for (let i = 0; i < 4; i++) {
    await q("UPDATE patient_otps SET created_at = created_at - interval '1 minute' WHERE destination = $1", [NEW]);
    expect((await ask()).status).toBe(200);
  }
  await q("UPDATE patient_otps SET created_at = created_at - interval '1 minute' WHERE destination = $1", [NEW]);
  expect((await ask()).error.code).toBe('TOO_MANY');
  await other.del(P(`/holds/${h2.hold.id}`), { headers: h2.headers });
  expect(booked.json.hold).toEqual(expect.objectContaining({ status: 'confirmed', ref: expect.stringMatching(/^CDD-\d+$/), practitioner: 'Dr. QA Owner', patient: 'Priya Sharma' }));

  const appt = await one('SELECT * FROM appointments WHERE id = $1', [h.hold.id]);
  expect(appt).toEqual(expect.objectContaining({ status: 'confirmed', reason: 'Sensitivity', hold_token_hash: null }));
  expect(appt.intake).toEqual({ allergies: 'Penicillin', conditions: '' });
  // Confirmation once, on her first chosen channel (WhatsApp).
  const sent2 = await q(`SELECT channel, recipient FROM message_log WHERE template = 'booking_confirmed' AND clinic_id = $1 ORDER BY channel`, [c.clinicId]);
  expect(sent2).toEqual([{ channel: 'whatsapp', recipient: MOBILES[0] }]);
  expect((await q('SELECT kind FROM patient_consents WHERE account_id = $1 ORDER BY kind', [appt.account_id])).map((r) => r.kind)).toEqual(['cancellation', 'privacy', 'terms']);

  const me = await priya.get(P('/me'));
  expect(me.json).toEqual(expect.objectContaining({ signedIn: true, self: expect.objectContaining({ name: 'Priya Sharma', patientNo: expect.stringMatching(/^CDD-P-\d{5}$/) }) }));
  expect(me.json.account).toEqual(expect.objectContaining({ mobile: MOBILES[0], email: 'qa-priya@example.test', prefs: expect.objectContaining({ whatsapp: true, sms: true }) }));

  const list = await priya.get(P('/bookings'));
  expect(list.json.upcoming).toEqual([expect.objectContaining({ ref: booked.json.hold.ref, service: svc.plain.name, forSelf: true, canReschedule: true, insideCutoff: false })]);
  expect((await priya.get(P(`/bookings/${h.hold.id}/calendar.ics`))).status).toBe(200);
  expect((await other.get(P('/bookings'))).error.code).toBe('SIGNED_OUT');
});

test('deposits: a declined payment keeps the hold, a paid one confirms; cancelling in time refunds it', async ({ newClient }) => {
  await publish(c);
  const priya = await newClient();
  await signInPatient(priya, PRIYA);
  const slot = await freeTime(priya, C.slug, svc.withDeposit.id);
  const h = await hold(priya, C.slug, { serviceId: svc.withDeposit.id, practitionerId: c.ownerId, ...slot });
  expect(h.hold).toEqual(expect.objectContaining({ deposit: 300, price: 4500, practitioner: 'Dr. QA Owner' }));

  // For a new family member.
  const d = await priya.post(P(`/holds/${h.hold.id}/details`), { agree: true, patientId: 'new', newMember: { relation: 'child', name: 'Aarav Sharma', dateOfBirth: '2016-03-02', gender: 'Male' } }, { headers: h.headers });
  expect(d.json.next).toBe('deposit');
  const pay = d.json.hold.payment;
  expect(pay).toEqual(expect.objectContaining({ status: 'created', amount: 300 }));
  expect(d.json.hold.patient).toBe('Aarav Sharma');

  expect((await priya.post(P(`/payments/${pay.id}/checkout`))).json.url).toBe(`/pay/test/${pay.id}`);
  expect((await priya.post(P(`/test-gateway/${pay.id}`), { outcome: 'failed' })).json.status).toBe('failed');
  expect((await priya.get(P(`/holds/${h.hold.id}`))).json.hold).toEqual(expect.objectContaining({ status: 'held', payment: expect.objectContaining({ status: 'failed' }) }));

  // Pending: the hold is kept longer while the bank confirms.
  await q(`UPDATE appointments SET hold_expires_at = now() + interval '1 minute' WHERE id = $1`, [h.hold.id]);
  expect((await priya.post(P(`/test-gateway/${pay.id}`), { outcome: 'pending' })).json.status).toBe('pending');
  expect((await priya.get(P(`/holds/${h.hold.id}`))).json.hold.secondsLeft).toBeGreaterThan(14 * 60);

  const paid = await priya.post(P(`/test-gateway/${pay.id}`), { outcome: 'paid' });
  expect(paid.json.status).toBe('paid');
  expect((await priya.post(P(`/test-gateway/${pay.id}`), { outcome: 'paid' })).json.status).toBe('paid'); // twice: no change
  const done = (await priya.get(P(`/holds/${h.hold.id}`))).json.hold;
  expect(done).toEqual(expect.objectContaining({ status: 'confirmed', practitioner: 'Dr. QA Owner', payment: expect.objectContaining({ status: 'paid' }) }));
  const receipt = await priya.ctx.fetch(P(`/payments/${pay.id}/receipt`), { headers: { 'X-Requested-With': 'caredaydesk' } });
  expect(await receipt.text()).toMatch(/^Receipt RCP-\d{4}-0001\n[\s\S]*INR 300\.00 \(deposit\)[\s\S]*Patient: Aarav Sharma[\s\S]*Thank you for visiting QA Portal Dental$/);
  expect((await priya.get(P(`/payments/${pay.id}/receipt?format=json`))).json.lines[0]).toMatch(/^Receipt RCP-\d{4}-0001$/);

  const list = await priya.get(P('/bookings'));
  const b = list.json.upcoming[0];
  expect(b).toEqual(expect.objectContaining({ forSelf: false, patient: 'Aarav Sharma', deposit: expect.objectContaining({ amount: 300, status: 'paid' }) }));
  expect((await priya.post(P(`/bookings/${b.id}/cancel`), { reason: 'nope' })).error.fields.reason).toBeTruthy();
  expect((await priya.post(P(`/bookings/${b.id}/cancel`), { reason: 'Feeling better' })).json).toEqual({ depositOutcome: 'refund_pending', amount: 300 });
  let after = await priya.get(P('/bookings'));
  expect(after.json.upcoming).toEqual([]);
  expect(after.json.past[0]).toEqual(expect.objectContaining({ status: 'cancelled', deposit: expect.objectContaining({ status: 'paid' }) }));
  // The refund waits in the clinic's queue until a manager approves it with their 2-step code.
  const owner = await newClient();
  expect((await owner.post(`/api/clinic/${C.slug}/auth/login`, { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await owner.post(`/api/clinic/${C.slug}/auth/mfa`, { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  const queue = (await owner.get(`/api/clinic/${C.slug}/refunds`)).json.pending;
  expect(queue).toEqual([expect.objectContaining({ amount: 300, deposit: true, invoice: null, reason: 'Cancelled within policy' })]);
  const ok = await owner.post(`/api/clinic/${C.slug}/credit-notes/${queue[0].id}/decide`, { action: 'approve', code: await freshClinicCode(c.secret, c.ownerId) });
  expect(ok.json.status, JSON.stringify(ok.json)).toBe('refunded');
  after = await priya.get(P('/bookings'));
  expect(after.json.past[0]).toEqual(expect.objectContaining({ status: 'cancelled', deposit: expect.objectContaining({ status: 'refunded' }) }));
  // Booked and cancelled by the patient, in the clinic's audit trail.
  expect(await q(`SELECT action, actor_type FROM audit_log WHERE target_id = $1 AND action LIKE 'appointment.%' ORDER BY id`, [b.id])).toEqual([
    { action: 'appointment.booked', actor_type: 'patient' }, { action: 'appointment.cancel', actor_type: 'patient' },
  ]);
  // The freed time is bookable again.
  const free = await priya.get(P(`/c/${C.slug}/services/${svc.withDeposit.id}/times?practitioner=any&date=${slot.date}`));
  expect(free.json.times.find((t) => t.time === slot.time).free).toBe(true);
});

test('a payment after the hold ended is always refunded, whether the time is still free or taken', async ({ newClient }) => {
  await publish(c);
  const priya = await newClient();
  await signInPatient(priya, PRIYA);
  // Still free: refunded all the same (the time was released), and the patient is told.
  const s1 = await freeTime(priya, C.slug, svc.withDeposit.id);
  const h1 = await hold(priya, C.slug, { serviceId: svc.withDeposit.id, practitionerId: 'any', ...s1 });
  const d1 = await priya.post(P(`/holds/${h1.hold.id}/details`), details(), { headers: h1.headers });
  await q(`UPDATE appointments SET hold_expires_at = now() - interval '1 second' WHERE id = $1`, [h1.hold.id]);
  expect((await priya.post(P(`/test-gateway/${d1.json.hold.payment.id}`), { outcome: 'paid' })).json.status).toBe('refunded');
  expect((await one('SELECT status FROM appointments WHERE id = $1', [h1.hold.id])).status).not.toBe('confirmed');
  expect((await one(`SELECT count(*)::int AS n FROM message_queue WHERE key = 'late_refund' AND appointment_id = $1`, [h1.hold.id])).n).toBe(1);

  // Taken meanwhile by another hold: refunded in full, and the time is not booked twice.
  const slot = await freeTime(priya, C.slug, svc.withDeposit.id);
  const h = await hold(priya, C.slug, { serviceId: svc.withDeposit.id, practitionerId: 'any', ...slot });
  const d = await priya.post(P(`/holds/${h.hold.id}/details`), details(), { headers: h.headers });
  await q(`UPDATE appointments SET hold_expires_at = now() - interval '1 second' WHERE id = $1`, [h.hold.id]);
  expect((await priya.post(P(`/payments/${d.json.hold.payment.id}/checkout`))).error.code).toBe('HOLD_EXPIRED');
  const { practitioner_id: who } = await one('SELECT practitioner_id FROM appointments WHERE id = $1', [h.hold.id]);
  const other = await hold(priya, C.slug, { serviceId: svc.withDeposit.id, practitionerId: who, ...slot });
  expect((await priya.post(P(`/test-gateway/${d.json.hold.payment.id}`), { outcome: 'paid' })).json.status).toBe('refunded');
  await q(`UPDATE appointments SET status = 'released' WHERE id = $1`, [other.hold.id]);
  // A contradicting event on a settled payment, or one for an unknown payment, is refused and logged.
  expect((await priya.post(P(`/test-gateway/${d.json.hold.payment.id}`), { outcome: 'failed' })).json.status).toBe('refunded');
  expect((await priya.post(P('/test-gateway/00000000-0000-0000-0000-000000000000'), { outcome: 'paid' })).status).toBe(404);
  expect((await q(`SELECT meta->>'reason' AS r FROM audit_log WHERE action = 'payment.event_rejected' AND created_at > now() - interval '1 minute' ORDER BY id`)).map((x) => x.r))
    .toEqual(['Payment already settled', 'Unknown payment']);
  expect((await priya.get(P(`/holds/${h.hold.id}`))).json.hold).toEqual(expect.objectContaining({ status: 'expired', payment: expect.objectContaining({ status: 'refunded' }) }));
  expect((await priya.get(P('/bookings'))).json.upcoming).toEqual([]);
  // Details on an ended hold: pick a time again.
  expect((await priya.post(P(`/holds/${h.hold.id}/details`), details(), { headers: h.headers })).error.code).toBe('HOLD_EXPIRED');
});

test('rescheduling moves the booking with its deposit; inside the cutoff once only, and the deposit is kept on cancel', async ({ newClient }) => {
  await publish(c);
  const priya = await newClient();
  await signInPatient(priya, PRIYA);
  const first = await freeTime(priya, C.slug, svc.withDeposit.id);
  const h = await hold(priya, C.slug, { serviceId: svc.withDeposit.id, practitionerId: 'any', ...first });
  const d = await priya.post(P(`/holds/${h.hold.id}/details`), details(), { headers: h.headers });
  await priya.post(P(`/test-gateway/${d.json.hold.payment.id}`), { outcome: 'paid' });

  // The booking's own time counts as free while moving it; someone else can't move it.
  const extra = `&reschedule=${h.hold.id}`;
  const next = await freeTime(priya, C.slug, svc.withDeposit.id, { practitioner: c.ownerId, n: 1, extra });
  const ravi = await newClient();
  await signInPatient(ravi, RAVI);
  expect((await ravi.post(P(`/c/${C.slug}/holds`), { rescheduleOf: h.hold.id, ...next })).error.code).toBe('NOT_FOUND');
  const move = await hold(priya, C.slug, { rescheduleOf: h.hold.id, ...next });
  expect(move.hold).toEqual(expect.objectContaining({ deposit: 0, rescheduleOf: h.hold.id, patient: 'Priya Sharma' }));
  const moved = await priya.post(P(`/holds/${move.hold.id}/details`), {}, { headers: move.headers });
  expect(moved.json.next).toBe('confirmed');

  let list = (await priya.get(P('/bookings'))).json;
  expect(list.upcoming).toHaveLength(1);
  expect(list.past).toHaveLength(0); // the replaced booking isn't listed
  const b = list.upcoming[0];
  expect(b).toEqual(expect.objectContaining({ id: move.hold.id, time: next.time, deposit: expect.objectContaining({ amount: 300, status: 'paid' }) }));
  expect((await one('SELECT status, cancel_reason FROM appointments WHERE id = $1', [h.hold.id]))).toEqual({ status: 'cancelled', cancel_reason: 'Rescheduled' });

  // One free move (the default): a booking moved once can't be moved again online.
  const later = await freeTime(priya, C.slug, svc.withDeposit.id, { practitioner: c.ownerId, n: 3 });
  expect(list.upcoming[0]).toEqual(expect.objectContaining({ canReschedule: false, rescheduleNote: expect.stringContaining('already moved once') }));
  expect((await priya.post(P(`/c/${C.slug}/holds`), { rescheduleOf: b.id, ...later })).error.code).toBe('NO_MORE_MOVES');
  // The clinic's rules change: this booking keeps the ones it was made under.
  await q(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{booking_rules}', '{"freeCancellationHours": 10000, "rescheduleLimit": 3}') WHERE id = $1`, [c.clinicId]);
  list = (await priya.get(P('/bookings'))).json;
  expect(list.upcoming[0]).toEqual(expect.objectContaining({ insideCutoff: false, canReschedule: false }));
  // Made under a (huge) free-cancellation window: only the clinic can move it.
  await q(`UPDATE appointments SET terms = terms || '{"freeCancellationHours": 10000, "rescheduleLimit": 3}' WHERE id = $1`, [b.id]);
  list = (await priya.get(P('/bookings'))).json;
  expect(list.upcoming[0]).toEqual(expect.objectContaining({ insideCutoff: true, canReschedule: false }));
  expect((await priya.post(P(`/c/${C.slug}/holds`), { rescheduleOf: b.id, ...later })).error.code).toBe('CALL_CLINIC');
  expect((await priya.post(P(`/bookings/${b.id}/cancel`), { reason: 'Can’t make the time' })).json).toEqual({ depositOutcome: 'kept', amount: 300 });
});

test('booking rules: set once for the clinic; patients get the notice window, deposit, policy and waiting list from them', async ({ newClient }) => {
  const owner = await newClient();
  expect((await owner.post(`/api/clinic/${C.slug}/auth/login`, { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await owner.post(`/api/clinic/${C.slug}/auth/mfa`, { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  const R = `/api/clinic/${C.slug}/booking-rules`;

  const start = (await owner.get(R)).json;
  expect(start.rules).toEqual(expect.objectContaining({ minNoticeHours: 2, maxDaysAhead: 60, depositMode: 'none', freeCancellationHours: 24, rescheduleLimit: 1, waitlist: true }));
  expect(start.rules.policy).toBe('Free cancellation up to 1 day before. After that, or if you miss the visit, any deposit is kept. You can move a booking online once, until then.');
  expect(start.options.minNoticeHours).toContain(0);
  let setup = (await owner.get(`/api/clinic/${C.slug}/setup`)).json.overview.sections.find((s) => s.key === 'booking');
  expect(setup).toEqual(expect.objectContaining({ done: true, detail: '2 h notice · free cancel until 24 h before' })); // the starter rules

  const rules = { minNoticeHours: 0, maxDaysAhead: 7, checkoutHoldMinutes: 5, depositMode: 'percent', depositValue: 20, freeCancellationHours: 4, lateCancel: 'refund', rescheduleLimit: 0, waitlist: false };
  expect((await owner.put(R, { ...rules, depositValue: null })).error.fields).toEqual({ depositValue: 'Enter the percentage' });
  expect((await owner.put(R, { ...rules, depositValue: 150 })).error.fields).toEqual({ depositValue: 'Use a percentage up to 100' });
  expect((await owner.put(R, { ...rules, minNoticeHours: 3 })).error.fields).toEqual({ minNoticeHours: 'Choose the minimum notice' });
  const saved = (await owner.put(R, rules)).json;
  expect(saved.changed).toEqual(['Minimum notice', 'Book up to', 'Slot hold', 'Deposit', 'Free cancel until', 'Late cancel or no-show', 'Patient reschedules', 'Waiting list']);
  expect(saved.rules.policy).toBe('Free cancellation up to 4 hours before. After that, any deposit is still refunded. To move a booking, call the clinic.');
  expect((await owner.put(R, rules)).json.changed).toEqual([]);
  setup = (await owner.get(`/api/clinic/${C.slug}/setup`)).json.overview.sections.find((s) => s.key === 'booking');
  expect(setup).toEqual(expect.objectContaining({ done: true, detail: '0 h notice · free cancel until 4 h before · 20% deposit' }));
  expect(await one(`SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND meta->>'section' = 'Booking rules'`, [c.clinicId])).toEqual({ n: 1 });

  await q(`UPDATE clinic_users SET role = 'reception' WHERE id = $1`, [c.ownerId]);
  try {
    expect((await owner.put(R, rules)).status).toBe(403);
  } finally {
    await q(`UPDATE clinic_users SET role = 'owner' WHERE id = $1`, [c.ownerId]);
  }

  // What patients get.
  await publish(c);
  const priya = await newClient();
  const info = (await priya.get(P(`/c/${C.slug}/services`))).json;
  expect(info.clinic.rules).toEqual(expect.objectContaining({ holdMinutes: 5, maxDaysAhead: 7, waitlist: false, policy: saved.rules.policy }));
  expect(info.services.find((s) => s.id === svc.plain.id).deposit).toBe(100); // 20% of ₹500
  expect(info.services.find((s) => s.id === svc.withDeposit.id).deposit).toBe(300); // the service's own deposit wins
  const days = (await priya.get(P(`/c/${C.slug}/services/${svc.plain.id}/days?practitioner=any`))).json.days;
  expect(days.filter((d) => d.status === 'open').length).toBeLessThanOrEqual(8);
  expect(days.slice(8).every((d) => d.status === 'closed')).toBe(true);
  const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...(await freeTime(priya, C.slug, svc.plain.id)) });
  expect(h.hold).toEqual(expect.objectContaining({ deposit: 100, rules: expect.objectContaining({ holdMinutes: 5, policy: saved.rules.policy }) }));
  await signInPatient(priya, PRIYA);
  expect((await priya.post(P(`/c/${C.slug}/waitlist`), { serviceId: svc.plain.id })).error.code).toBe('NO_WAITLIST');

  // Without a connected payment gateway (A02.8) no deposit is taken online.
  const d = await priya.post(P(`/holds/${h.hold.id}/details`), details(), { headers: h.headers });
  expect(d.json.next).toBe('deposit');
  expect((await owner.put(`/api/clinic/${C.slug}/payments/online`, { connected: false })).json.gateway.connected).toBe(false);
  expect((await priya.post(P(`/payments/${d.json.hold.payment.id}/checkout`))).error.code).toBe('NO_ONLINE_PAYMENTS');
  const after = (await priya.get(P(`/c/${C.slug}/services`))).json.services;
  expect(after.map((s) => s.deposit)).toEqual(after.map(() => 0));
});

test('waiting list, profile, family members, preferences and data export', async ({ newClient }) => {
  await publish(c);
  const priya = await newClient();
  expect((await priya.get(P('/me'))).json).toEqual({ signedIn: false, genders: ['Female', 'Male'] });
  await signInPatient(priya, PRIYA);

  const joined = await priya.post(P(`/c/${C.slug}/waitlist`), { serviceId: svc.plain.id, practitionerId: c.ownerId });
  expect(joined.status).toBe(201);
  expect((await priya.post(P(`/c/${C.slug}/waitlist`), { serviceId: svc.plain.id, practitionerId: c.ownerId })).json.already).toBe(true);
  let list = (await priya.get(P('/bookings'))).json;
  expect(list.waiting).toEqual([expect.objectContaining({ id: joined.json.id, service: svc.plain.name, practitioner: 'Dr. QA Owner' })]);
  expect((await priya.del(P(`/waitlist/${joined.json.id}`))).status).toBe(200);
  list = (await priya.get(P('/bookings'))).json;
  expect(list.waiting).toEqual([]);

  expect((await priya.put(P('/me'), { name: 'P', email: 'bad' })).error.fields).toEqual(expect.objectContaining({ name: expect.any(String) }));
  const saved = await priya.put(P('/me'), { name: 'Priya Sharma', dateOfBirth: '1990-05-14', gender: 'Female', address: '14 MG Road', email: 'qa-priya@example.test', currentPassword: PATIENT_PASSWORD });
  expect(saved.json.self).toEqual(expect.objectContaining({ name: 'Priya Sharma', address: '14 MG Road', age: expect.any(Number) }));

  // Booking for herself keeps the saved address.
  const slot = await freeTime(priya, C.slug, svc.plain.id);
  const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...slot });
  await priya.post(P(`/holds/${h.hold.id}/details`), details(), { headers: h.headers });
  expect((await priya.get(P('/me'))).json.self.address).toBe('14 MG Road');

  // Her own mobile, with its country code: required, checked against that country, kept when a page sends none. The
  // number she signs in with stays as it was.
  const me = { name: 'Priya Sharma', dateOfBirth: '1990-05-14', gender: 'Female', address: '14 MG Road' };
  expect((await priya.put(P('/me'), { ...me, mobile: '' })).error.fields).toEqual({ mobile: 'Enter your mobile number' });
  expect((await priya.put(P('/me'), { ...me, mobile: '+91 12345' })).error.fields.mobile).toEqual(expect.any(String));
  expect((await priya.put(P('/me'), { ...me, mobile: '+44 7911 123456' })).json.self.mobile).toBe('+44 7911 123456');
  expect((await priya.put(P('/me'), me)).json.self.mobile).toBe('+44 7911 123456');
  expect((await priya.get(P('/me'))).json.account.mobile).toBe(MOBILES[0]);
  // A booking for herself with the box emptied is refused with the other missing fields.
  const h2 = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...(await freeTime(priya, C.slug, svc.plain.id)) });
  const noMobile = await priya.post(P(`/holds/${h2.hold.id}/details`), { ...details(), details: { ...me, mobile: '' } }, { headers: h2.headers });
  expect(noMobile.json.error.fields).toEqual({ mobile: 'Enter your mobile number' });
  await priya.del(P(`/holds/${h2.hold.id}`), { headers: h2.headers });
  // A family member's is optional (messages then go to hers).
  const withMobile = await priya.post(P('/me/family'), { name: 'Meera Sharma', relation: 'parent', dateOfBirth: '1962-01-20', gender: 'Female', mobile: '+91 98450 22222' });
  expect(withMobile.json.person.mobile).toBe('+91 98450 22222');
  expect((await priya.put(P(`/me/family/${withMobile.json.person.id}`), { name: 'Meera Sharma', relation: 'parent', dateOfBirth: '1962-01-20', gender: 'Female', mobile: '' })).json.person.mobile).toBe('');
  expect((await priya.del(P(`/me/family/${withMobile.json.person.id}`))).status).toBe(200);

  expect((await priya.post(P('/me/family'), { name: 'Aarav', relation: 'cousin' })).error.fields).toEqual(expect.objectContaining({ relation: expect.any(String), dateOfBirth: 'Enter the date of birth', gender: 'Choose the gender' }));
  const kid = await priya.post(P('/me/family'), { name: 'Aarav Sharma', relation: 'child', dateOfBirth: '2016-03-02', gender: 'Male' });
  expect(kid.json.person).toEqual(expect.objectContaining({ relationLabel: 'Child', age: expect.any(Number) }));
  // A child has the account holder as guardian.
  expect(await one('SELECT guardian_id AS g FROM patients WHERE id = $1', [kid.json.person.id])).toEqual({ g: saved.json.self.id });
  const edited = await priya.put(P(`/me/family/${kid.json.person.id}`), { name: 'Aarav S. Sharma', relation: 'child', dateOfBirth: '2016-03-02', gender: 'Male', allergies: 'Peanuts' });
  expect(edited.json.person).toEqual(expect.objectContaining({ name: 'Aarav S. Sharma', allergies: 'Peanuts' }));
  const ravi = await newClient();
  await signInPatient(ravi, RAVI);
  expect((await ravi.del(P(`/me/family/${kid.json.person.id}`))).status).toBe(404);
  expect((await priya.del(P(`/me/family/${kid.json.person.id}`))).status).toBe(200);
  expect((await priya.get(P('/me'))).json.family).toEqual([]);

  expect((await priya.put(P('/me/prefs'), { whatsapp: false, followups: false, bogus: true })).json.prefs).toEqual({ whatsapp: false, sms: false, email: true, followups: false });
  const data = await priya.get(P('/me/export'));
  expect(data.json).toEqual(expect.objectContaining({ account: expect.objectContaining({ mobile: MOBILES[0] }), bookings: [expect.objectContaining({ status: 'confirmed' })] }));
  expect((await priya.post(P('/me/close'))).status).toBe(200);
  expect((await priya.get(P('/me'))).json.account.closeRequestedAt).toBeTruthy();

  expect((await priya.post(P('/auth/sign-out'))).status).toBe(200);
  expect((await priya.get(P('/me'))).json).toEqual({ signedIn: false, genders: ['Female', 'Male'] });
});

test('clinic forms: due on the booking, filled in and signed once, or again for each procedure or a new version', async ({ newClient }) => {
  await publish(c);
  const owner = await newClient();
  expect((await owner.post(`/api/clinic/${C.slug}/auth/login`, { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await owner.post(`/api/clinic/${C.slug}/auth/mfa`, { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  const forms = (await owner.get(`/api/clinic/${C.slug}/forms`)).json.forms;
  const ready = (f, patch = {}) => owner.put(`/api/clinic/${C.slug}/forms/${f.id}`, {
    title: f.title, kind: f.kind, specialty: f.specialty, timing: f.timing, body: f.body, questions: f.questions, status: 'ready', ...patch,
  });
  for (const f of forms) expect((await ready(f)).status).toBe(200);
  const [intake, privacy, dental] = forms;

  const priya = await newClient();
  await signInPatient(priya, PRIYA);
  const book = async (n) => {
    const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...(await freeTime(priya, C.slug, svc.plain.id, { n })) });
    expect((await priya.post(P(`/holds/${h.hold.id}/details`), details(), { headers: h.headers })).json.next).toBe('confirmed');
    return h.hold.id;
  };
  const first = await book(0);
  const due = async (id) => (await priya.get(P('/bookings'))).json.upcoming.find((x) => x.id === id).forms.map((f) => f.title);
  expect(await due(first)).toEqual(['General intake form', 'Privacy notice', 'Dental procedure consent']);

  const url = (id, f) => P(`/bookings/${id}/forms/${f.id}`);
  const page = (await priya.get(url(first, intake))).json;
  expect(page).toMatchObject({ form: { title: 'General intake form', kind: 'intake', version: 'v1' }, booking: { patient: 'Priya Sharma' }, done: false });
  expect((await priya.post(url(first, intake), { answers: [] })).error.fields).toEqual({
    'answers.0': 'Answer this question', 'answers.1': 'Answer this question', 'answers.5': 'Answer this question',
  });
  const answers = ['Tooth pain', 'Penicillin', '', '', 'maybe', 'Ravi 98450 10002'];
  expect((await priya.post(url(first, intake), { answers })).error.fields).toEqual({ 'answers.4': 'Choose yes or no' });
  answers[4] = 'no';
  expect((await priya.post(url(first, intake), { answers })).json.remaining.map((f) => f.title)).toEqual(['Privacy notice', 'Dental procedure consent']);
  expect((await priya.post(url(first, intake), { answers })).error.code).toBe('ALREADY_DONE');

  expect((await priya.post(url(first, privacy), {})).error.fields).toEqual({ agree: 'Tick to agree', signedName: 'Type your full name to sign' });
  expect((await priya.post(url(first, privacy), { agree: true, signedName: 'Priya  Sharma' })).status).toBe(201);
  await priya.post(url(first, dental), { agree: true, signedName: 'Priya Sharma' });
  expect(await due(first)).toEqual([]);
  const exported = (await priya.get(P('/me/export'))).json.forms;
  expect(exported.map((f) => [f.title, f.signed_name, f.clinic])).toEqual([
    ['General intake form', null, C.name], ['Privacy notice', 'Priya Sharma', C.name], ['Dental procedure consent', 'Priya Sharma', C.name],
  ]);
  const saved = await q(`SELECT title, version, kind, signed_name, answers->1->>'answer' AS allergy FROM patient_form_responses WHERE appointment_id = $1 ORDER BY signed_at`, [first]);
  expect(saved).toEqual([
    { title: 'General intake form', version: 'v1', kind: 'intake', signed_name: null, allergy: 'Penicillin' },
    { title: 'Privacy notice', version: 'v3', kind: 'consent', signed_name: 'Priya Sharma', allergy: null },
    { title: 'Dental procedure consent', version: 'v1', kind: 'consent', signed_name: 'Priya Sharma', allergy: null },
  ]);

  // Another booking: intake and privacy were done once; the procedure consent is asked for again.
  const second = await book(1);
  expect(await due(second)).toEqual(['Dental procedure consent']);
  // A new version of the privacy notice is asked for again.
  expect((await ready(privacy, { body: `${privacy.body}\n\nUpdated.` })).json.form.version).toBe('v4');
  expect(await due(second)).toEqual(['Privacy notice', 'Dental procedure consent']);
  // Someone else's booking, or a draft form, isn't reachable.
  const ravi = await newClient();
  await signInPatient(ravi, RAVI);
  expect((await ravi.get(url(second, dental))).status).toBe(404);
  expect((await ready(dental, { status: 'draft' })).status).toBe(200);
  expect((await priya.get(url(second, dental))).status).toBe(404);
});

test('everything the patient gave when booking online shows on the clinic’s patient record', async ({ newClient }) => {
  await publish(c);
  const priya = await newClient();
  const slot = await freeTime(priya, C.slug, svc.plain.id);
  const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...slot });
  const body = details({
    details: { ...details().details, mobile: PRIYA, allergies: 'Penicillin, Latex', conditions: 'Type 2 diabetes; takes metformin' },
    email: 'qa-priya@example.test', reason: 'Tooth pain on the left',
  });
  await verifyEmail(priya, h, 'qa-priya@example.test');
  expect((await priya.post(P(`/holds/${h.hold.id}/details`), body, { headers: h.headers })).status).toBe(200);

  const owner = await newClient();
  expect((await owner.post(`/api/clinic/${C.slug}/auth/login`, { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await owner.post(`/api/clinic/${C.slug}/auth/mfa`, { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  const found = (await owner.get(`/api/clinic/${C.slug}/patients?q=${encodeURIComponent('Priya')}`)).json.patients;
  expect(found).toHaveLength(1);
  const rec = (await owner.get(`/api/clinic/${C.slug}/patients/${found[0].id}`)).json;
  // Each allergy and each medicine or condition is its own alert.
  expect(rec.patient.alerts.map((a) => [a.kind, a.text])).toEqual([
    ['allergy', 'Penicillin'], ['allergy', 'Latex'], ['condition', 'Type 2 diabetes'], ['condition', 'takes metformin'],
  ]);
  expect(rec.patient).toEqual(expect.objectContaining({ name: 'Priya Sharma', dateOfBirth: '1990-05-14', gender: 'Female', mobile: MOBILES[0], email: 'qa-priya@example.test', hasAccount: true }));
  // What she agreed to online, and her answers on the booking.
  expect(rec.onlineConsents.map((x) => x.kind)).toEqual(['cancellation', 'privacy', 'terms']);
  expect(rec.appointments[0]).toEqual(expect.objectContaining({
    source: 'online', reason: 'Tooth pain on the left',
    intake: { allergies: 'Penicillin, Latex', conditions: 'Type 2 diabetes; takes metformin' },
  }));
  // They are marked as the patient's own answers, not alerts the clinic added.
  expect(rec.patient.alerts.every((a) => a.reported)).toBe(true);
});
