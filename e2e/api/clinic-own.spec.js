// What a member of staff reaches from the top bar and sidebar, through the API: My profile (own mobile, password,
// devices), all notifications, search across documents, and the calendar's month. Each stays inside the person's role.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable, removePatients } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Own Clinic', slug: 'qa-e2e-own', ownerEmail: 'qa-own-owner@example.test' };
const MOBILE = '+91 98450 41201';
const PASSWORD = 'Portal-Desk-2026';
const at = (path) => `/api/clinic/${C.slug}${path}`;
const ok = (res, status = 200) => { expect(res.status, JSON.stringify(res.json)).toBe(status); return res.json; };
const who = {};
const cred = {};
let c;
let svc;

async function enter(role, password = cred[role].password) {
  const client = await AdminClient.create(E2E.apiUrl);
  ok(await client.post(at('/auth/login'), { email: cred[role].email, password }));
  ok(await client.post(at('/auth/mfa'), { code: await freshClinicCode(cred[role].secret, cred[role].id) }));
  return client;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await resetAuthState();
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const { secret } = await enrollAdmin();
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  c = await clinicWithOwner(admin.ctx, C);
  await admin.dispose();
  svc = await makeBookable(c);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 20 WHERE clinic_id = $1', [c.clinicId]);
  cred.owner = { email: C.ownerEmail, password: OWNER_PASSWORD, secret: c.secret, id: c.ownerId };
  who.owner = await enter('owner');
  for (const [i, role] of ['reception', 'lab', 'pharmacy'].entries()) {
    const email = `qa-own-${role}@example.test`;
    const { staff } = ok(await who.owner.post(at('/staff'), { name: `QA ${role}`, email, role, mobile: `+91 98450 5300${i}`, mobileCountry: 'IN' }), 201);
    const fresh = await AdminClient.create(E2E.apiUrl);
    const { secret: s } = await acceptInvite(fresh.ctx, staff.id, PASSWORD);
    await fresh.dispose();
    cred[role] = { email, password: PASSWORD, secret: s, id: staff.id };
    who[role] = await enter(role);
  }
});
test.afterAll(async () => {
  for (const x of Object.values(who)) await x.dispose();
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
});

test('My profile: own mobile and password; other devices are signed out; name and role can’t be changed here', async () => {
  test.setTimeout(120_000);
  await q('DELETE FROM clinic_sessions WHERE clinic_user_id = $1', [cred.reception.id]);
  const here = await enter('reception');
  const there = await enter('reception');
  who.reception = here;
  const me = ok(await here.get(at('/me')));
  expect(me).toMatchObject({ name: 'QA reception', email: cred.reception.email, twoStep: { on: true } });
  expect(me.devices).toHaveLength(2);
  expect(me.devices.filter((d) => d.here)).toHaveLength(1);
  expect(JSON.stringify(me)).not.toMatch(/hash|secret|token/i);

  expect(ok(await here.put(at('/me/mobile'), { mobile: '98450', mobileCountry: 'IN', name: 'Someone else', role: 'owner' }), 422).error.fields.mobile).toBeTruthy();
  const saved = ok(await here.put(at('/me/mobile'), { mobile: '+91 98450 53099', mobileCountry: 'IN', name: 'Someone else', role: 'owner' }));
  expect(saved.mobile.replace(/\D/g, '')).toBe('919845053099');
  expect(await one('SELECT name, role FROM clinic_users WHERE id = $1', [cred.reception.id])).toEqual({ name: 'QA reception', role: 'reception' });

  const next = 'Another-Pass-2026';
  expect(ok(await here.post(at('/me/password'), { current: 'wrong', password: next }), 422).error.fields.current).toBe('That isn’t your current password');
  expect(ok(await here.post(at('/me/password'), { current: PASSWORD, password: 'short' }), 422).error.fields.password).toBeTruthy();
  expect(ok(await here.post(at('/me/password'), { current: PASSWORD, password: PASSWORD }), 422).error.fields.password).toBe('Choose one you don’t use now');
  expect(ok(await here.post(at('/me/password'), { current: PASSWORD, password: next })).devices).toHaveLength(1);
  expect((await there.get(at('/me'))).status).toBe(401);
  expect((await here.get(at('/me'))).status).toBe(200);
  const old = await AdminClient.create(E2E.apiUrl);
  expect((await old.post(at('/auth/login'), { email: cred.reception.email, password: PASSWORD })).status).not.toBe(200);
  await old.dispose();
  cred.reception.password = next;
  const again = await enter('reception');
  expect(ok(await here.post(at('/me/sign-out-others'))).devices).toHaveLength(1);
  expect((await again.get(at('/me'))).status).toBe(401);
  await again.dispose();
  await there.dispose();

  // Guessing the current password is cut off.
  let last;
  for (let i = 0; i < 12; i++) last = await here.post(at('/me/password'), { current: `guess-${i}`, password: 'Yet-Another-2026' });
  expect(last.status).toBe(429);
  const actions = (await q('SELECT action FROM audit_log WHERE actor_id = $1', [cred.reception.id])).map((r) => r.action);
  expect(actions).toEqual(expect.arrayContaining(['staff.own_mobile', 'clinic_auth.password_changed', 'clinic_auth.signed_out_others']));
  who.reception = await enter('reception');
  await here.dispose();
});

