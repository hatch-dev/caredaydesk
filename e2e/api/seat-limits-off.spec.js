// With SEAT_LIMITS off (the default for now), a clinic invites as many practitioners and staff as it needs: no
// "seats in use" refusals, no seat totals. The rest of the suite runs with SEAT_LIMITS=on to keep the limits tested.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E, SERVER_ENV } from '../support/env.js';
import { q } from '../support/db.js';

freshApiServerPerFile();

// Free plan: 4 practitioner seats and 1 staff login, which this clinic goes past.
const C = { name: 'QA No Seat Limits', slug: 'qa-e2e-no-seats', ownerEmail: 'qa-noseats-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const MOBILE = { mobile: '+91 98450 12345', mobileCountry: 'IN' };
let adminSecret;
let c;

test.beforeAll(async ({ apiServer }) => {
  SERVER_ENV.SEAT_LIMITS = 'off';
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
  await removeClinics([C.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
});
test.afterAll(async ({ apiServer }) => {
  SERVER_ENV.SEAT_LIMITS = 'on';
  await apiServer.restart();
  await removeClinics([C.slug]);
});

async function signInOwner(client) {
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}

test('no seat limits: more practitioners and staff than the plan includes, no seat totals', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const plan = (await q('SELECT practitioner_seats, staff_logins_included FROM clinic_subscriptions WHERE clinic_id = $1', [c.clinicId]))[0];
  expect(plan).toEqual({ practitioner_seats: 4, staff_logins_included: 1 });

  const services = await q(`SELECT id FROM clinic_services WHERE clinic_id = $1 AND specialty = 'dental' ORDER BY created_at, name`, [c.clinicId]);
  const practitioner = (i) => ({
    name: `Dr Seat ${i}`, email: `qa-noseats-p${i}@example.test`, role: 'practitioner', ...MOBILE,
    practitioner: { displayName: `Dr. Seat ${i}`, specialty: 'dental', qualifications: 'BDS', registrationNo: `KA-${i}`, languages: ['English'], serviceIds: [services[0].id], showOnline: true, choosableByName: true },
  });
  // The owner plus 5 practitioners: past the plan's 4 seats.
  for (let i = 1; i <= 5; i++) {
    const res = await owner.post(at('/staff'), practitioner(i));
    expect(res.status, JSON.stringify(res.json)).toBe(201);
  }
  // 3 staff logins: past the plan's 1.
  const ids = {};
  for (const [role, name] of [['reception', 'Desk A'], ['reception', 'Desk B'], ['nurse', 'Nurse C']]) {
    const res = await owner.post(at('/staff'), { name, email: `qa-noseats-${name.replace(' ', '').toLowerCase()}@example.test`, role, ...MOBILE });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    ids[name] = res.json.staff.id;
  }

  const list = (await owner.get(at('/staff'))).json;
  expect(list.staff).toHaveLength(9);
  expect(list.seats).toEqual({ practitioners: { used: 6, total: null }, staffLogins: { used: 3, total: null } });

  // A role change into a practitioner, and a reactivation, aren't refused for seats either.
  await acceptInvite(owner.ctx, ids['Desk A'], 'No-Seats-Desk-2026');
  const toPractitioner = await owner.put(at(`/staff/${ids['Desk A']}/role`), { role: 'practitioner', specialty: 'dental', reason: 'Seat test' });
  expect(toPractitioner.status, JSON.stringify(toPractitioner.json)).toBe(200);
  expect((await owner.post(at(`/staff/${ids['Desk B']}/deactivate`), { reason: 'left' })).status).toBe(200);
  expect((await owner.post(at(`/staff/${ids['Desk B']}/reactivate`))).status).toBe(200);
  expect((await owner.get(at('/staff'))).json.seats).toEqual({ practitioners: { used: 7, total: null }, staffLogins: { used: 2, total: null } });
});
