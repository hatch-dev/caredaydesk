// Audit & data (A05) through the API: the trail in words (who, action, record, change) with its filters, paging and
// export; discounts and reschedules inside the cutoff are logged; security and retention settings, with the idle
// sign-out time enforced; a patient's request to close their account handled with a note; reception can't see it.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable, removePatients } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Audit Dental', slug: 'qa-e2e-audit', ownerEmail: 'qa-audit-owner@example.test' };
const PORTAL_MOBILE = '+919845061001';
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let c;
let svc;

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await removeClinics([C.slug]);
  await removePatients([PORTAL_MOBILE]);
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
  await removePatients([PORTAL_MOBILE]);
});

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}

test('the trail, its filters and export; settings; data requests; who may see it', async ({ newClient }) => {
  const desk = await owner(newClient);
  const ok = async (res, status = 200) => {
    expect(res.status, JSON.stringify(res.json)).toBe(status);
    return res.json;
  };

  // A walk-in billed with a 10% discount.
  const p = (await ok(await desk.post(at('/patients'), { firstName: 'Meena', lastName: 'Iyer', dateOfBirth: '1979-03-03', gender: 'Female', mobile: '98450 61002' }), 201)).patient;
  const id = (await ok(await desk.post(at('/appointments'), { patientId: p.id, serviceId: svc.plain.id, mode: 'walk_in' }), 201)).appointments[0].id;
  await ok(await desk.post(at(`/visits/${id}/check-in`), { identityConfirmed: true }));
  await ok(await desk.post(at(`/visits/${id}/sign`), { items: [{ serviceId: svc.plain.id, done: true }] }));
  const line = (await ok(await desk.get(at(`/visits/${id}`)))).invoice.items[0];
  await ok(await desk.post(at(`/visits/${id}/invoice`), { items: [{ id: line.id, qty: 1, discountPct: 10 }] }));
  await ok(await desk.post(at(`/visits/${id}/invoice`), { items: [{ id: line.id, qty: 1, discountPct: 10 }] })); // unchanged: not logged again

  // A booking moved when it was an hour away (inside the free-cancellation cutoff).
  const today = (await ok(await desk.get(at('/reports')))).range.today;
  const day = addDays(today, 4);
  const free = (await ok(await desk.get(at(`/desk/times?serviceId=${svc.plain.id}&practitionerId=any&date=${day}`)))).times.filter((t) => t.free);
  const booked = (await ok(await desk.post(at('/appointments'), { patientId: p.id, serviceId: svc.plain.id, practitionerId: 'any', date: day, time: free[0].time }), 201)).appointments[0];
  await q(`UPDATE appointments SET starts_at = now() + interval '1 hour', ends_at = now() + interval '90 minutes' WHERE id = $1`, [booked.id]);
  await ok(await desk.post(at('/appointments'), { patientId: p.id, serviceId: svc.plain.id, practitionerId: 'any', date: day, time: free[1].time, rescheduleOf: booked.id, rescheduleReason: 'Patient asked' }), 201);

  // Teams and tasks are in the trail in words too, under their own area.
  await ok(await desk.post(at('/tasks/departments'), { name: 'Front office' }), 201);
  const teamRows = (await ok(await desk.get(at('/audit?period=today&area=tasks')))).rows;
  expect(teamRows.map((r) => [r.label, r.areaLabel])).toContainEqual(['Department added', 'Team and tasks']);

  const trail = await ok(await desk.get(at('/audit?period=today')));
  const find = (label) => trail.rows.find((r) => r.label === label);
  expect(find('Signed in')).toMatchObject({ who: 'Dr. QA Owner', area: 'sign_in', record: 'Dr. QA Owner', change: '2-step code' });
  expect(find('Patient registered')).toMatchObject({ who: 'Dr. QA Owner', record: 'Meena Iyer', areaLabel: 'Patients' });
  expect(trail.rows.filter((r) => r.label === 'Discount changed')).toEqual([
    expect.objectContaining({ area: 'billing', record: 'Draft invoice · Meena Iyer', change: `${line.name}: 0% → 10%` }),
  ]);
  expect(find('Appointment rescheduled').change).toMatch(/ → .* \(inside the cancellation cutoff\) · Patient asked$/);
  expect(find('Visit signed')).toMatchObject({ area: 'clinical', record: expect.stringMatching(/^Meena Iyer · CDD-\d+$/) });
  expect(trail.options.areas.map((a) => a.key)).toEqual(['sign_in', 'clinical', 'patients', 'appointments', 'billing', 'stock', 'messages', 'tasks', 'settings', 'permissions']);

  // Filters: an area, a person, "system".
  const billing = (await ok(await desk.get(at('/audit?period=today&area=billing')))).rows;
  expect(billing.length).toBeGreaterThan(0);
  expect(new Set(billing.map((r) => r.area))).toEqual(new Set(['billing']));
  expect((await ok(await desk.get(at(`/audit?period=today&who=${c.ownerId}`)))).rows.every((r) => r.who === 'Dr. QA Owner')).toBe(true);
  expect((await ok(await desk.get(at('/audit?period=today&who=system')))).rows.every((r) => ['System', 'CareDayDesk admin'].includes(r.who))).toBe(true);

  // Paging: 100 at a time, newest first.
  await q(`INSERT INTO audit_log (actor_type, actor_id, action, clinic_id, meta) SELECT 'clinic_user', $2, 'clinic.updated', $1, jsonb_build_object('section', 'Test', 'changed', 'Change ' || n)
           FROM generate_series(1, 120) n`, [c.clinicId, c.ownerId]);
  const page1 = await ok(await desk.get(at('/audit?period=today')));
  expect(page1.rows).toHaveLength(100);
  expect(page1.more).toBe(true);
  const page2 = await ok(await desk.get(at(`/audit?period=today&before=${page1.rows.at(-1).id}`)));
  expect(page2.more).toBe(false);
  expect(Number(page2.rows[0].id)).toBeLessThan(Number(page1.rows.at(-1).id));
  expect(page1.rows.length + page2.rows.length).toBe(trail.rows.length + 120);

  // Export: everything in the filter, and the export itself is logged.
  const exported = await ok(await desk.post(at('/audit/export'), { period: 'today' }));
  expect(exported.rows).toHaveLength(trail.rows.length + 120);
  expect((await ok(await desk.get(at('/audit?period=today')))).rows[0]).toMatchObject({ label: 'Audit log exported', change: expect.stringMatching(new RegExp(`^${trail.rows.length + 120} entries · \\d+ \\w{3} \\d{4} to \\d+ \\w{3} \\d{4}$`)) });

  // A portal patient of this clinic asks to close their account; the owner handles it with a note.
  const acc = await one(`INSERT INTO patient_accounts (mobile, close_requested_at) VALUES ($1, now() - interval '2 days') RETURNING id`, [PORTAL_MOBILE]);
  const pp = await one(`INSERT INTO patients (account_id, name) VALUES ($1, 'Kiran Das') RETURNING id`, [acc.id]);
  await q('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2)', [c.clinicId, pp.id]);
  const data = await ok(await desk.get(at('/audit/data')));
  expect(data.requests).toEqual([expect.objectContaining({ id: acc.id, patients: 'Kiran Das', contact: PORTAL_MOBILE, handled: null })]);
  expect(data.security).toMatchObject({ idleMinutes: 30, activeSessions: 1, backups: expect.objectContaining({ configured: true }) });
  expect(data.security.twoStep.find((r) => r.role === 'Owner')).toEqual({ role: 'Owner', required: true });
  expect(data.retention).toMatchObject({ clinicalYears: 7, financialYears: 8 });
  expect((await desk.post(at(`/audit/requests/${acc.id}/handle`), { note: '' })).json.error.fields.note).toMatch(/^Say what was done/);
  await ok(await desk.post(at(`/audit/requests/${acc.id}/handle`), { note: 'Portal closed; records kept for the retention period.' }));
  expect((await desk.post(at(`/audit/requests/${acc.id}/handle`), { note: 'again' })).json.error.code).toBe('HANDLED');
  expect((await ok(await desk.get(at('/audit/data')))).requests[0].handled).toMatchObject({ by: 'Dr. QA Owner', note: 'Portal closed; records kept for the retention period.' });

  // Reception has no audit log.
  const inv = await ok(await desk.post(at('/staff'), { name: 'Anita R', email: 'qa-audit-desk@example.test', role: 'reception', mobile: '+91 98450 61003', mobileCountry: 'IN' }), 201);
  const anita = await newClient();
  const { secret } = await acceptInvite(anita.ctx, inv.staff.id, 'Audit-Desk-2026');
  expect((await anita.post(at('/auth/login'), { email: 'qa-audit-desk@example.test', password: 'Audit-Desk-2026' })).status).toBe(200);
  expect((await anita.post(at('/auth/mfa'), { code: await freshClinicCode(secret, inv.staff.id) })).status).toBe(200);
  expect((await anita.get(at('/audit'))).status).toBe(403);
  expect((await anita.get(at('/audit/data'))).status).toBe(403);
  expect((await anita.put(at('/audit/data'), { idleMinutes: 120, clinicalYears: 7, financialYears: 8 })).status).toBe(403);

  // Settings: checked, saved, logged; the idle time then applies.
  expect((await desk.put(at('/audit/data'), { idleMinutes: 45, clinicalYears: 7, financialYears: 8 })).status).toBe(422);
  const saved = await ok(await desk.put(at('/audit/data'), { idleMinutes: 15, clinicalYears: 10, financialYears: 8 }));
  expect(saved.changed).toEqual(['Sign out after inactivity: 30 → 15 minutes', 'Keep clinical records: 7 → 10 years']);
  expect((await ok(await desk.get(at('/audit?period=today&area=settings')))).rows[0]).toMatchObject({
    label: 'Settings changed', change: 'Security and data: Sign out after inactivity: 30 → 15 minutes; Keep clinical records: 7 → 10 years',
  });
  await q(`UPDATE clinic_sessions SET last_seen_at = now() - interval '20 minutes' WHERE clinic_user_id = $1`, [c.ownerId]);
  const idle = await desk.get(at('/audit/data'));
  expect(idle.status).toBe(401);
  expect(idle.json.error.message).toBe('You were signed out after 15 minutes idle. Sign in again.');
});
