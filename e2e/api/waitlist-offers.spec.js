// Waiting-list offers (P04, P08, R01): a cancelled booking's time is offered to the people waiting for that service;
// each is messaged and sees the offer in My bookings for 30 minutes; the first to book it gets it, the others' offers
// end and they stay on the list.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, freeTime, hold, makeBookable, publish, removePatients, signInPatient } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Waitlist Dental', slug: 'qa-e2e-waitlist', ownerEmail: 'qa-waitlist-owner@example.test' };
const MOBILES = ['+91 98450 40001', '+91 98450 40002', '+91 98450 40003'];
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

const details = { agree: true, details: { name: 'Priya Sharma', dateOfBirth: '1990-05-14', gender: 'Female' } };

async function patient(newClient, mobile, name) {
  const client = await newClient();
  await signInPatient(client, mobile.replace('+91 ', ''));
  expect((await client.put(P('/me'), { name, dateOfBirth: '1988-02-02', gender: 'Male' })).status).toBe(200);
  return client;
}

test('a cancelled time goes to the waiting list; the first to book it gets it', async ({ newClient }) => {
  const priya = await newClient();
  await signInPatient(priya, MOBILES[0].replace('+91 ', ''));
  const slot = await freeTime(priya, C.slug, svc.plain.id);
  const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: 'any', ...slot });
  expect((await priya.post(P(`/holds/${h.hold.id}/details`), details, { headers: h.headers })).json.next).toBe('confirmed');

  const ravi = await patient(newClient, MOBILES[1], 'Ravi Kumar');
  const sita = await patient(newClient, MOBILES[2], 'Sita Rao');
  for (const who of [ravi, sita]) expect((await who.post(P(`/c/${C.slug}/waitlist`), { serviceId: svc.plain.id })).status).toBe(201);
  expect((await ravi.get(P('/bookings'))).json.waiting[0].offer).toBeNull();

  expect((await priya.post(P(`/bookings/${h.hold.id}/cancel`), { reason: 'Feeling better' })).status).toBe(200);

  const offerOf = async (who) => (await who.get(P('/bookings'))).json.waiting[0]?.offer ?? null;
  const offer = await offerOf(ravi);
  expect(offer).toEqual(expect.objectContaining({ date: slot.date, time: slot.time, practitionerId: c.ownerId, practitioner: 'Dr. QA Owner' }));
  expect(offer.minutesLeft).toBeGreaterThan(28);
  expect(offer.minutesLeft).toBeLessThanOrEqual(30);
  expect(await offerOf(sita)).toEqual(expect.objectContaining({ date: slot.date, time: slot.time }));
  const sent = await q(`SELECT recipient, body FROM message_log WHERE clinic_id = $1 AND template = 'waitlist_offer' ORDER BY recipient`, [c.clinicId]);
  expect(sent.map((m) => m.recipient)).toEqual([MOBILES[1], MOBILES[2]]);
  expect(sent[0].body).toContain('The first to book it in the next 30 minutes gets it');
  expect((await one(`SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action = 'waitlist.offered'`, [c.clinicId])).n).toBe(2);

  // Ravi books it first: Sita's offer ends and the time is taken for her; she stays on the list.
  const r = await hold(ravi, C.slug, { serviceId: svc.plain.id, practitionerId: offer.practitionerId, date: offer.date, time: offer.time });
  expect((await ravi.post(P(`/holds/${r.hold.id}/details`), { ...details, details: { name: 'Ravi Kumar', dateOfBirth: '1988-02-02', gender: 'Male' } }, { headers: r.headers })).json.next).toBe('confirmed');
  expect((await ravi.get(P('/bookings'))).json.waiting).toEqual([]);
  expect(await offerOf(sita)).toBeNull();
  const late = await sita.post(P(`/c/${C.slug}/holds`), { serviceId: svc.plain.id, practitionerId: offer.practitionerId, date: offer.date, time: offer.time });
  expect(late.error.code).toBe('TAKEN');
  expect((await sita.get(P('/bookings'))).json.waiting).toHaveLength(1);
});
