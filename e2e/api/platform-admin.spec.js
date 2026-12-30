// The platform admin's own pages: the audit log (admins and workspaces only, never patients) with its filters and
// paging, and the clinic list's activity figures and "needs attention" reasons.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { ADMIN, E2E, SERVER_DIR } from '../support/env.js';

freshApiServerPerFile();
test.describe.configure({ timeout: 120_000 });

const A = { name: 'QA Platform Clinic', slug: 'qa-e2e-platform', ownerEmail: 'qa-platform-owner@example.test' };
const B = { name: 'QA Platform Gone', slug: 'qa-e2e-platform-gone', ownerEmail: 'qa-platform-gone@example.test' };
const PATIENT = 'Zubeida Platformtest';
let admin;
let a;
let adminId;
const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};
const log = async (params = {}) => ok(await admin.get(`/api/audit-log?${new URLSearchParams(params)}`));
const row = async (id = a.clinicId) => ok(await admin.get('/api/clinics')).clinics.find((c) => c.id === id);

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([A.slug, B.slug]);
  admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  a = await clinicWithOwner(admin.ctx, A);
  adminId = (await one('SELECT id FROM admins WHERE lower(email) = $1', [ADMIN.email])).id;
});
test.afterAll(async () => {
  await admin.dispose();
  await removeClinics([A.slug, B.slug]);
});

test('the audit log shows what admins did in plain words, and nothing about patients', async ({ newClient }) => {
  const doc = await newClient();
  ok(await doc.post(`/api/clinic/${A.slug}/auth/login`, { email: A.ownerEmail, password: OWNER_PASSWORD }));
  ok(await doc.post(`/api/clinic/${A.slug}/auth/mfa`, { code: await freshClinicCode(a.secret, a.ownerId) }));
  const [firstName, lastName] = PATIENT.split(' ');
  ok(await doc.post(`/api/clinic/${A.slug}/patients`, { firstName, lastName, dateOfBirth: '1985-02-01', gender: 'Female', mobile: '98450 61791', email: 'p9845061791@example.test' }), 201);
  ok(await doc.get(`/api/clinic/${A.slug}/patients`));

  ok(await admin.put(`/api/clinics/${a.clinicId}/limits`, { storageGb: 9, smsPerMonth: 100, whatsappPerMonth: 100 }));
  ok(await admin.post(`/api/clinics/${a.clinicId}/support-access`, { reason: 'Check the opening hours', hours: 1 }), 201);
  ok(await admin.post(`/api/clinics/${a.clinicId}/suspend`, { reason: 'Asked by the owner' }));
  ok(await admin.post(`/api/clinics/${a.clinicId}/reactivate`));
  await (await newClient()).post('/api/auth/login', { email: 'nobody@example.test', password: 'wrong-password' });

  const { rows, options, period } = await log({ clinic: a.clinicId });
  expect(period).toBe('30d');
  expect(rows.map((r) => r.label)).toEqual([
    'Workspace reactivated', 'Workspace suspended', 'Support access requested', 'Specialties or limits changed', 'Invite accepted', 'Owner invited', 'Workspace created',
  ]);
  const by = Object.fromEntries(rows.map((r) => [r.action, r]));
  expect(by['clinic.suspended']).toMatchObject({ who: ADMIN.name, clinic: A.name, clinicId: a.clinicId, type: 'clinics', details: 'Reason: Asked by the owner' });
  expect(by['support_access.requested']).toMatchObject({ type: 'support', details: 'Check the opening hours · for 1 hour' });
  expect(by['clinic.modules_changed']).toMatchObject({ type: 'plans', details: expect.stringMatching(/^Storage: \d+ GB → 9 GB/) });
  expect(by['clinic.invite_accepted']).toMatchObject({ type: 'invites', who: 'Dr QA Owner (clinic owner)' });
  expect(by['clinic.created'].details).toBe('Plan: Free');
  expect(options.clinics.some((c) => c.id === a.clinicId)).toBe(true);

  const all = await log({ period: 'today', tz: 'Asia/Kolkata' });
  expect(all.rows.find((r) => r.action === 'auth.failed')).toMatchObject({ label: 'Admin sign-in failed', who: 'Not signed in', details: 'Email entered: nobody@example.test' });
  expect(all.rows.some((r) => r.action === 'auth.sign_in' && r.who === ADMIN.name && r.details === '2-step code')).toBe(true);
  expect(JSON.stringify(all)).not.toContain('Platformtest');
  expect(all.rows.filter((r) => /^(patient|appointment|visit|payment|invoice|clinic_auth\.sign)/.test(r.action))).toEqual([]);

  // The clinic page's own log uses the same words, and leaves the patient out too.
  const { entries } = ok(await admin.get(`/api/clinics/${a.clinicId}/activity`));
  expect(entries.find((e) => e.action === 'clinic.suspended')).toMatchObject({ label: 'Workspace suspended', details: 'Reason: Asked by the owner' });
  expect(JSON.stringify(entries)).not.toContain('Platformtest');
  expect(entries[0]).not.toHaveProperty('meta');
});

