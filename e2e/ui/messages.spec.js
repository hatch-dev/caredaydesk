// Messages (A04) in the browser: turning a message on and choosing its channels, the quiet-hours check, editing the
// wording with its preview, the delivery log with a failed message sent again by SMS, and the patient's messages
// on their record.
import { test, expect } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';

const C = { name: 'QA Messages UI Dental', slug: 'qa-ui-messages', ownerEmail: 'qa-ui-messages-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let owner;
let svc;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async ({ page }) => {
  await removeClinics([C.slug]);
  await signInPage(page, adminSecret);
  owner = await clinicWithOwner(page.request, C);
  svc = await makeBookable(owner);
  await page.context().clearCookies();
  expect((await page.request.post(at('/auth/login'), { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(at('/auth/mfa'), { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

test('settings, wording, the delivery log and the patient record', async ({ page }) => {
  const post = async (path, data, status = 200) => {
    const r = await page.request.post(at(path), { headers: HEADERS, data });
    expect(r.status(), await r.text()).toBe(status);
    return r.json();
  };
  // A walk-in has no confirmation; a booking for tomorrow does (WhatsApp, her first channel).
  const patient = (await post('/patients', {
    firstName: 'Kiran', lastName: 'Patel', dateOfBirth: '1985-02-01', gender: 'Male', mobile: '98450 71009', email: 'qa-ui-kiran@example.test',
    prefs: { whatsapp: true, sms: true, email: false },
  }, 201)).patient;
  const tz = (await one('SELECT timezone FROM clinics WHERE id = $1', [owner.clinicId])).timezone || 'UTC';
  const day = new Date(Date.parse(`${new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date())}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
  const times = await (await page.request.get(at(`/desk/times?serviceId=${svc.plain.id}&practitionerId=any&date=${day}`), { headers: HEADERS })).json();
  const booked = await post('/appointments', { patientId: patient.id, serviceId: svc.plain.id, practitionerId: 'any', date: day, time: times.times.find((t) => t.free).time }, 201);
  expect(booked.sent).toEqual(['WhatsApp']);
  // WhatsApp failed for a reminder (as a provider would report it).
  await q(`INSERT INTO message_log (clinic_id, channel, recipient, template, status, error, patient_id, body, created_at)
           VALUES ($1, 'whatsapp', '+91 98450 71009', 'reminder_24h', 'failed', 'Number not on WhatsApp', $2, 'Reminder: see you tomorrow', now() + interval '1 second')`,
  [owner.clinicId, patient.id]);

  await page.goto(`/clinic/${C.slug}`);
  await page.getByRole('link', { name: 'Messages', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Messages');
  await expect(page.getByLabel('Channels', { exact: true })).toContainText('WhatsApp: Test mode');

  await test.step('turn on the intake form request by WhatsApp only; quiet hours need two times', async () => {
    const save = page.getByRole('button', { name: 'Save changes' });
    await expect(save).toBeDisabled();
    await page.getByLabel('Intake form request on').check();
    await page.getByLabel('Intake form request by Email').uncheck();
    await page.getByLabel('Quiet until').fill('21:00');
    await save.click();
    await expect(page.getByText('Use a different time from the start')).toBeVisible();
    await page.getByLabel('Quiet until').fill('07:30');
    await save.click();
    // By its text: the delivery log below may still be loading, and says so in a status of its own.
    await expect(page.getByText('Messages saved.', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Intake form request on')).toBeChecked();
    await expect(page.getByLabel('Intake form request by Email')).not.toBeChecked();
    await expect(page.getByLabel('Quiet until')).toHaveValue('07:30');
  });

  await test.step('edit the wording of the 24-hour reminder, with the preview', async () => {
    await page.getByRole('button', { name: 'Edit wording: Reminder 24 hours before' }).click();
    const box = page.getByRole('region', { name: /Wording: Reminder 24 hours before/ });
    await box.getByLabel('Message').fill('Hi {patient_first_name}, see you {date} at {time}. {notes}');
    await box.getByRole('button', { name: 'Save wording' }).click();
    await expect(box.getByText(/\{notes\} can’t be used here/)).toBeVisible();
    await box.getByLabel('Message').fill('Hi {patient_first_name}, see you {date} at {time}.');
    await expect(box.getByLabel('Preview')).toContainText('Hi Priya, see you Mon 21 Dec at 10:00.');
    await shot(page, 'a04-wording.png');
    await box.getByRole('button', { name: 'Save wording' }).click();
    await expect(page.getByRole('status')).toHaveText('Reminder 24 hours before: wording saved.');
    await expect(box).toBeHidden();
  });

  await test.step('the delivery log: the failed WhatsApp sent again by SMS', async () => {
    const log = page.getByRole('region', { name: 'Delivery log' });
    await expect(log.locator('tbody tr')).toHaveCount(2);
    await log.getByLabel('Failed only').check();
    await expect(log.locator('tbody tr')).toHaveCount(1);
    await expect(log.locator('tbody tr')).toContainText('Kiran Patel');
    await expect(log.locator('tbody tr')).toContainText('Number not on WhatsApp');
    await shot(page, 'a04-messages.png');
    await log.getByRole('button', { name: 'Send by SMS' }).click();
    await expect(log.getByRole('status')).toHaveText('Reminder (24 hours before) sent to Kiran Patel by SMS.');
    await expect(log.getByRole('button', { name: 'Send by SMS' })).toHaveCount(0);
    await log.getByLabel('Failed only').uncheck();
    await expect(log.locator('tbody tr')).toHaveCount(3);
    await expect(log.locator('tbody tr').first()).toContainText(/sent again by/i);
  });

  await test.step('the patient record lists what was sent', async () => {
    await page.getByRole('region', { name: 'Delivery log' }).getByRole('link', { name: 'Kiran Patel' }).first().click();
    await page.getByRole('tab', { name: 'Messages' }).click();
    const msgs = page.getByRole('region', { name: 'Messages', exact: true });
    await expect(msgs.locator('tbody tr')).toHaveCount(3);
    await expect(msgs).toContainText('Booking confirmation');
    await expect(msgs).toContainText('Failed');
  });
});
