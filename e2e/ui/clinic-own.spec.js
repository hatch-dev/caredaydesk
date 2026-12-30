// The top bar and sidebar in the browser: search across patients and documents, all notifications, My profile, and the
// calendar's Month and Agenda views.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, removeClinics } from '../support/clinic.js';
import { makeBookable, removePatients } from '../support/portal.js';
import { HEADERS, fitsAt, shot, signInAs } from '../support/roles.js';

const C = { name: 'QA Own Pages', slug: 'qa-ui-own', ownerEmail: 'qa-ui-own-owner@example.test' };
const MOBILE = '+91 98450 41202';
const at = (path) => `/api/clinic/${C.slug}${path}`;
const url = (path) => `/clinic/${C.slug}/${path}`;

test.use({ actionTimeout: 15_000 });
test.beforeAll(async ({ apiServer }) => { await apiServer.restart(); await resetAuthState(); });
test.afterAll(async () => { await removeClinics([C.slug]); await removePatients([MOBILE]); });

test('search, notifications, my profile, and the calendar by month and as a list', async ({ page }) => {
  test.setTimeout(150_000);
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const { secret } = await enrollAdmin();
  await signInPage(page, secret);
  const c = await clinicWithOwner(page.request, C);
  const svc = await makeBookable(c);
  await page.context().clearCookies();
  await signInAs(page, C.slug, { email: C.ownerEmail, password: OWNER_PASSWORD, secret: c.secret, id: c.ownerId });
  const send = async (path, data) => (await page.request.post(at(path), { headers: HEADERS, data })).json();
  const { patient } = await send('/patients', { firstName: 'Meera', lastName: 'Joshi', dateOfBirth: '1985-04-04', gender: 'Female', mobile: '98450 41202', email: 'p9845041202@example.test' });
  await send('/appointments', { patientId: patient.id, serviceId: svc.plain.id, mode: 'walk_in' });
  const lab = await send('/lab/tests', { name: 'Lipid profile', category: 'lab', sampleType: 'Blood', price: '400', components: [] });
  await send(`/patients/${patient.id}/lab-orders`, { tests: [lab.test?.id ?? lab.id], priority: 'routine' });

  await test.step('search', async () => {
    await page.goto(url('today'));
    const box = page.getByRole('searchbox', { name: 'Search patients' });
    await box.fill('Meera');
    await expect(page.getByRole('list', { name: 'Matching patients' })).toContainText('Meera Joshi');
    await box.fill('LAB-0001');
    await expect(page.getByRole('list', { name: 'Lab orders' })).toContainText('Meera Joshi');
    await shot(page, 'search.png');
    await box.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'LAB-0001' })).toBeVisible();
    await box.fill('zzzz');
    await expect(page.getByText('No patients match.')).toBeVisible();
  });

  await test.step('the calendar as a list and by month', async () => {
    await page.goto(url('calendar'));
    await page.getByRole('button', { name: 'Agenda' }).click();
    await page.getByRole('button', { name: /Meera Joshi/ }).click();
    await expect(page.getByRole('complementary', { name: 'Appointment' })).toContainText('Meera Joshi');
    await shot(page, 'agenda.png');
    await fitsAt(page);
    await page.getByRole('button', { name: 'Month', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Meera Joshi, / })).toBeVisible();
    await shot(page, 'month.png');
    await fitsAt(page);
    const now = await page.locator('.cal-date').innerText();
    await page.getByRole('button', { name: 'Next month' }).click();
    await expect(page.locator('.cal-date')).not.toHaveText(now);
    await page.getByRole('button', { name: 'Previous month' }).click();
    await expect(page.locator('.cal-date')).toHaveText(now);
    await page.locator('.cal-month-day.today .cal-month-no').click();
    await expect(page.locator('.cal-appt')).toContainText('Meera Joshi');
  });

  await test.step('all notifications', async () => {
    for (let i = 1; i <= 32; i++) await q(`INSERT INTO clinic_notifications (clinic_id, user_id, kind, category, title, body, path, created_at) VALUES ($1, $2, 'approval', 'approvals', $3, 'Room 2', 'approvals', now() - $4 * interval '1 day')`, [c.clinicId, c.ownerId, `Check the steriliser ${i}`, i]);
    await page.goto(url('today'));
    await page.getByRole('button', { name: /^Alerts/ }).click();
    await page.getByRole('link', { name: 'All notifications' }).click();
    await page.getByRole('button', { name: 'Older' }).click();
    await expect(page.getByText('Check the steriliser 32', { exact: true })).toBeVisible();
    await shot(page, 'notifications.png');
    await page.getByRole('button', { name: 'Mark all read' }).click();
    await page.getByRole('button', { name: /^Unread/ }).click();
    await expect(page.getByText('Nothing unread.')).toBeVisible();
    await fitsAt(page);
  });

  await test.step('my profile', async () => {
    await page.getByRole('link', { name: 'Dr QA Owner' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'My profile' })).toBeVisible();
    await page.getByLabel('Mobile', { exact: true }).fill('98450 41299');
    await page.getByRole('button', { name: 'Save mobile' }).click();
    await expect(page.getByRole('status')).toContainText('Mobile number saved.');
    await expect(page.getByRole('button', { name: 'Change password' })).toBeDisabled();
    await page.getByLabel('Current password').fill('not this one');
    await page.getByLabel('New password', { exact: true }).fill('Fresh-Smile-2027');
    await page.getByLabel('New password again').fill('Fresh-Smile-2027');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByText('That isn’t your current password')).toBeVisible();
    await page.getByLabel('Current password').fill(OWNER_PASSWORD);
    await shot(page, 'profile.png');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByRole('status')).toContainText('Password changed.');
    await fitsAt(page);
  });
});