test('filters: type, admin, own dates; odd values fall back; only signed-in admins', async ({ newClient }) => {
  const types = async (params) => [...new Set((await log(params)).rows.map((r) => r.type))];
  expect(await types({ type: 'support', clinic: a.clinicId })).toEqual(['support']);
  expect(await types({ type: 'sign_in' })).toEqual(['sign_in']);
  expect((await log({ admin: adminId })).rows.every((r) => r.who === ADMIN.name)).toBe(true);
  expect((await log({ admin: '00000000-0000-4000-8000-000000000000' })).rows).toEqual([]);

  expect(await log({ period: 'custom', from: '2020-01-01', to: '2020-01-31' })).toMatchObject({ period: 'custom', from: '2020-01-01', to: '2020-01-31', rows: [], more: false });
  for (const odd of [{ period: 'custom', from: '2026-02-31', to: '2026-03-01' }, { period: 'custom', from: '2026-03-02', to: '2026-03-01' }, { period: 'toString', tz: 'Not/AZone', type: 'constructor', clinic: "' OR 1=1", before: '9'.repeat(40) }]) {
    expect((await log(odd)).period).toBe('30d');
  }
  expect((await (await newClient()).get('/api/audit-log')).status).toBe(401);

  // A support admin reads it too: the super-admin role is only about deleting clinics.
  await q(`UPDATE admins SET role = 'support' WHERE id = $1`, [adminId]);
  try {
    expect((await log()).rows.length).toBeGreaterThan(0);
  } finally {
    await q(`UPDATE admins SET role = 'super_admin' WHERE id = $1`, [adminId]);
  }
});

