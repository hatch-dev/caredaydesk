// Notifications in the browser: they appear on open screens by themselves (the bell, a pop-up, a second tab), lead to
// their record, are marked read, and are set in the settings; and the patient's bell and list.
import { test, expect } from '../support/fixtures.js';
import { one, q, resetAuthState, sha256 } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { PATIENT_PASSWORD, makeBookable, patientLogin, removePatients } from '../support/portal.js';
import { E2E } from '../support/env.js';
import { fitsAt, shot } from '../support/roles.js';

const C = { name: 'QA Live Screens', slug: 'qa-ui-live', ownerEmail: 'qa-ui-live-owner@example.test' };
const MOBILE = '+91 98450 47101';
const at = (path) => `/api/clinic/${C.slug}${path}`;
const url = (path) => `/clinic/${C.slug}/${path}`;
const HEADERS = { 'X-Requested-With': 'caredaydesk' };

test.use({ actionTimeout: 15_000 });
test.beforeAll(async ({ apiServer }) => { await apiServer.restart(); await resetAuthState(); });
test.afterAll(async () => { await removeClinics([C.slug]); await removePatients([MOBILE]); });

test('a notification shows on open screens as it happens, for the clinic and for the patient', async ({ page, browser }) => {
  test.setTimeout(150_000);
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const { secret } = await enrollAdmin();
  await signInPage(page, secret);
  const c = await clinicWithOwner(page.request, C);
  const svc = await makeBookable(c);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 9 WHERE clinic_id = $1', [c.clinicId]);
  const deskId = (await one(`INSERT INTO clinic_users (clinic_id, name, email, role, status) VALUES ($1, 'QA Desk', 'qa-ui-live-desk@example.test', 'reception', 'active') RETURNING id`, [c.clinicId])).id;
  const contextFor = async (userId) => {
    const token = `qa-ui-live-${userId}`;
    await q(`INSERT INTO clinic_sessions (token_hash, clinic_id, clinic_user_id, stage, expires_at) VALUES ($1, $2, $3, 'active', now() + interval '1 hour')`, [sha256(token), c.clinicId, userId]);
    const ctx = await browser.newContext({ baseURL: E2E.webUrl });
    await ctx.addCookies([{ name: 'cdd_clinic', value: token, url: E2E.webUrl }]);
    return ctx;
  };
  const [doctor, desk] = [await contextFor(c.ownerId), await contextFor(deskId)];
  const send = async (path, data) => {
    const res = await desk.request.post(at(path), { headers: HEADERS, data });
    expect(res.status(), await res.text()).toBeLessThan(300);
    return res.json();
  };
  const { patient } = await send('/patients', { firstName: 'Meera', lastName: 'Joshi', dateOfBirth: '1985-04-04', gender: 'Female', mobile: '98450 47101', email: 'p9845047101@example.test' });

  const screen = await doctor.newPage();
  const second = await doctor.newPage();
  // One connection for both tabs.
  const streams = [];
  for (const p of [screen, second]) p.on('request', (r) => { if (r.url().endsWith('/notifications/stream')) streams.push(p); });
  await screen.goto(url('calendar'));
  await expect(screen.getByRole('button', { name: /^Alerts/ })).toBeVisible();
  await second.goto(url('notifications'));
  await expect(second.getByText('No notifications yet.')).toBeVisible();
  await screen.bringToFront();
  await expect.poll(() => streams.length).toBeGreaterThan(0);
  await screen.waitForTimeout(500);
  expect(new Set(streams).size).toBe(1);

  const visit = (await send('/appointments', { patientId: patient.id, serviceId: svc.plain.id, practitionerId: c.ownerId, mode: 'walk_in' })).appointments[0].id;
  await test.step('it pops up, counts, and the other tab lists it, without a reload', async () => {
    const popup = screen.locator('.note-popup', { hasText: 'Meera Joshi walked in' });
    await expect(popup).toBeVisible({ timeout: 5000 });
    await shot(screen, 'popup.png');
    await expect(second.getByRole('region', { name: 'Notifications' })).toContainText('Meera Joshi walked in', { timeout: 5000 });
    await popup.getByRole('link').click();
    await expect(screen).toHaveURL(new RegExp(`visits/${visit}`));
    await expect(popup).toHaveCount(0);
    // Read here: read in the other tab too.
    await expect(second.locator('.op-notes li.unread')).toHaveCount(0, { timeout: 5000 });
  });

  await test.step('priorities, the filter, reading, and phone width', async () => {
    const [{ id: lab }] = await q(`INSERT INTO lab_tests (clinic_id, name, category, sample_type, components) VALUES ($1, 'Lipid profile', 'lab', 'Blood', '[]') RETURNING id`, [c.clinicId]);
    expect(lab).toBeTruthy();
    await q(`INSERT INTO clinic_notifications (clinic_id, user_id, kind, title, body, path, priority, category) VALUES ($1, $2, 'lab', 'Critical result: Meera Joshi', 'Lipid profile', 'lab/orders', 'urgent', 'lab')`, [c.clinicId, c.ownerId]);
    const urgent = screen.locator('.note-popup.urgent');
    await expect(urgent).toContainText('Critical result');
    await urgent.getByRole('button', { name: /^Close/ }).click();
    await expect(urgent).toHaveCount(0);
    await second.bringToFront();
    const list = second.getByRole('region', { name: 'Notifications' });
    await expect(list.getByText('Urgent', { exact: true })).toBeVisible();
    await second.getByLabel('About').selectOption({ label: 'Arrivals' });
    await expect(list).not.toContainText('Critical result');
    await second.getByLabel('About').selectOption({ label: 'Everything' });
    await expect(list).toContainText('Critical result');
    await shot(second, 'list.png');
    await fitsAt(second);
    await second.getByRole('button', { name: 'Mark all read' }).click();
    await expect(second.locator('.op-notes li.unread')).toHaveCount(0);
  });

  await test.step('settings are kept, and followed', async () => {
    await second.getByRole('link', { name: 'Settings', exact: true }).click();
    await second.getByLabel('Arrivals', { exact: true }).selectOption({ label: 'Urgent only' });
    await expect.poll(async () => (await one('SELECT notify_prefs FROM clinic_users WHERE id = $1', [c.ownerId])).notify_prefs).toEqual({ categories: { arrivals: 'off' } });
    await second.reload();
    await expect(second.getByLabel('Arrivals', { exact: true })).toHaveValue('off');
    await shot(second, 'settings.png');
    await fitsAt(second);
    await send('/appointments', { patientId: patient.id, serviceId: svc.plain.id, practitionerId: c.ownerId, mode: 'walk_in' });
    expect((await one(`SELECT count(*)::int AS n FROM clinic_notifications WHERE user_id = $1 AND kind = 'arrival.checked_in'`, [c.ownerId])).n).toBe(1);
  });

  await test.step('the patient is called: it shows on their phone', async () => {
    const email = await patientLogin(MOBILE);
    await q('UPDATE patients SET account_id = (SELECT id FROM patient_accounts WHERE email = $2) WHERE id = $1', [patient.id, email]);
    const phone = await browser.newContext({ baseURL: E2E.webUrl, viewport: { width: 390, height: 800 } });
    const my = await phone.newPage();
    await my.goto('/my/sign-in');
    await my.getByLabel('Email').fill(email);
    await my.getByLabel('Password', { exact: true }).fill(PATIENT_PASSWORD);
    await my.getByLabel('Password', { exact: true }).press('Enter');
    await expect(my.getByRole('link', { name: 'Notifications' })).toBeVisible();
    await send(`/appointments/${visit}/call`, {});
    await expect(my.locator('.note-popup.urgent')).toContainText('It’s your turn', { timeout: 5000 });
    await shot(my, 'patient-popup.png');
    await my.locator('.note-popup-x').click();
    await my.getByRole('link', { name: 'Notifications, 1 unread' }).click();
    await expect(my.getByRole('region', { name: 'Notifications' })).toContainText('It’s your turn');
    await shot(my, 'patient-list.png');
    await fitsAt(my);
    await my.getByRole('button', { name: 'Mark all read' }).click();
    await expect(my.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
    await my.getByLabel('Bills and payments').uncheck();
    await expect.poll(async () => (await one('SELECT notify_off FROM patient_accounts WHERE email = $1', [email])).notify_off).toEqual(['bills']);
    await phone.close();
  });
  await doctor.close();
  await desk.close();
});
