// Smaller MVP features through the API: "keep me signed in on this device" (A00), moving the next invoice or receipt
// number forward (A02.7), the dashboard's invite-pending and suspended counts (S03), and a patient's own account
// changes in the clinic's audit trail (P10).
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, PATIENT_PASSWORD, removePatients, signInPatient } from '../support/portal.js';

freshApiServerPerFile();
// Each admin sign-in waits for an unused 30-second authenticator code, and a test here can need two of them.
test.describe.configure({ timeout: 120_000 });

const C = { name: 'QA MVP Extras', slug: 'qa-e2e-mvp-extras', ownerEmail: 'qa-mvpx-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const MOBILE = '+91 98450 33001';
let adminSecret;
let c;

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
});

const password = (client) => client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD });

test('a trusted device skips the code for 30 days; other devices and a password reset still need it', async ({ newClient }) => {
  const phone = await newClient();
  expect((await password(phone)).json.next).toBe('mfa');
  const mfa = await phone.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId), trustDevice: true });
  expect(mfa.status, JSON.stringify(mfa.json)).toBe(200);
  const device = await one('SELECT expires_at - created_at AS span FROM clinic_trusted_devices WHERE clinic_user_id = $1', [c.ownerId]);
  expect(device.span.days).toBe(30);

  // Signed out, then back in on the same device: the password is enough, and the sign-in says so in the log.
  expect((await phone.post(at('/auth/logout'))).status).toBe(200);
  const again = await password(phone);
  expect(again.json.next, JSON.stringify(again.json)).toBe('done');
  expect((await phone.get(at('/auth/session'))).status).toBe(200);
  expect((await one(`SELECT meta FROM audit_log WHERE action = 'clinic_auth.sign_in' AND actor_id = $1 ORDER BY created_at DESC LIMIT 1`, [c.ownerId])).meta).toEqual({ method: 'trusted_device' });

  // Another browser still needs the code.
  expect((await password(await newClient())).json.next).toBe('mfa');

  // Expired: the code again.
  await q(`UPDATE clinic_trusted_devices SET expires_at = now() - interval '1 minute' WHERE clinic_user_id = $1`, [c.ownerId]);
  await phone.post(at('/auth/logout'));
  expect((await password(phone)).json.next).toBe('mfa');
});

