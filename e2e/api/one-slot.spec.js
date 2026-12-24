// Fifty people take the same time at the same moment: one gets it, the others are told it was taken (chart 5); and the
// database itself refuses a second booking of a practitioner at the same time.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, freeTime, makeBookable, publish } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA One Slot', slug: 'qa-e2e-one-slot', ownerEmail: 'qa-one-slot@example.test' };
test.afterAll(() => removeClinics([C.slug]));

test('fifty people, one time: one booking', async ({ newClient }) => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  const c = await clinicWithOwner(admin.ctx, C);
  await admin.dispose();
  const svc = await makeBookable(c);
  await publish(c);
  const people = await Promise.all(Array.from({ length: 50 }, () => newClient()));
  const slot = await freeTime(people[0], C.slug, svc.plain.id);
  const answers = await Promise.all(people.map((p) => p.post(P(`/c/${C.slug}/holds`), { serviceId: svc.plain.id, practitionerId: 'any', ...slot })));
  expect(answers.filter((r) => r.status === 201)).toHaveLength(1);
  expect(answers.filter((r) => r.status === 409 && r.error.code === 'TAKEN')).toHaveLength(49);
  expect((await one('SELECT count(*)::int AS n FROM appointments WHERE clinic_id = $1', [c.clinicId])).n).toBe(1);

  await q(`UPDATE appointments SET status = 'confirmed' WHERE clinic_id = $1`, [c.clinicId]);
  await expect(q(
    `INSERT INTO appointments (clinic_id, service_id, practitioner_id, starts_at, ends_at, busy_until, status) SELECT clinic_id, service_id, practitioner_id, starts_at, ends_at, busy_until, 'confirmed' FROM appointments WHERE clinic_id = $1`,
    [c.clinicId],
  )).rejects.toThrow(/exclusion constraint/);
});