test('pages of 50, without gaps or repeats, and an index that covers the same entries', async () => {
  await q(`INSERT INTO audit_log (actor_type, actor_id, action, clinic_id, created_at) SELECT 'admin', $1, 'clinic.activity_viewed', $2, '2021-05-05T10:00:00Z' FROM generate_series(1, 120)`, [adminId, a.clinicId]);
  const range = { period: 'custom', from: '2021-05-05', to: '2021-05-05', clinic: a.clinicId };
  const seen = [];
  let before;
  const sizes = [];
  for (let more = true; more;) {
    const page = await log({ ...range, ...(before ? { before } : {}) });
    sizes.push(page.rows.length);
    seen.push(...page.rows.map((r) => r.id));
    before = seen.at(-1);
    more = page.more;
  }
  expect(sizes).toEqual([50, 50, 20]);
  expect(new Set(seen).size).toBe(120);
  // The index and the page's condition are written in two places: this fails when they drift apart.
  const src = fs.readFileSync(path.join(SERVER_DIR, 'src/services/platformAudit.js'), 'utf8');
  const sql = src.match(/const PLATFORM_SQL = `([^`]+)`/)[1];
  const [index] = await q(`SELECT indexdef FROM pg_indexes WHERE indexname = 'audit_log_platform'`);
  for (const action of sql.match(/'[a-z_]+\.[a-z0-9_]+'/g)) expect(index.indexdef, action).toContain(action);
});

test('a deleted clinic keeps its name in the log', async () => {
  const { id: last } = await one('SELECT max(id) AS id FROM audit_log');
  const gone = await clinicWithOwner(admin.ctx, B);
  ok(await admin.post(`/api/clinics/${gone.clinicId}/suspend`, { reason: 'Closing down' }));
  ok(await admin.del(`/api/clinics/${gone.clinicId}`, { body: { confirmSlug: B.slug } }));
  const rows = (await log({ period: 'today', type: 'clinics' })).rows.filter((r) => r.clinic === B.name && Number(r.id) > Number(last));
  expect(rows.map((r) => r.action)).toEqual(['clinic.deleted', 'clinic.suspended', 'clinic.created', 'clinic_draft.started']);
  expect(rows[0]).toMatchObject({ label: 'Clinic deleted', clinicId: null, details: `Workspace: ${B.slug}` });
});

test('the clinic list: patients, bookings, storage and last activity as counts', async () => {
  const before = await row();
  expect(before.activity).toMatchObject({ patients: 1, bookings30: 0, storage: { bytes: 0, limitGb: 9, share: 0 } });
  expect(new Date(before.activity.lastActivityAt) > Date.now() - 600_000).toBe(true);
  expect(JSON.stringify(before)).not.toContain('Platformtest');

  const service = await one('SELECT id FROM clinic_services WHERE clinic_id = $1 LIMIT 1', [a.clinicId]);
  const book = (status, made) => q(
    `INSERT INTO appointments (clinic_id, service_id, practitioner_id, starts_at, ends_at, busy_until, status, created_at)
     VALUES ($1, $2, $3, now() + interval '3 days', now() + interval '3 days 30 minutes', now() + interval '3 days 30 minutes', $4, now() - $5::interval)`,
    [a.clinicId, service.id, a.ownerId, status, made],
  );
  await book('cancelled', '2 days');
  await book('released', '2 days');
  await book('cancelled', '40 days');
  const { patient_id: patient } = await one('SELECT patient_id FROM clinic_patients WHERE clinic_id = $1', [a.clinicId]);
  const file = (size, removed) => q(
    `INSERT INTO patient_documents (clinic_id, patient_id, title, file_name, mime, size_bytes, sha256, storage_key, iv, auth_tag, removed_at)
     VALUES ($1, $2, 'x', 'x.pdf', 'application/pdf', $3, 'x', gen_random_uuid()::text, 'x', 'x', $4)`,
    [a.clinicId, patient, size, removed ? new Date() : null],
  );
  await q('UPDATE clinic_subscriptions SET storage_gb = 1 WHERE clinic_id = $1', [a.clinicId]);
  await file(850_000_000);
  await file(100_000_000, true);
  let c = await row();
  expect(c.activity).toMatchObject({ patients: 1, bookings30: 1, storage: { bytes: 850_000_000, limitGb: 1 } });
  expect(c.attention, '79%: not yet').toEqual([]);

  await file(10_000_000);
  c = await row();
  expect(c.attention).toEqual([{ key: 'storage', label: 'Storage 80% full', since: null }]);
  await q('DELETE FROM patient_documents WHERE clinic_id = $1', [a.clinicId]);
});

test('system health: a failed message to a patient doesn’t show their address', async () => {
  const fail = (template, recipient) => q(
    `INSERT INTO message_log (clinic_id, template, channel, recipient, status, error) VALUES ($1, $2, 'email', $3, 'failed', $4)`,
    [a.clinicId, template, recipient, `550 <${recipient}> unknown user`],
  );
  await fail('booking_confirmed', 'zubeida@patients.test');
  await fail('clinic.invite', 'qa-platform-new@example.test');
  const { recentFailures } = ok(await admin.get('/api/system-health'));
  expect(recentFailures.slice(0, 2).map((f) => [f.recipient, f.error, f.clinic])).toEqual([
    ['qa-platform-new@example.test', '550 <qa-platform-new@example.test> unknown user', A.name],
    ['z•••@patients.test', '550 <z•••@patients.test> unknown user', A.name],
  ]);
});

test('needs attention: gone quiet, setup unfinished, invite not accepted; never a suspended clinic', async () => {
  const labels = async () => (await row()).attention.map((x) => x.label);
  const days = (n) => `now() - interval '${n} days'`;
  const user = (set) => q(`UPDATE clinic_users SET ${set} WHERE id = $1`, [a.ownerId]);
  expect(await labels()).toEqual([]);
  await user(`last_login_at = ${days(13)}, activated_at = ${days(6)}`);
  expect(await labels(), 'not yet').toEqual([]);
  await user(`last_login_at = ${days(20)}, activated_at = ${days(30)}`);
  const { onboarding } = await row();
  expect(await labels()).toEqual(['No sign-in for 20 days', `Setup unfinished: ${onboarding.done} of 7 steps`]);
  // The clinic's page, and the dashboard's list and tile, say the same.
  expect(ok(await admin.get(`/api/clinics/${a.clinicId}`)).attention.map((x) => x.key)).toEqual(['quiet', 'setup']);
  const dash = ok(await admin.get('/api/dashboard'));
  expect(dash.stats.needAttention).toBe(ok(await admin.get('/api/clinics')).clinics.filter((c) => c.attention.length).length);

  // Accepted, but nobody ever signed in: counted from the day the owner accepted.
  await user(`last_login_at = NULL, activated_at = ${days(15)}`);
  expect((await labels())[0]).toBe('No sign-in for 15 days');

  await user(`status = 'invited', activated_at = NULL`);
  expect(await labels()).toEqual(['Invite not accepted']);
  await q(`UPDATE clinic_invites SET expires_at = ${days(1)} WHERE clinic_user_id = $1`, [a.ownerId]);
  expect(await labels()).toEqual(['Invite expired']);
  await q(`UPDATE clinics SET status = 'suspended' WHERE id = $1`, [a.clinicId]);
  expect(await labels()).toEqual([]);
});