test('notifications: only one’s own, page by page, unread on their own', async () => {
  for (let i = 1; i <= 35; i++) await q(`INSERT INTO clinic_notifications (clinic_id, user_id, kind, category, title, created_at) VALUES ($1, $2, 'approval', 'approvals', $3, now() - $4 * interval '2 days')`, [c.clinicId, cred.lab.id, `Note ${i}`, i]);
  // Teams, leave requests and the first version of tasks were removed from the app: what they sent before stays hidden, and their addresses are gone.
  await q(`INSERT INTO clinic_notifications (clinic_id, user_id, kind, category, title, path) VALUES ($1, $2, 'task.overdue', 'old_tasks', 'Old task', 'tasks'), ($1, $2, 'leave', 'leave', 'Old leave request', 'leave')`, [c.clinicId, cred.lab.id]);
  const unknown = (await who.owner.get(at('/no-such-address'))).status;
  expect(unknown).toBeGreaterThanOrEqual(400);
  expect((await who.owner.get(at('/leave'))).status).toBe(unknown);
  for (const gone of ['/tasks/teams', '/tasks/templates', '/tasks/calendar']) expect((await who.owner.get(at(gone))).status, gone).toBe(404);
  const first = ok(await who.lab.get(at('/notifications/all')));
  expect(first).toMatchObject({ page: 1, more: true, counts: { all: 35, unread: 35 } });
  expect(first.items[0].title).toBe('Note 1');
  expect(ok(await who.lab.get(at('/notifications/all?page=2'))).items).toHaveLength(5);
  ok(await who.lab.post(at('/notifications/read'), { ids: [first.items[0].id] }));
  expect(ok(await who.lab.get(at('/notifications/all?show=unread'))).items[0].title).toBe('Note 2');
  expect(ok(await who.lab.get(at('/notifications/all?page=abc'))).page).toBe(1);
  expect(ok(await who.pharmacy.get(at('/notifications/all'))).counts.all).toBe(0);
});

test('search and the month: what the role allows, nothing more', async () => {
  const patient = ok(await who.reception.post(at('/patients'), { firstName: 'Zoya', lastName: 'Khan', dateOfBirth: '1990-05-05', gender: 'Female', mobile: '98450 41201' }), 201).patient.id;
  const appt = ok(await who.reception.post(at('/appointments'), { patientId: patient, serviceId: svc.plain.id, mode: 'walk_in' }), 201).appointments[0].id;
  const lab = ok(await who.owner.post(at('/lab/tests'), { name: 'Glucose', category: 'lab', sampleType: 'Blood', price: '100', components: [] }), 201);
  ok(await who.owner.post(at(`/patients/${patient}/lab-orders`), { tests: [lab.test?.id ?? lab.id], priority: 'routine' }), 201);
  ok(await who.pharmacy.post(at('/stock'), { name: 'Zoyalin 10 mg', form: 'Tablet', unit: 'tablet', price: '5' }), 201);
  const keys = async (role, text) => ok(await who[role].get(at(`/search?q=${encodeURIComponent(text)}`))).groups.map((g) => g.key);

  // The desk opens patients, so a name finds no documents; the lab has only its orders, so a name finds them.
  expect(await keys('reception', 'Zoya')).toEqual([]);
  expect(await keys('owner', 'LAB-0001')).toEqual(['lab']);
  expect(await keys('lab', 'Zoya')).toEqual(['lab']);
  expect(await keys('pharmacy', 'Zoya')).toEqual(['medicines']);
  expect(await keys('pharmacy', 'LAB-0001')).toEqual([]);
  expect(await keys('lab', 'z')).toEqual([]);
  expect(await keys('lab', '%%')).toEqual([]);
  ok(await who.owner.put(at('/modules'), { lab: false, pharmacy: true, expenses: true }));
  expect(await keys('lab', 'Zoya')).toEqual([]);
  ok(await who.owner.put(at('/modules'), { lab: true, pharmacy: true, expenses: true }));

  const month = ok(await who.reception.get(at('/calendar?view=month')));
  expect(month.days.length % 7).toBe(0);
  expect(new Date(`${month.days[0].date}T00:00:00Z`).getUTCDay()).toBe(1);
  const today = month.days.find((d) => d.date === month.today);
  expect(today.appointments).toEqual([expect.objectContaining({ id: appt, patient: expect.objectContaining({ name: 'Zoya Khan' }) })]);
  const feb = ok(await who.reception.get(at('/calendar?view=month&date=2027-02-10')));
  expect([feb.start, feb.end, feb.days.filter((d) => d.inMonth).length]).toEqual(['2027-02-01', '2027-02-28', 28]);
  expect(ok(await who.owner.get(at('/calendar?view=month&who=nobody'))).who).toBe('');
  // A name that every object has isn't a view or a tab.
  expect(ok(await who.reception.get(at('/calendar?view=constructor'))).columns).toBeTruthy();
  expect(ok(await who.lab.get(at('/lab/orders?tab=constructor'))).tab).toBe('open');
  expect((await who.lab.get(at('/calendar?view=month'))).status).toBe(403);
});
