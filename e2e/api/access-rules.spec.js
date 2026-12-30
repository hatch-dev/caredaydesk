// Who gets in and what they may see (charts 2 and 4): support access only with the owner's permission, for a while, view
// only and without patients; the platform's activity log leaves patients out; a manager can't touch the owner's account;
// wrong 2-step codes lock the sign-in; and a page refreshing itself doesn't keep an unattended screen signed in.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { timeStep, totpAt } from '../support/totp.js';

freshApiServerPerFile();
test.describe.configure({ timeout: 120_000 });

const C = { name: 'QA Access Clinic', slug: 'qa-e2e-access', ownerEmail: 'qa-access-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let admin;
let c;
const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};

test.beforeAll(async () => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  c = await clinicWithOwner(admin.ctx, C);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 5 WHERE clinic_id = $1', [c.clinicId]);
});
test.afterAll(async () => {
  await admin.dispose();
  await removeClinics([C.slug]);
});

async function signInAs(client, email, password, userId, secret) {
  ok(await client.post(at('/auth/login'), { email, password }));
  ok(await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, userId) }));
  return client;
}
const owner = async (newClient) => signInAs(await newClient(), C.ownerEmail, OWNER_PASSWORD, c.ownerId, c.secret);

test('support access: asked, allowed by the owner, view only without patients, ended at once', async ({ newClient }) => {
  const doc = await owner(newClient);
  ok(await doc.post(at('/patients'), { firstName: 'Kiran', lastName: 'Patel', dateOfBirth: '1985-02-01', gender: 'Male', mobile: '98450 61771', email: 'p9845061771@example.test' }), 201);
  const A = (path) => `/api/clinics/${c.clinicId}${path}`;
  expect((await admin.post(A('/support-access/open'))).json.error.code).toBe('NOT_ALLOWED');
  expect((await admin.post(A('/support-access'), { reason: 'x', hours: 3 })).json.error.fields).toEqual({ reason: 'Say why, in a few words (the clinic reads it)', hours: 'Choose how long' });
  ok(await admin.post(A('/support-access'), { reason: 'Check the booking hours', hours: 4 }), 201);
  expect((await admin.post(A('/support-access'), { reason: 'Again please', hours: 1 })).status).toBe(409);
  expect((await admin.post(A('/support-access/open'))).status, 'not allowed yet').toBe(403);

  expect(ok(await doc.get(at('/alerts'))).alerts.find((a) => a.key === 'support')).toMatchObject({ detail: 'Check the booking hours · for 4 hours' });
  const [r] = ok(await doc.get(at('/audit/data'))).support.requests;
  expect(r).toMatchObject({ status: 'requested', reason: 'Check the booking hours' });
  ok(await doc.post(at(`/support-access/${r.id}`), { action: 'allow' }));
  expect((await doc.post(at(`/support-access/${r.id}`), { action: 'decline' })).status).toBe(409);
  expect(ok(await admin.get(A(''))).support).toMatchObject({ status: 'approved' });

  ok(await admin.post(A('/support-access/open')));
  expect(ok(await admin.get(at('/auth/session'))).user).toMatchObject({ name: 'CareDayDesk support', role: 'support', support: { until: expect.any(String) } });
  for (const page of ['/meta', '/setup', '/hours', '/services', '/staff', `/staff/${c.ownerId}`]) ok(await admin.get(at(page)));
  for (const page of ['/patients', '/today', '/calendar', '/messages/log', '/invoices', '/audit', `/staff/${c.ownerId}/upcoming`]) {
    expect((await admin.get(at(page))).json.error.code, page).toBe('SUPPORT_VIEW_ONLY');
  }
  expect((await admin.put(at('/hours'), {})).json.error.code).toBe('SUPPORT_VIEW_ONLY');
  expect((await admin.post(at(`/support-access/${r.id}`), { action: 'end' })).json.error.code).toBe('SUPPORT_VIEW_ONLY');

  ok(await doc.post(at(`/support-access/${r.id}`), { action: 'end' }));
  expect((await admin.get(at('/setup'))).status, 'out at once').toBe(401);
  const steps = await q(`SELECT action FROM audit_log WHERE clinic_id = $1 AND action LIKE 'support_access.%' ORDER BY id`, [c.clinicId]);
  expect(steps.map((x) => x.action.split('.')[1])).toEqual(['requested', 'allowed', 'opened', 'ended']);

  // The platform's activity log: the workspace and its staff, never patients; the clinic sees that it was read.
  const { entries } = ok(await admin.get(A('/activity')));
  expect(entries.some((e) => e.action === 'clinic.created')).toBe(true);
  expect(entries.filter((e) => /^(patient|appointment|visit|payment|invoice)/.test(e.action))).toEqual([]);
  expect((await one(`SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action = 'clinic.activity_viewed'`, [c.clinicId])).n).toBe(1);
});