test('the next invoice and receipt numbers can move forward, never back to one already used', async ({ newClient }) => {
  const owner = await newClient();
  await password(owner);
  expect((await owner.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  const T = at('/tax');
  const year = String(new Date().getFullYear());
  const base = { taxId: '', pricesIncludeTax: false, invoiceFormat: 'QA-{YYYY}-{0001}', receiptFormat: 'QR-{0001}', footer: 'Thanks' };
  expect((await owner.put(T, base)).status).toBe(200);

  // Carry on from an earlier system: invoices from 501, receipts from 90.
  const moved = (await owner.put(T, { ...base, invoiceNext: 501, receiptNext: 90 })).json;
  expect(moved.changed).toEqual([`Next invoice number QA-${year}-0501`, 'Next receipt number QR-0090']);
  expect(moved.next.invoice.yearly).toBe(501);
  expect(moved.next.receipt.running).toBe(90);
  // The same numbers again change nothing; going back to a used one is refused.
  expect((await owner.put(T, { ...base, invoiceNext: 501 })).json.changed).toEqual([]);
  await q(`UPDATE clinic_counters SET last = 520 WHERE clinic_id = $1 AND kind = 'invoice'`, [c.clinicId]);
  expect((await owner.put(T, { ...base, invoiceNext: 510 })).json.error.fields).toEqual({ invoiceNext: `QA-${year}-0520 is already used. Use 521 or more.` });
  expect((await owner.put(T, { ...base, invoiceNext: 0 })).json.error.fields).toEqual({ invoiceNext: 'Enter 1 or more' });
});

test('the dashboard counts clinics waiting on the owner’s invite and suspended clinics', async () => {
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    const stats = async () => (await admin.get('/api/dashboard')).json.stats;
    const before = await stats();
    expect(before).toEqual(expect.objectContaining({ invitePending: expect.any(Number), suspended: expect.any(Number) }));
    // Platform tiles: patients on every clinic's list and bookings made this month, across all clinics.
    expect(before).toEqual(expect.objectContaining({
      onTrial: expect.any(Number), pastDue: expect.any(Number),
      patients: { count: expect.any(Number), newThisMonth: expect.any(Number) },
      bookingsThisMonth: { count: expect.any(Number), online: expect.any(Number) },
    }));
    const patients = (await one('SELECT count(*)::int AS n FROM clinic_patients')).n;
    expect(before.patients.count).toBe(patients);
    expect((await one(`SELECT status FROM clinic_users WHERE id = $1`, [c.ownerId])).status).toBe('active');
    await q(`UPDATE clinic_users SET status = 'invited' WHERE id = $1`, [c.ownerId]);
    expect((await stats()).invitePending).toBe(before.invitePending + 1);
    await q(`UPDATE clinics SET status = 'suspended' WHERE id = $1`, [c.clinicId]);
    const after = await stats();
    expect(after.suspended).toBe(before.suspended + 1);
    expect(after.invitePending).toBe(before.invitePending);
  } finally {
    await admin.dispose();
  }
});

test('a patient’s own changes, data downloads and close requests are in the clinic’s audit trail', async ({ newClient }) => {
  const priya = await newClient();
  await signInPatient(priya, MOBILE.replace('+91 ', ''));
  const acc = await one('SELECT id FROM patient_accounts WHERE mobile = $1', [MOBILE]);
  const self = await one(`INSERT INTO patients (account_id, name, relation) VALUES ($1, 'Priya Sharma', 'self') RETURNING id`, [acc.id]);
  await q('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2)', [c.clinicId, self.id]);

  expect((await priya.put(P('/me'), { name: 'Priya Sharma', dateOfBirth: '1990-04-12', gender: 'Female', email: 'priya@example.test', currentPassword: PATIENT_PASSWORD })).status).toBe(200);
  expect((await priya.put(P('/me/prefs'), { whatsapp: false, sms: true, email: true })).status).toBe(200);
  expect((await priya.post(P('/me/family'), { name: 'Aarav Sharma', relation: 'child', dateOfBirth: '2018-06-01', gender: 'Male' })).status).toBe(201);
  expect((await priya.get(P('/me/export'))).status).toBe(200);
  expect((await priya.post(P('/me/close'))).status).toBe(200);
  expect((await priya.post(P('/me/close'))).status).toBe(200);

  const rows = await q(`SELECT action, actor_type, target_id FROM audit_log WHERE clinic_id = $1 AND action LIKE 'portal.%' ORDER BY created_at`, [c.clinicId]);
  expect(rows.map((r) => r.action)).toEqual(['portal.profile_updated', 'portal.prefs_updated', 'portal.family_added', 'portal.data_downloaded', 'portal.close_requested']);
  expect(rows.every((r) => r.actor_type === 'patient')).toBe(true);
});

test('a patient can turn down a waiting-list offer and stay on the list', async ({ newClient }) => {
  const priya = await newClient();
  await signInPatient(priya, MOBILE.replace('+91 ', ''));
  const acc = await one('SELECT id FROM patient_accounts WHERE mobile = $1', [MOBILE]);
  const self = await one(`INSERT INTO patients (account_id, name, relation) VALUES ($1, 'Priya Sharma', 'self') RETURNING id`, [acc.id]);
  const svc = await one('SELECT id, name FROM clinic_services WHERE clinic_id = $1 AND is_active ORDER BY name LIMIT 1', [c.clinicId]);
  const w = await one(
    `INSERT INTO waitlist_entries (clinic_id, account_id, patient_id, service_id, offer_at, offer_practitioner_id, offer_expires_at, offered_at)
     VALUES ($1, $2, $3, $4, now() + interval '2 days', $5, now() + interval '30 minutes', now()) RETURNING id`,
    [c.clinicId, acc.id, self.id, svc.id, c.ownerId],
  );
  expect((await priya.post(P(`/waitlist/${w.id}/decline`))).status).toBe(200);
  expect(await one('SELECT status, offer_expires_at <= now() AS ended FROM waitlist_entries WHERE id = $1', [w.id])).toEqual({ status: 'waiting', ended: true });
  // Already turned down: nothing left to decline.
  expect((await priya.post(P(`/waitlist/${w.id}/decline`))).json.error.code).toBe('NOT_FOUND');
  const log = await one(`SELECT actor_type, meta FROM audit_log WHERE clinic_id = $1 AND action = 'waitlist.offer_declined'`, [c.clinicId]);
  expect(log.actor_type).toBe('patient');
  expect(log.meta.service).toBe(svc.name);
});
