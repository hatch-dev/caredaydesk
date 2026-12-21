// A practitioner who hasn't saved working hours of their own works the clinic's opening hours: the booking page can be
// turned on, patients see times inside those hours, and a change to the clinic's hours carries over to them.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Default Hours', slug: 'qa-e2e-default-hours', ownerEmail: 'qa-default-hours@example.test' };
let c;
let svc;

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
  // Open Mon–Sat 10:00–12:00; the owner has no hours of their own.
  const week = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, d === 'sun' ? [] : [{ from: '10:00', to: '12:00' }]]));
  await q('UPDATE clinics SET opening_hours = $2 WHERE id = $1', [c.clinicId, JSON.stringify(week)]);
  await q('UPDATE clinic_users SET weekly_schedule = NULL WHERE id = $1', [c.ownerId]);
});
test.afterAll(() => removeClinics([C.slug]));

test('no saved hours: the practitioner works the clinic’s opening hours', async ({ newClient }) => {
  const owner = await newClient();
  expect((await owner.post(`/api/clinic/${C.slug}/auth/login`, { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await owner.post(`/api/clinic/${C.slug}/auth/mfa`, { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);

  const me = (await owner.get(`/api/clinic/${C.slug}/staff/${c.ownerId}`)).json.staff.practitioner;
  expect(me).toMatchObject({ hoursSet: false, workDays: 'Mon–Sat' });
  const setup = (await owner.get(`/api/clinic/${C.slug}/setup`)).json;
  expect(setup.overview.booking.blocked).toBeNull();
  expect((await owner.put(`/api/clinic/${C.slug}/setup/booking-page`, { live: true })).status).toBe(200);

  const patient = await newClient();
  const days = (await patient.get(P(`/c/${C.slug}/services/${svc.plain.id}/days?practitioner=any`))).json.days;
  const open = days.slice(2).filter((d) => d.status === 'open');
  expect(open.length).toBeGreaterThan(0);
  expect(open.every((d) => new Date(`${d.date}T00:00:00Z`).getUTCDay() !== 0), 'closed on Sundays').toBe(true);
  const times = (await patient.get(P(`/c/${C.slug}/services/${svc.plain.id}/times?practitioner=any&date=${open[0].date}`))).json.times;
  expect(times.length).toBeGreaterThan(0);
  expect(times.every((t) => t.time >= '10:00' && t.time < '12:00')).toBe(true);

  // The clinic's hours change: so do theirs.
  const later = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, d === 'sun' ? [] : [{ from: '14:00', to: '16:00' }]]));
  await q('UPDATE clinics SET opening_hours = $2 WHERE id = $1', [c.clinicId, JSON.stringify(later)]);
  const moved = (await patient.get(P(`/c/${C.slug}/services/${svc.plain.id}/times?practitioner=any&date=${open[0].date}`))).json.times;
  expect(moved.length).toBeGreaterThan(0);
  expect(moved.every((t) => t.time >= '14:00' && t.time < '16:00')).toBe(true);
});