test('a manager can’t change the owner’s account; wrong codes lock the sign-in; background refreshes are not activity', async ({ newClient }) => {
  const doc = await owner(newClient);
  const invite = ok(await doc.post(at('/staff'), { name: 'Mina Manager', email: 'qa-access-manager@example.test', role: 'manager', mobile: '+91 98450 23399', mobileCountry: 'IN' }), 201).staff;
  const { secret } = await acceptInvite(doc.ctx, invite.id, 'Access-Desk-2026');
  const manager = await signInAs(await newClient(), 'qa-access-manager@example.test', 'Access-Desk-2026', invite.id, secret);
  expect(ok(await manager.get(at(`/staff/${c.ownerId}`))).can).toMatchObject({ editProfile: false, passwordReset: false, signOut: false });
  for (const [path, body] of [['/password-reset', {}], ['/sign-out', {}]]) {
    const res = await manager.post(at(`/staff/${c.ownerId}${path}`), body);
    expect([res.status, res.json?.error?.code], path).toEqual([403, 'OWNER_ONLY']);
  }

  // An unattended screen refreshing itself.
  const seen = async () => (await one('SELECT last_seen_at FROM clinic_sessions WHERE clinic_user_id = $1 AND stage = $2', [invite.id, 'active'])).last_seen_at.getTime();
  await q(`UPDATE clinic_sessions SET last_seen_at = now() - interval '20 minutes' WHERE clinic_user_id = $1`, [invite.id]);
  const before = await seen();
  ok(await manager.get(at('/notifications'), { headers: { 'X-Background': '1' } }));
  expect(await seen()).toBe(before);
  ok(await manager.get(at('/notifications')));
  expect(await seen()).toBeGreaterThan(before);

  // Five wrong codes: locked for 15 minutes, also for a new sign-in with the right password.
  const thief = await newClient();
  ok(await thief.post(at('/auth/login'), { email: 'qa-access-manager@example.test', password: 'Access-Desk-2026' }));
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await thief.post(at('/auth/mfa'), { code: '000000' })).json.error.code);
  expect(codes).toEqual(['INVALID_CODE', 'INVALID_CODE', 'INVALID_CODE', 'INVALID_CODE', 'TOO_MANY_ATTEMPTS']);
  expect((await thief.post(at('/auth/login'), { email: 'qa-access-manager@example.test', password: 'Access-Desk-2026' })).status).toBe(423);
});

test('someone whose role leaves 2-step optional turns it on later: their password, a code, backup codes', async ({ newClient }) => {
  const doc = await owner(newClient);
  expect((await doc.post(at('/auth/two-step'))).json.error.code).toBe('TWO_STEP_ON');
  await q('UPDATE clinic_users SET totp_enabled = false, totp_secret_enc = NULL, totp_last_counter = NULL WHERE id = $1', [c.ownerId]);
  expect(ok(await doc.get(at('/auth/session'))).user.canTurnOnTwoStep).toBe(true);
  const { mfa } = ok(await doc.post(at('/auth/two-step')));
  const code = totpAt(mfa.secret.replace(/\s/g, ''), timeStep());
  expect((await doc.post(at('/auth/two-step/confirm'), { password: 'wrong', code })).json.error.fields).toEqual({ password: 'That isn’t your password' });
  expect((await doc.post(at('/auth/two-step/confirm'), { password: OWNER_PASSWORD, code: code === '000000' ? '111111' : '000000' })).json.error.fields.code).toContain('didn\'t work');
  expect(ok(await doc.post(at('/auth/two-step/confirm'), { password: OWNER_PASSWORD, code: totpAt(mfa.secret.replace(/\s/g, ''), timeStep()) })).backupCodes.length).toBeGreaterThan(5);
  expect(ok(await doc.get(at('/auth/session'))).user.canTurnOnTwoStep).toBe(false);
  expect(ok(await (await newClient()).post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).next).toBe('mfa');
});
