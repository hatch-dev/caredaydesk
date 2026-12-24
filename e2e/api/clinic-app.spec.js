// A01 clinic staff sign-in and A02 clinic setup, through the API.
// Two clinics, each with an owner signed up through the invite. Sessions never cross from one clinic to the other.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState, sha256 } from '../support/db.js';
import { enrollAdmin, resetLinkIn, resetTokenIn, signIn, watchOutbox } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { wrongCode } from '../support/totp.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';

freshApiServerPerFile();

const A = { name: 'QA App Clinic A', slug: 'qa-e2e-app-a', ownerEmail: 'qa-app-a-owner@example.test' };
const B = { name: 'QA App Clinic B', slug: 'qa-e2e-app-b', ownerEmail: 'qa-app-b-owner@example.test' };
let adminSecret;
let a;
let b;

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
  await removeClinics([A.slug, B.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    a = await clinicWithOwner(admin.ctx, A);
    b = await clinicWithOwner(admin.ctx, B);
  } finally {
    await admin.dispose();
  }
});
test.beforeEach(async () => {
  await q(`DELETE FROM login_throttle WHERE email LIKE 'clinic:%'`);
  await q('DELETE FROM clinic_sessions');
  await q(`UPDATE clinics SET status = 'trial' WHERE slug = ANY($1)`, [[A.slug, B.slug]]);
});
test.afterAll(() => removeClinics([A.slug, B.slug]));

const api = (slug) => (path) => `/api/clinic/${slug}${path}`;
const inA = api(A.slug);
const inB = api(B.slug);

async function signInOwner(client, clinic = A, ids = a) {
  expect((await client.post(api(clinic.slug)('/auth/login'), { email: clinic.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  const res = await client.post(api(clinic.slug)('/auth/mfa'), { code: await freshClinicCode(ids.secret, ids.ownerId) });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return client;
}

test('sign-in: password, then the code; each code works once; a session stays in its own clinic', async ({ newClient }) => {
  const staff = await newClient();

  const info = await staff.get(inA('/info'));
  expect(info.status).toBe(200);
  expect(info.json.clinic).toMatchObject({ name: A.name, slug: A.slug, suspended: false });
  expect(Object.keys(info.json.clinic).sort(), 'the public info is only what the sign-in and booking pages show')
    .toEqual(['address', 'email', 'logoUrl', 'name', 'phone', 'slug', 'suspended']);
  expect((await staff.get('/api/clinic/qa-no-such-clinic/info')).error.code).toBe('CLINIC_NOT_FOUND');
  expect((await staff.get(inA('/home'))).status).toBe(401);

  const otherClinic = await staff.post(inA('/auth/login'), { email: B.ownerEmail, password: OWNER_PASSWORD });
  expect(otherClinic.status, "clinic B's owner is not a member of clinic A").toBe(401);
  expect(otherClinic.error.message).toBe('Email or password is incorrect. 4 tries left.');

  const login = await staff.post(inA('/auth/login'), { email: A.ownerEmail.toUpperCase(), password: OWNER_PASSWORD });
  expect(login.status).toBe(200);
  expect(login.json).toEqual({ next: 'mfa', email: A.ownerEmail });
  expect((await staff.get(inA('/auth/session'))).json).toEqual({ stage: 'mfa_pending', email: A.ownerEmail });
  expect((await staff.get(inA('/home'))).status, 'not signed in until the code').toBe(401);

  const wrong = await staff.post(inA('/auth/mfa'), { code: wrongCode(a.secret) });
  expect(wrong.error.code).toBe('INVALID_CODE');
  const code = await freshClinicCode(a.secret, a.ownerId);
  const ok = await staff.post(inA('/auth/mfa'), { code });
  expect(ok.status).toBe(200);
  expect(ok.json.user).toMatchObject({ name: 'Dr QA Owner', role: 'owner', roleLabel: 'Owner', canManageSetup: true, isPractitioner: true, practitionerType: 'Dentist' });

  const home = await staff.get(inA('/home'));
  expect(home.status).toBe(200);
  expect(home.json.clinic.name).toBe(A.name);
  expect(home.json.checklist.items.map((i) => [i.key, i.done])).toEqual([
    ['invite_accepted', true], ['profile_hours', false], ['rooms', false], ['service_prices', true], ['schedules', false],
    ['staff_invited', false], ['booking_published', false],
  ]);
  expect(home.json.checklist.items.filter((i) => i.soon).map((i) => i.key)).toEqual([]);

  expect((await staff.get(inB('/home'))).status, "clinic A's session is no use in clinic B").toBe(401);
  expect((await staff.get(inB('/auth/session'))).json.stage).toBe('none');

  await test.step('the same code does not work twice', async () => {
    const second = await newClient();
    expect((await second.post(inA('/auth/login'), { email: A.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
    expect((await second.post(inA('/auth/mfa'), { code })).error.code).toBe('INVALID_CODE');
    await test.step('a backup code works instead, once', async () => {
      const used = await second.post(inA('/auth/mfa'), { backupCode: a.backupCodes[0].toUpperCase() });
      expect(used.status).toBe(200);
      expect(used.json.backupCodesLeft).toBe(9);
      const third = await newClient();
      await third.post(inA('/auth/login'), { email: A.ownerEmail, password: OWNER_PASSWORD });
      expect((await third.post(inA('/auth/mfa'), { backupCode: a.backupCodes[0] })).error.message).toBe("That backup code didn't work or was already used.");
    });
  });

  await test.step('signing out ends the session', async () => {
    expect((await staff.post(inA('/auth/logout'))).status).toBe(200);
    expect((await staff.get(inA('/home'))).status).toBe(401);
  });
  expect((await one(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'clinic_auth.sign_in' AND clinic_id = $1`, [a.clinicId])).n).toBeGreaterThanOrEqual(2);
});

test('five wrong passwords lock the sign-in for 15 minutes, even with the right password after', async ({ newClient }) => {
  const staff = await newClient();
  for (let i = 1; i <= 4; i++) {
    const res = await staff.post(inA('/auth/login'), { email: A.ownerEmail, password: `Wrong-password-${i}` });
    expect(res.error.message).toBe(`Email or password is incorrect. ${5 - i} ${5 - i === 1 ? 'try' : 'tries'} left.`);
  }
  expect((await staff.post(inA('/auth/login'), { email: A.ownerEmail, password: 'Wrong-password-5' })).status).toBe(423);
  const locked = await staff.post(inA('/auth/login'), { email: A.ownerEmail, password: OWNER_PASSWORD });
  expect(locked.status).toBe(423);
  expect(locked.error.message).toBe('Too many failed tries. This sign-in is locked for 15 minutes.');
  expect((await staff.post(inB('/auth/login'), { email: B.ownerEmail, password: OWNER_PASSWORD })).status, 'other clinics are not affected').toBe(200);
});

test('forgot password: a one-time link by email, the clinic rules for the new password, and the code still needed', async ({ newClient }) => {
  await q('DELETE FROM clinic_password_resets');
  const staff = await newClient();
  const elsewhere = await signInOwner(await newClient(), B, b);
  const NEW = 'Brand-New-Pass-77';
  /** Asks for a link; returns the messages it sent to `to`. */
  const ask = async (email, to = email) => {
    const outbox = watchOutbox();
    const res = await staff.post(inB('/auth/forgot'), { email });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toEqual({ ok: true });
    return outbox.to(to);
  };

  await test.step('an email without an account at this clinic is told so, and nothing is sent', async () => {
    const outbox = watchOutbox();
    const none = await staff.post(inB('/auth/forgot'), { email: 'nobody@example.test' });
    expect(none.status).toBe(422);
    expect(none.error.fields.email).toBe(`There's no account with this email at ${B.name}.`);
    expect((await staff.post(inB('/auth/forgot'), { email: A.ownerEmail })).error.fields.email, "clinic A's owner has no account at clinic B")
      .toBe(`There's no account with this email at ${B.name}.`);
    expect((await staff.post(inB('/auth/forgot'), { email: 'not-an-email' })).error.fields.email).toBe('Enter your work email');
    expect(outbox.to('nobody@example.test')).toHaveLength(0);
    expect(outbox.to(A.ownerEmail)).toHaveLength(0);
  });

  let token;
  await test.step("the email holds a one-time link to this clinic's reset page", async () => {
    const mail = await ask(B.ownerEmail.toUpperCase(), B.ownerEmail);
    expect(mail).toHaveLength(1);
    expect(mail[0]).toContain(`Reset your ${B.name} password`);
    expect(mail[0]).toContain('6-digit code from your authenticator app');
    expect(resetLinkIn(mail[0])).toMatch(new RegExp(`^${E2E.webUrl}/clinic/${B.slug}/reset-password/`));
    token = resetTokenIn(mail[0]);
  });

  await test.step('the new password follows the clinic rules; the link only works at its own clinic', async () => {
    const weak = await staff.post(inB('/auth/reset'), { token, password: 'short' });
    expect(weak.status).toBe(422);
    expect(weak.error.fields.password).toBe('Use at least 12 characters');
    expect((await staff.post(inB('/auth/reset'), { token, password: 'longenough1!' })).error.fields.password).toBe('Add a capital letter');
    expect((await staff.post(inA('/auth/reset'), { token, password: NEW })).error.code, "clinic A's address").toBe('RESET_INVALID');
    expect((await staff.post(inB('/auth/reset'), { token: 'cut-off', password: NEW })).error.code, 'a damaged link').toBe('RESET_INVALID');
  });

  await test.step('saving it ends every session and lifts a lock; the old password stops working; the code is still needed', async () => {
    await q(
      `INSERT INTO login_throttle (email, failed_count, locked_until, updated_at) VALUES ($1, 5, now() + interval '30 minutes', now())`,
      [`clinic:${b.clinicId}:${B.ownerEmail}`],
    );
    const res = await staff.post(inB('/auth/reset'), { token, password: NEW });
    expect(res.json).toEqual({ ok: true, email: B.ownerEmail });
    expect((await elsewhere.get(inB('/home'))).status, 'the other session ended').toBe(401);
    expect((await staff.post(inB('/auth/reset'), { token, password: NEW })).error.code, 'works once').toBe('RESET_INVALID');
    expect((await staff.post(inB('/auth/login'), { email: B.ownerEmail, password: OWNER_PASSWORD })).status).toBe(401);
    expect((await staff.post(inB('/auth/login'), { email: B.ownerEmail, password: NEW })).json).toMatchObject({ next: 'mfa' });
    expect(await one(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'clinic_auth.password_reset' AND clinic_id = $1`, [b.clinicId]))
      .toEqual({ n: 1 });
  });

  let latest;
  await test.step('an expired link fails; at most 3 links an hour', async () => {
    const [second] = await ask(B.ownerEmail);
    await q(`UPDATE clinic_password_resets SET expires_at = now() - interval '1 minute' WHERE token_hash = $1`, [sha256(resetTokenIn(second))]);
    expect((await staff.post(inB('/auth/reset'), { token: resetTokenIn(second), password: NEW })).error.code).toBe('RESET_INVALID');
    latest = resetTokenIn((await ask(B.ownerEmail))[0]);
    const outbox = watchOutbox();
    const fourth = await staff.post(inB('/auth/forgot'), { email: B.ownerEmail });
    expect(fourth.status, 'the fourth in an hour').toBe(429);
    expect(fourth.error.message).toBe("We've already sent 3 reset links in the last hour. Use the latest one, or try again later.");
    expect(outbox.to(B.ownerEmail)).toHaveLength(0);
  });

  await test.step('a later link works (and puts the shared test password back)', async () => {
    expect((await staff.post(inB('/auth/reset'), { token: latest, password: OWNER_PASSWORD })).status).toBe(200);
    expect((await staff.post(inB('/auth/login'), { email: B.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  });
});

test('a suspended clinic cannot be signed in to', async ({ newClient }) => {
  await q(`UPDATE clinics SET status = 'suspended' WHERE slug = $1`, [A.slug]);
  const staff = await newClient();
  expect((await staff.get(inA('/info'))).json.clinic.suspended).toBe(true);
  const res = await staff.post(inA('/auth/login'), { email: A.ownerEmail, password: OWNER_PASSWORD });
  expect(res.status).toBe(403);
  expect(res.error.code).toBe('SUSPENDED');
});

test('setup: opening hours, rooms, prices and schedules each tick the checklist', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const checklist = async () => Object.fromEntries((await owner.get(inA('/setup'))).json.checklist.items.map((i) => [i.key, i]));
  const week = (over = {}) => ({
    mon: [{ from: '09:00', to: '13:00' }, { from: '17:00', to: '20:00' }], tue: [{ from: '09:00', to: '18:00' }], wed: [{ from: '09:00', to: '18:00' }],
    thu: [{ from: '09:00', to: '18:00' }], fri: [{ from: '09:00', to: '18:00' }], sat: [{ from: '10:00', to: '14:00' }], sun: [], ...over,
  });

  await test.step('opening hours: sessions must make sense', async () => {
    const bad = await owner.req('PUT', inA('/hours'), {
      body: { hours: week({ mon: [{ from: '09:00', to: '13:00' }, { from: '12:00', to: '15:00' }], tue: [{ from: '18:00', to: '09:00' }], wed: [{ from: '9', to: '' }] }) },
    });
    expect(bad.status).toBe(422);
    expect(bad.error.fields).toEqual({
      mon: 'Monday: 09:00–13:00 and 12:00–15:00 overlap',
      tue: 'Tuesday: 18:00–09:00 ends before it starts',
      wed: 'Wednesday: enter a start and end time',
    });
    const closed = await owner.req('PUT', inA('/hours'), { body: { hours: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, []])) } });
    expect(closed.error.fields).toEqual({ _: 'Open the clinic on at least one day' });

    const saved = await owner.req('PUT', inA('/hours'), { body: { hours: week({ mon: [{ from: '17:00', to: '20:00' }, { from: '09:00', to: '13:00' }] }) } });
    expect(saved.status).toBe(200);
    expect(saved.json.changed).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
    expect(saved.json.profile.hours.mon, 'sessions are kept in order').toEqual([{ from: '09:00', to: '13:00' }, { from: '17:00', to: '20:00' }]);
    expect((await owner.req('PUT', inA('/hours'), { body: { hours: week() } })).json.changed).toEqual([]);
    expect((await checklist()).profile_hours).toMatchObject({ done: true, detail: 'Open 6 days a week.' });
  });

  await test.step('address and contact: clinic staff can correct them', async () => {
    const res = await owner.req('PUT', inA('/profile'), {
      body: { displayName: A.name, addressLine: '1 MG Road', addressLine2: '', city: 'Bengaluru', stateCode: 'KA', postalCode: '560001', phone: '+91 80 4123 4510', email: 'frontdesk@example.test' },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.changed).toEqual(['Address line 1', 'Postal code']);
    expect(res.json.profile.address).toMatchObject({ addressLine: '1 MG Road', postalCode: '560001', country: 'IN', stateCode: 'KA' });
  });

  let chair;
  await test.step('rooms: names are unique in the clinic', async () => {
    expect((await checklist()).rooms.done).toBe(false);
    const add = await owner.post(inA('/rooms'), { name: 'Chair 1', kind: 'dental_chair', equipment: ['X-ray', 'X-ray', 'Suction'] });
    expect(add.status).toBe(201);
    chair = add.json.room;
    expect(chair).toMatchObject({ name: 'Chair 1', kind: 'dental_chair', equipment: ['X-ray', 'Suction'], isActive: true });
    expect((await owner.post(inA('/rooms'), { name: 'chair 1', kind: 'dental_chair' })).error.fields).toEqual({ name: 'There is already a room or equipment with this name' });
    expect((await owner.post(inA('/rooms'), { name: '', kind: 'spaceship' })).error.fields).toEqual({ name: 'Enter a name', kind: 'Choose a type' });
    const edited = await owner.req('PUT', inA(`/rooms/${chair.id}`), { body: { name: 'Chair 1', kind: 'dental_chair', equipment: ['X-ray'], isActive: true } });
    expect(edited.json.room.equipment).toEqual(['X-ray']);
    expect(chair).toMatchObject({ category: 'room', capacity: 1, usedBy: [] });
    expect((await owner.post(inA('/rooms'), { name: 'Gym', category: 'area', capacity: 0 })).error.fields).toEqual({ category: 'Choose room or equipment', capacity: 'At least 1' });
    const xray = await owner.post(inA('/rooms'), { name: 'Dental X-ray (RVG)', category: 'equipment' });
    expect(xray.json.room).toMatchObject({ category: 'equipment', capacity: 1, kind: 'other' });
    const listed = (await owner.get(inA('/rooms'))).json;
    expect(listed.rooms.map((r) => r.name), 'rooms first, then equipment').toEqual(['Chair 1', 'Dental X-ray (RVG)']);
    expect(listed.suggestions.map((x) => x.name), 'suggestions follow the specialties, without what is added').toEqual([
      'Consultation room 1', 'Consultation room 2', 'Procedure room', 'Dental chair 1', 'Dental chair 2', 'OPG machine',
    ]);
    const xrayRoom = xray.json.room;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const dayFrom = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const outOf = (outUntil, isActive = false) => owner.req('PUT', inA(`/rooms/${xrayRoom.id}`), { body: { ...xrayRoom, isActive, outUntil } });
    expect((await outOf(today)).error.fields).toEqual({ outUntil: 'Choose a date after today' });
    expect((await outOf(dayFrom(400))).error.fields).toEqual({ outUntil: 'Choose a date within a year' });
    expect((await outOf(dayFrom(5))).json.room).toMatchObject({ isActive: false, outUntil: dayFrom(5) });
    expect((await outOf(dayFrom(5), true)).json.room, 'back in service clears the date').toMatchObject({ isActive: true, outUntil: null });
    await outOf(dayFrom(5));
    await q('UPDATE clinic_rooms SET out_until = $2 WHERE id = $1', [xrayRoom.id, today]);
    expect((await owner.get(inA('/rooms'))).json.rooms.find((r) => r.id === xrayRoom.id), 'available again on the date').toMatchObject({ isActive: true, outUntil: null });
    expect((await owner.req('DELETE', inA(`/rooms/${xray.json.room.id}`))).status).toBe(200);
    expect((await owner.req('DELETE', inA('/rooms/not-a-room'))).status).toBe(404);
    expect((await owner.req('DELETE', inB(`/rooms/${chair.id}`))).status, "clinic A's room is not reachable from clinic B").toBe(401);
    expect((await checklist()).rooms).toMatchObject({ done: true, detail: '1 room ready for bookings.' });
  });

  await test.step('services: a price is optional; the step is done once there are services', async () => {
    const { services } = (await owner.get(inA('/services'))).json;
    expect(services.length).toBe(6);
    expect(services.every((s) => s.price === null && s.specialty === 'dental')).toBe(true);
    expect((await checklist()).service_prices).toMatchObject({ done: true, detail: '6 services ready; 6 without a price.' });

    const [first, second, ...rest] = services;
    const bad = await owner.req('PUT', inA('/services'), {
      body: { services: [{ ...first, price: -5 }, { ...second, durationMin: null }] },
    });
    expect(bad.status).toBe(422);
    expect(bad.error.fields).toEqual({ [`${first.id}.price`]: 'Enter a price from 0 to 1,00,00,000', [`${second.id}.durationMin`]: 'Enter the minutes' });

    const priced = await owner.req('PUT', inA('/services'), {
      body: { services: [{ ...first, price: 500 }, { ...second, price: 1200.5, bufferMin: 5 }, ...rest.slice(0, 3).map((s) => ({ ...s, price: 0 }))] },
    });
    expect(priced.status).toBe(200);
    expect(priced.json.changed.length).toBe(5);
    expect((await checklist()).service_prices.detail).toBe('6 services ready; 1 without a price.');
    const last = rest[3];
    await owner.req('PUT', inA('/services'), { body: { services: [{ ...last, isActive: false }] } });
    expect((await checklist()).service_prices).toMatchObject({ done: true, detail: 'All 5 services have a price.' });

    expect((await owner.post(inA('/services'), { specialty: 'cardiology', name: 'ECG', durationMin: 15, price: 300 })).error.fields).toEqual({
      specialty: 'Choose one of the clinic’s specialties',
    });
    const added = await owner.post(inA('/services'), { specialty: 'dental', name: 'Braces consultation', durationMin: 30, price: 800 });
    expect(added.status).toBe(201);
    expect(added.json.service).toMatchObject({ name: 'Braces consultation', durationMin: 30, bufferMin: 0, price: 800, isActive: true });
  });

  await test.step('schedules: inside clinic hours, in the clinic’s own rooms', async () => {
    const { practitioners, rooms } = (await owner.get(inA('/schedules'))).json;
    expect(practitioners.map((p) => [p.name, p.practitionerType, p.schedule])).toEqual([['Dr QA Owner', 'Dentist', null]]);
    expect(rooms.map((r) => r.name)).toEqual(['Chair 1']);
    expect((await checklist()).schedules).toMatchObject({ done: true, detail: 'Working hours set for 1 practitioner.' }); // the clinic's hours until saved

    const bad = await owner.req('PUT', inA(`/schedules/${a.ownerId}`), {
      body: { schedule: week({ mon: [{ from: '08:00', to: '10:00' }], sun: [{ from: '10:00', to: '12:00' }], tue: [{ from: '09:00', to: '12:00', roomId: '00000000-0000-4000-8000-000000000000' }] }) },
    });
    expect(bad.status).toBe(422);
    expect(bad.error.fields).toEqual({
      mon: 'Monday: 08:00–10:00 is outside clinic hours (09:00–13:00, 17:00–20:00)',
      sun: 'Sunday: the clinic is closed',
      tue: 'Tuesday: choose one of the clinic’s rooms',
    });
    expect((await owner.req('PUT', inA(`/schedules/${b.ownerId}`), { body: { schedule: week() } })).status, "clinic B's owner is not in clinic A").toBe(404);

    const saved = await owner.req('PUT', inA(`/schedules/${a.ownerId}`), {
      body: { schedule: week({ mon: [{ from: '09:00', to: '13:00', roomId: chair.id }], sat: [] }) },
    });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    expect(saved.json.practitioners[0].schedule.mon).toEqual([{ from: '09:00', to: '13:00', roomId: chair.id }]);
    expect((await checklist()).schedules).toMatchObject({ done: true, detail: 'Working hours set for 1 practitioner.' });
  });

  await test.step('the checklist adds up, and the platform admins see the same progress', async () => {
    const { checklist: c } = (await owner.get(inA('/setup'))).json;
    expect([c.done, c.total]).toEqual([5, 7]);
    const { onboarding } = await one('SELECT onboarding FROM clinics WHERE id = $1', [a.clinicId]);
    expect(onboarding).toMatchObject({ invite_accepted: true, profile_hours: true, rooms: true, service_prices: true, schedules: true, staff_invited: false });
    const changes = await q(
      `SELECT meta->>'section' AS section FROM audit_log WHERE clinic_id = $1 AND action = 'clinic.updated' AND actor_type = 'clinic_user' AND actor_id = $2 ORDER BY id`,
      [a.clinicId, a.ownerId],
    );
    expect([...new Set(changes.map((r) => r.section))]).toEqual(['Opening hours', 'Clinic profile', 'Rooms', 'Services and prices', 'Schedule of Dr QA Owner']);
  });

  await test.step('removing a room keeps the working hours, without the room', async () => {
    expect((await owner.req('DELETE', inA(`/rooms/${chair.id}`))).status).toBe(200);
    const { practitioners } = (await owner.get(inA('/schedules'))).json;
    expect(practitioners[0].schedule.mon).toEqual([{ from: '09:00', to: '13:00', roomId: null }]);
    expect((await checklist()).rooms.done).toBe(false);
  });
});

test('staff without a setup role can look at the setup but not change it; suspended clinics are read-only', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  await q(`UPDATE clinic_users SET role = 'reception' WHERE id = $1`, [a.ownerId]);
  try {
    expect((await owner.get(inA('/rooms'))).status).toBe(200);
    expect((await owner.get(inA('/home'))).json.user).toMatchObject({ role: 'reception', canManageSetup: false });
    const res = await owner.post(inA('/rooms'), { name: 'Reception room', kind: 'other' });
    expect(res.status).toBe(403);
    expect(res.error.message).toBe('Your role doesn’t include the clinic setup. Ask the owner or a manager.');
  } finally {
    await q(`UPDATE clinic_users SET role = 'owner' WHERE id = $1`, [a.ownerId]);
  }
  await q(`UPDATE clinics SET status = 'suspended' WHERE id = $1`, [a.clinicId]);
  const res = await owner.post(inA('/rooms'), { name: 'Suspended room', kind: 'other' });
  expect(res.status).toBe(403);
  expect(res.error.code).toBe('SUSPENDED');
});

test('clinic profile, logo, holidays and the setup overview', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const profile = (await owner.get(inA('/profile'))).json.profile;
  const body = { displayName: profile.name, about: '', ...profile.address };

  await test.step('the profile: what patients see, checked like at creation', async () => {
    const bad = await owner.req('PUT', inA('/profile'), { body: { ...body, displayName: ' ', email: 'not-an-email', postalCode: '12', about: 'x'.repeat(301) } });
    expect(bad.error.fields).toMatchObject({ displayName: 'Enter the clinic name', email: 'Enter a valid email', about: 'Use at most 300 characters' });
    const saved = await owner.req('PUT', inA('/profile'), { body: { ...body, displayName: 'QA App Smiles', about: 'Family dental care since 2012' } });
    expect(saved.json.changed).toEqual(['Clinic name', 'About the clinic']);
    expect(saved.json.profile).toMatchObject({ name: 'QA App Smiles', about: 'Family dental care since 2012', timezone: 'Asia/Kolkata', address: { countryName: 'India' } });
    expect((await owner.req('PUT', inA('/profile'), { body: { ...body, displayName: 'QA App Smiles', about: 'Family dental care since 2012' } })).json.changed).toEqual([]);
    expect((await (await newClient()).get(inA('/info'))).json.clinic.name, 'the sign-in and booking pages follow').toBe('QA App Smiles');
    await owner.req('PUT', inA('/profile'), { body });
  });

  await test.step('the map location: both numbers or neither, kept when left out', async () => {
    expect((await owner.req('PUT', inA('/profile'), { body: { ...body, latitude: '30.7046', longitude: '' } })).error.fields)
      .toMatchObject({ longitude: 'Enter both numbers, or leave both blank' });
    expect((await owner.req('PUT', inA('/profile'), { body: { ...body, latitude: '95', longitude: 'x' } })).error.fields)
      .toMatchObject({ latitude: 'Enter a latitude from -90 to 90', longitude: 'Enter the longitude as a number' });
    const placed = await owner.req('PUT', inA('/profile'), { body: { ...body, latitude: '30.7046', longitude: '76.7179' } });
    expect(placed.json.changed).toEqual(['Map location']);
    expect(placed.json.profile.location).toEqual({ latitude: 30.7046, longitude: 76.7179 });
    expect((await owner.req('PUT', inA('/profile'), { body })).json.changed, 'left out, it stays').toEqual([]);
    const cleared = await owner.req('PUT', inA('/profile'), { body: { ...body, latitude: '', longitude: '' } });
    expect(cleared.json.changed).toEqual(['Map location']);
    expect(cleared.json.profile.location).toBeNull();
  });

  await test.step('the logo: PNG or SVG only, replaced and removed', async () => {
    const upload = (name, mimeType, buffer) => owner.ctx.fetch(inA('/profile/logo'), {
      method: 'POST', headers: { 'X-Requested-With': 'caredaydesk' }, multipart: { logo: { name, mimeType, buffer } }, failOnStatusCode: false,
    });
    const fake = await upload('logo.png', 'image/png', Buffer.from('not really a png'));
    expect(fake.status()).toBe(400);
    expect((await fake.json()).error.message).toBe('The logo must be a PNG or SVG file.');
    const ok = await upload('logo.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex'));
    const { logoUrl } = await ok.json();
    expect(logoUrl).toMatch(/^\/uploads\/logos\/[0-9a-f-]+\.png$/);
    expect((await (await newClient()).get(inA('/info'))).json.clinic.logoUrl).toBe(logoUrl);
    const overview = (await owner.get(inA('/setup'))).json.overview;
    expect(overview.sections[0]).toMatchObject({ key: 'profile', done: true, detail: 'QA App Clinic A · Bengaluru, India · logo added' });
    expect((await owner.req('DELETE', inA('/profile/logo'))).json).toEqual({ logoUrl: null });
  });

  await test.step('holidays: today or later, one per date, closed or shorter hours', async () => {
    const { today } = (await owner.get(inA('/hours'))).json;
    const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const add = (h) => owner.post(inA('/holidays'), h);
    expect((await add({ date: day(-1), name: 'Yesterday' })).error.fields).toEqual({ date: 'Choose today or a later date' });
    expect((await add({ date: day(800), name: 'Far off' })).error.fields).toEqual({ date: 'Choose a date within the next two years' });
    expect((await add({ date: day(3), name: '' })).error.fields).toEqual({ name: 'Name the holiday' });
    expect((await add({ date: day(3), name: 'Short day', closed: false, from: '13:00', to: '09:00' })).error.fields).toEqual({ to: 'Close after it opens' });

    const closed = await add({ date: day(10), name: 'Clinic event' });
    expect(closed.status).toBe(201);
    expect(closed.json.message).toBe('Clinic event added.');
    const short = await add({ date: day(3), name: 'New Year’s Eve', closed: false, from: '09:00', to: '13:00' });
    expect(short.json.holidays.map((h) => [h.date, h.name, h.closed, h.from, h.to])).toEqual([
      [day(3), 'New Year’s Eve', false, '09:00', '13:00'], [day(10), 'Clinic event', true, null, null],
    ]);
    const twice = await add({ date: day(10), name: 'Again' });
    expect(twice.error.fields.date).toMatch(/^There is already an entry for .+\. Edit that one instead\.$/);

    const event = closed.json.holidays.find((h) => h.name === 'Clinic event');
    const moved = await owner.req('PUT', inA(`/holidays/${event.id}`), { body: { date: day(11), name: 'Clinic event', closed: true } });
    expect(moved.json.holidays.map((h) => h.date)).toEqual([day(3), day(11)]);
    expect((await (await signInOwner(await newClient(), B, b)).req('DELETE', api(B.slug)(`/holidays/${event.id}`))).status, "clinic B can't touch clinic A's holidays").toBe(404);

    // The practitioner hours page gets them for its slot preview; the overview counts them.
    expect((await owner.get(inA(`/staff/${a.ownerId}/hours`))).json.holidays).toEqual([
      { date: day(3), name: 'New Year’s Eve', from: '09:00', to: '13:00' }, { date: day(11), name: 'Clinic event', from: null, to: null },
    ]);
    const hours = (await owner.get(inA('/setup'))).json.overview.sections.find((x) => x.key === 'hours');
    expect(hours.detail).toMatch(/ · 2 holidays$/);

    expect((await owner.req('DELETE', inA(`/holidays/${event.id}`))).json.holidays).toHaveLength(1);
    expect((await owner.req('DELETE', inA(`/holidays/${event.id}`))).status).toBe(404);
    const log = await q(`SELECT meta->>'changed' AS changed FROM audit_log WHERE clinic_id = $1 AND meta->>'section' = 'Holidays and closures' ORDER BY id`, [a.clinicId]);
    expect(log.map((r) => r.changed.split(' ')[0])).toEqual(['added', 'added', 'changed', 'removed']);
    await q('DELETE FROM clinic_holidays WHERE clinic_id = $1', [a.clinicId]);
  });

  await test.step('the overview: every section, the later ones coming soon', async () => {
    const { overview } = (await owner.get(inA('/setup'))).json;
    expect(overview.sections.map((x) => [x.key, !!x.soon])).toEqual([
      ['profile', false], ['hours', false], ['rooms', false], ['services', false], ['booking', false], ['tax', false], ['payments', false], ['forms', false],
    ]);
    expect(overview.total).toBe(8);
    expect(overview.booking).toEqual({ address: expect.stringMatching(new RegExp(`/clinic/${A.slug}/book$`)), live: false, blocked: expect.any(String) });
  });

  await test.step('staff without a setup role can read the hours but not add holidays', async () => {
    await q(`UPDATE clinic_users SET role = 'reception' WHERE id = $1`, [a.ownerId]);
    try {
      expect((await owner.get(inA('/hours'))).status).toBe(200);
      expect((await owner.post(inA('/holidays'), { date: '2099-01-01', name: 'Nope' })).status).toBe(403);
      expect((await owner.req('PUT', inA('/profile'), { body })).status).toBe(403);
    } finally {
      await q(`UPDATE clinic_users SET role = 'owner' WHERE id = $1`, [a.ownerId]);
    }
  });
});

test('the service editor: price, tax and deposit, who offers it, the room and equipment it needs, online booking', async ({ newClient }) => {
  const owner = await signInOwner(await newClient(), B, b);
  const { services } = (await owner.get(inB('/services'))).json;
  const svc = services[0];
  const ownerName = (await one(`SELECT COALESCE(NULLIF(display_name, ''), name) AS n FROM clinic_users WHERE id = $1`, [b.ownerId])).n;
  const chair = (await owner.post(inB('/rooms'), { name: 'Chair A' })).json.room;
  const chair2 = (await owner.post(inB('/rooms'), { name: 'Chair B' })).json.room;
  const xray = (await owner.post(inB('/rooms'), { name: 'X-ray unit', category: 'equipment' })).json.room;
  const body = {
    name: 'Check-up & cleaning', specialty: 'dental', durationMin: 45, bufferMin: 10, description: 'Exam, scaling and polishing',
    price: 800, taxRateId: null, deposit: 200, practitionerIds: [b.ownerId], resourceIds: [chair.id, xray.id], onlineBooking: false, isActive: true,
  };

  await test.step('the editor gets the service, the practitioners and the rooms and equipment', async () => {
    const form = (await owner.get(inB(`/services/${svc.id}`))).json;
    expect(form.taxRates).toEqual([
      { id: expect.any(String), name: 'Exempt (healthcare)', rate: 0 }, { id: expect.any(String), name: 'GST 5%', rate: 5 }, { id: expect.any(String), name: 'GST 18%', rate: 18 },
    ]);
    expect(form.service).toMatchObject({ id: svc.id, description: '', taxRateId: form.taxRates[0].id, deposit: null, onlineBooking: true, resourceIds: [] });
    body.taxRateId = form.taxRates[2].id;
    expect(form.practitioners.map((p) => [p.id, p.specialty])).toEqual([[b.ownerId, 'dental']]);
    expect(form.rooms.map((r) => [r.name, r.category])).toEqual([['Chair A', 'room'], ['Chair B', 'room'], ['X-ray unit', 'equipment']]);
    expect((await owner.get(inB('/service-form'))).json.rooms.length).toBe(3);
    expect((await owner.get(inB('/services/00000000-0000-4000-8000-000000000000'))).status).toBe(404);
    expect((await owner.get(inB('/services/nope'))).status).toBe(404);
    expect((await owner.get(inA(`/services/${svc.id}`))).status, "clinic B's service is not reachable from clinic A").toBe(401);
  });

  await test.step('checked against the clinic: specialty, deposit, practitioners and rooms', async () => {
    const put = (patch) => owner.req('PUT', inB(`/services/${svc.id}`), { body: { ...body, ...patch } });
    expect((await put({ specialty: 'cardiology' })).error.fields).toEqual({ specialty: 'Choose one of the clinic’s specialties' });
    expect((await put({ deposit: 900 })).error.fields).toEqual({ deposit: 'The deposit can’t be more than the price' });
    expect((await put({ taxRateId: '00000000-0000-4000-8000-000000000000' })).error.fields.taxRateId).toMatch(/^Choose one of the clinic’s tax rates/);
    expect((await put({ name: services[1].name.toUpperCase() })).error.fields).toEqual({ name: 'There is already a service with this name' });
    expect((await put({ description: 'x'.repeat(201) })).error.fields).toEqual({ description: 'Use at most 200 characters' });
    expect((await put({ resourceIds: [chair.id, chair2.id] })).error.fields).toEqual({ resourceIds: 'Choose one room' });
    expect((await put({ resourceIds: [a.ownerId] })).error.fields.resourceIds).toMatch(/^Choose the clinic’s rooms and equipment/);
    expect((await put({ practitionerIds: ['00000000-0000-4000-8000-000000000000'] })).error.fields.practitionerIds).toMatch(/^Choose practitioners of this specialty/);
  });

  await test.step('saving says what changed; the list shows who offers it and what it needs', async () => {
    const saved = await owner.req('PUT', inB(`/services/${svc.id}`), { body });
    expect(saved.status).toBe(200);
    expect(saved.json.changed).toEqual(['Name', 'Length', 'Buffer', 'Description', 'Price', 'Tax', 'Deposit', 'Online booking', 'Room and equipment', 'Practitioners']
      .filter((l) => (l !== 'Practitioners' || !svc.offeredBy.length) && (l !== 'Buffer' || svc.bufferMin !== 10) && (l !== 'Length' || svc.durationMin !== 45)));
    expect(saved.json.service).toMatchObject({
      name: 'Check-up & cleaning', durationMin: 45, bufferMin: 10, price: 800, taxRateId: body.taxRateId, deposit: 200, onlineBooking: false,
      offeredBy: [ownerName], resources: [{ name: 'Chair A', category: 'room' }, { name: 'X-ray unit', category: 'equipment' }],
    });
    expect((await owner.req('PUT', inB(`/services/${svc.id}`), { body })).json.changed).toEqual([]);
    const { rooms } = (await owner.get(inB('/rooms'))).json;
    expect(rooms.map((r) => [r.name, r.neededBy])).toEqual([['Chair A', ['Check-up & cleaning']], ['Chair B', []], ['X-ray unit', ['Check-up & cleaning']]]);
    const audit = await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'clinic.updated' ORDER BY created_at DESC LIMIT 1`, [b.clinicId]);
    expect(audit.meta).toEqual({ section: 'Services and prices', changed: `Check-up & cleaning: ${saved.json.changed.join(', ').toLowerCase()}` });
    // A price is optional, also with a deposit.
    const noPrice = await owner.req('PUT', inB(`/services/${svc.id}`), { body: { ...body, price: null } });
    expect(noPrice.json).toMatchObject({ changed: ['Price'], service: { price: null, deposit: 200 } });
    await owner.req('PUT', inB(`/services/${svc.id}`), { body });
  });

  await test.step('taking a practitioner off a service updates their services too', async () => {
    const off = await owner.req('PUT', inB(`/services/${svc.id}`), { body: { ...body, practitionerIds: [] } });
    expect(off.json).toMatchObject({ changed: ['Practitioners'], service: { offeredBy: [] } });
    expect((await one('SELECT $2 = ANY(service_ids) AS has FROM clinic_users WHERE id = $1', [b.ownerId, svc.id])).has).toBe(false);
    await owner.req('PUT', inB(`/services/${svc.id}`), { body });
    expect((await one('SELECT $2 = ANY(service_ids) AS has FROM clinic_users WHERE id = $1', [b.ownerId, svc.id])).has).toBe(true);
  });

  await test.step('stop offering, and add a new service with everything at once', async () => {
    expect((await owner.req('PUT', inB(`/services/${svc.id}`), { body: { ...body, isActive: false } })).json.changed).toEqual(['Offered']);
    const added = await owner.post(inB('/services'), { ...body, name: 'Night guard fitting', price: 4500, deposit: null, practitionerIds: [b.ownerId], resourceIds: [] });
    expect(added.status).toBe(201);
    expect(added.json.service).toMatchObject({ name: 'Night guard fitting', price: 4500, deposit: null, offeredBy: [ownerName], resources: [] });
    const list = (await owner.get(inB('/services'))).json.services;
    expect(list.find((s) => s.id === svc.id)).toMatchObject({ isActive: false, offeredBy: [ownerName] });
  });

  await test.step('removing equipment takes it off the services that needed it', async () => {
    expect((await owner.req('DELETE', inB(`/rooms/${xray.id}`))).status).toBe(200);
    expect((await owner.get(inB(`/services/${svc.id}`))).json.service.resourceIds).toEqual([chair.id]);
  });

  await test.step('staff without a setup role can open a service but not save it', async () => {
    await q(`UPDATE clinic_users SET role = 'reception' WHERE id = $1`, [b.ownerId]);
    try {
      expect((await owner.get(inB(`/services/${svc.id}`))).status).toBe(200);
      expect((await owner.req('PUT', inB(`/services/${svc.id}`), { body })).status).toBe(403);
    } finally {
      await q(`UPDATE clinic_users SET role = 'owner' WHERE id = $1`, [b.ownerId]);
    }
  });
});

test('tax & invoices: the tax number, the rates services use, and invoice and receipt numbering', async ({ newClient }) => {
  const owner = await signInOwner(await newClient(), B, b);
  const T = inB('/tax');
  const year = new Date().getFullYear();

  const start = (await owner.get(T)).json;
  expect(start.tax).toEqual({ type: 'GST (India)', none: false, idLabel: 'GSTIN', example: '29ABCDE1234F1Z5' });
  expect(start.rates.map((r) => [r.name, r.rate, r.note])).toEqual([
    ['Exempt (healthcare)', 0, 'Most clinical services'], ['GST 5%', 5, 'Some medicines'], ['GST 18%', 18, 'Cosmetic services, products'],
  ]);
  expect(start).toMatchObject({ receiptFormat: 'RCP-{YYYY}-{0001}', footer: `Thank you for visiting ${B.name}`, pricesIncludeTax: false, saved: false });
  expect(start.next.invoice).toEqual({ running: 1, yearly: 1, monthly: 1 });

  await test.step('checked: the tax number format, one running number, receipts unlike invoices', async () => {
    const body = { taxId: '29abcde1234f1z5', pricesIncludeTax: true, invoiceFormat: 'QA-{YYYY}-{0001}', receiptFormat: 'QR-{0001}', footer: 'Thanks' };
    expect((await owner.put(T, { ...body, taxId: '123' })).error.fields.taxId).toMatch(/^That doesn't look like a valid GSTIN/);
    expect((await owner.put(T, { ...body, invoiceFormat: 'QA-' })).error.fields).toEqual({ invoiceFormat: 'Include one running number, like {0001}' });
    expect((await owner.put(T, { ...body, receiptFormat: 'QA {0001}' })).error.fields).toEqual({ receiptFormat: 'Use letters, numbers, - / _ . # and {YYYY}, {YY}, {MM}, {0001}' });
    expect((await owner.put(T, { ...body, receiptFormat: body.invoiceFormat })).error.fields).toEqual({ receiptFormat: 'Use a different format from invoices' });

    const saved = (await owner.put(T, body)).json;
    expect(saved).toMatchObject({ taxId: '29ABCDE1234F1Z5', pricesIncludeTax: true, invoiceFormat: 'QA-{YYYY}-{0001}', saved: true });
    expect(saved.changed).toEqual(expect.arrayContaining(['Prices include tax', 'Invoice number', 'Receipt number', 'Footer note']));
    expect((await owner.put(T, body)).json.changed).toEqual([]);
    expect(await one('SELECT tax_id, tax_registered FROM clinics WHERE id = $1', [b.clinicId])).toEqual({ tax_id: '29ABCDE1234F1Z5', tax_registered: true });
    const section = (await owner.get(inB('/setup'))).json.overview.sections.find((s) => s.key === 'tax');
    expect(section).toMatchObject({ done: true, detail: `GSTIN 29ABCDE1234F1Z5 · prices include tax · invoices like QA-${year}-0001` });
    // A blank number means not registered.
    await owner.put(T, { ...body, taxId: '' });
    expect(await one('SELECT tax_id, tax_registered FROM clinics WHERE id = $1', [b.clinicId])).toEqual({ tax_id: null, tax_registered: false });
  });

  await test.step('rates: added, renamed, removed only when no service uses them', async () => {
    const R = inB('/tax-rates');
    expect((await owner.post(R, { name: 'gst 5%', rate: 12 })).error.fields).toEqual({ name: 'There is already a rate with this name' });
    expect((await owner.post(R, { name: 'GST 12%', rate: 120 })).error.fields).toEqual({ rate: 'Enter a rate from 0 to 100' });
    let { rates } = (await owner.post(R, { name: 'GST 12%', rate: 12, note: 'Some devices' })).json;
    expect(rates.map((r) => r.name)).toEqual(['Exempt (healthcare)', 'GST 5%', 'GST 12%', 'GST 18%']);
    const g12 = rates.find((r) => r.name === 'GST 12%');
    ({ rates } = (await owner.put(inB(`/tax-rates/${g12.id}`), { name: 'GST 12% (devices)', rate: 12, note: 'Some devices' })).json);
    expect(rates[2]).toMatchObject({ name: 'GST 12% (devices)', services: 0 });
    expect(rates[0].services).toBeGreaterThan(0);
    expect((await owner.req('DELETE', inB(`/tax-rates/${rates[0].id}`))).error.code).toBe('RATE_IN_USE');
    expect((await owner.req('DELETE', inB(`/tax-rates/${g12.id}`))).json.rates).toHaveLength(3);
    const log = await q(`SELECT meta->>'changed' AS c FROM audit_log WHERE clinic_id = $1 AND meta->>'section' = 'Tax and invoices' ORDER BY id`, [b.clinicId]);
    expect(log.slice(-3).map((r) => r.c)).toEqual(['GST 12% (12%) added', 'GST 12% (devices): name', 'GST 12% (devices) removed']);
  });

  await test.step('staff without a setup role can read it but not change it', async () => {
    await q(`UPDATE clinic_users SET role = 'reception' WHERE id = $1`, [b.ownerId]);
    try {
      expect((await owner.get(T)).status).toBe(200);
      expect((await owner.put(T, start)).status).toBe(403);
      expect((await owner.post(inB('/tax-rates'), { name: 'X', rate: 1 })).status).toBe(403);
    } finally {
      await q(`UPDATE clinic_users SET role = 'owner' WHERE id = $1`, [b.ownerId]);
    }
  });
});

test('payments: the online gateway, and the ways patients pay at the clinic', async ({ newClient }) => {
  const owner = await signInOwner(await newClient(), B, b);
  const start = (await owner.get(inB('/payments'))).json;
  expect(start).toMatchObject({
    gateway: { name: 'Test gateway', accepts: 'cards, UPI, net banking', available: true, connected: false },
    methods: [{ key: 'cash', on: true }, { key: 'card', on: true }, { key: 'upi', on: true }, { key: 'bank', on: false }],
    currency: 'INR', saved: false,
  });

  const linked = (await owner.put(inB('/payments/online'), { connected: true })).json;
  expect(linked.gateway).toMatchObject({ connected: true, connectedAt: expect.any(String) });
  expect(linked.saved).toBe(false); // connecting doesn't count as choosing the clinic methods

  expect((await owner.put(inB('/payments'), { methods: [] })).error.fields).toEqual({ methods: 'Choose at least one way to pay at the clinic' });
  expect((await owner.put(inB('/payments'), { methods: ['bitcoin'] })).error.fields).toEqual({ methods: 'Choose at least one way to pay at the clinic' });
  const saved = (await owner.put(inB('/payments'), { methods: ['bank', 'cash', 'bitcoin'] })).json;
  expect(saved.changed).toEqual(['Bank transfer on', 'Card (POS machine) off', 'UPI off']);
  expect(saved.methods.filter((m) => m.on).map((m) => m.key)).toEqual(['cash', 'bank']);
  expect((await owner.put(inB('/payments'), { methods: ['cash', 'bank'] })).json.changed).toEqual([]);
  const section = (await owner.get(inB('/setup'))).json.overview.sections.find((s) => s.key === 'payments');
  expect(section).toMatchObject({ done: true, detail: 'Online connected · Cash, Bank transfer' });

  expect((await owner.put(inB('/payments/online'), { connected: false })).json.gateway.connected).toBe(false);
  const log = await q(`SELECT meta->>'changed' AS c FROM audit_log WHERE clinic_id = $1 AND meta->>'section' = 'Payments' ORDER BY id`, [b.clinicId]);
  expect(log.map((r) => r.c)).toEqual(['Test gateway connected', 'Bank transfer on, Card (POS machine) off, UPI off', 'Test gateway disconnected']);

  await q(`UPDATE clinic_users SET role = 'reception' WHERE id = $1`, [b.ownerId]);
  try {
    expect((await owner.get(inB('/payments'))).status).toBe(200);
    expect((await owner.put(inB('/payments/online'), { connected: true })).status).toBe(403);
  } finally {
    await q(`UPDATE clinic_users SET role = 'owner' WHERE id = $1`, [b.ownerId]);
  }
});

test('forms & consent: starter forms, a ready form changed gets a new version, new forms need content to be ready', async ({ newClient }) => {
  const owner = await signInOwner(await newClient(), B, b);
  const F = inB('/forms');
  const start = (await owner.get(F)).json;
  expect(start.timings.map((t) => t.label)).toEqual(['Before first visit', 'First session', 'Before procedures', 'Every visit']);
  expect(start.forms.map((f) => [f.title, f.kind, f.specialtyLabel, f.timingLabel, f.status, f.version])).toEqual([
    ['General intake form', 'intake', 'All specialties', 'Before first visit', 'draft', 'v1'],
    ['Privacy notice', 'consent', 'All specialties', 'Before first visit', 'draft', 'v3'],
    ['Dental procedure consent', 'consent', 'Dentistry', 'Before procedures', 'draft', 'v1'],
  ]);
  const [intake, privacy] = start.forms;
  expect(intake.questions).toHaveLength(6);
  expect(intake.questions[1]).toEqual({ label: 'Any allergies (medicines, food, latex)?', type: 'text', required: true });
  expect(privacy.body).toMatch(/^We keep your contact details/);
  const bodyOf = (f, patch = {}) => ({ title: f.title, kind: f.kind, specialty: f.specialty, timing: f.timing, body: f.body, questions: f.questions, status: f.status, ...patch });

  await test.step('marking ready keeps the version; changing a ready form makes a new one', async () => {
    let r = (await owner.put(inB(`/forms/${privacy.id}`), bodyOf(privacy, { status: 'ready' }))).json;
    expect(r).toMatchObject({ changed: ['Status'], form: { status: 'ready', version: 'v3' } });
    r = (await owner.put(inB(`/forms/${privacy.id}`), bodyOf(r.form, { body: `${privacy.body}\n\nUpdated.` }))).json;
    expect(r).toMatchObject({ changed: ['Consent text'], form: { version: 'v4' } });
    expect((await owner.put(inB(`/forms/${privacy.id}`), bodyOf(r.form))).json.changed).toEqual([]);
    expect((await owner.put(inB(`/forms/${privacy.id}`), bodyOf(r.form, { body: '  ' }))).error.fields).toEqual({ body: 'Write the consent text before marking it ready' });
  });

  await test.step('a new form: checked, added as a draft, removed', async () => {
    const draft = { title: 'Physio assessment', kind: 'intake', specialty: null, timing: 'first_session', questions: [], status: 'ready' };
    expect((await owner.post(F, draft)).error.fields).toEqual({ questions: 'Add at least one question before marking it ready' });
    expect((await owner.post(F, { ...draft, specialty: 'cardiology' })).error.fields.specialty).toBe('Choose one of the clinic’s specialties');
    expect((await owner.post(F, { ...draft, questions: [{ label: ' ', type: 'text' }] })).error.fields).toEqual({ 'questions.0.label': 'Write the question' });
    expect((await owner.post(F, { ...draft, title: 'privacy NOTICE', status: 'draft' })).error.fields).toEqual({ title: 'There is already a form with this name' });
    const added = await owner.post(F, { ...draft, status: 'draft', body: 'dropped for intake forms' });
    expect(added.status).toBe(201);
    expect(added.json.form).toMatchObject({ title: 'Physio assessment', timingLabel: 'First session', status: 'draft', version: 'v1', body: '' });
    const section = (await owner.get(inB('/setup'))).json.overview.sections.find((s) => s.key === 'forms');
    expect(section).toMatchObject({ done: true, detail: '1 ready · 3 drafts' });
    expect((await owner.req('DELETE', inB(`/forms/${added.json.form.id}`))).status).toBe(200);
    expect((await owner.get(inB(`/forms/${added.json.form.id}`))).status).toBe(404);
    const log = await q(`SELECT meta->>'changed' AS c FROM audit_log WHERE clinic_id = $1 AND meta->>'section' = 'Forms and consent' ORDER BY id`, [b.clinicId]);
    expect(log.map((x) => x.c)).toEqual(['Privacy notice: status', 'Privacy notice: consent text (now v4)', 'Physio assessment added', 'Physio assessment removed']);
  });

  await q(`UPDATE clinic_users SET role = 'reception' WHERE id = $1`, [b.ownerId]);
  try {
    expect((await owner.get(F)).status).toBe(200);
    expect((await owner.put(inB(`/forms/${privacy.id}`), bodyOf(privacy))).status).toBe(403);
  } finally {
    await q(`UPDATE clinic_users SET role = 'owner' WHERE id = $1`, [b.ownerId]);
  }
});
