// Tasks in the browser: the owner (a practitioner) gives the nurse who assists them two doses for a patient, sees them
// under "Given by me", on My team and on the patient's record (giving one more from there); the nurse signs in, sees
// them, and marks one done with a note.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';

const C = { name: 'QA Tasks Care', slug: 'qa-ui-tasks', ownerEmail: 'qa-ui-tasks-owner@example.test' };
const NURSE = { name: 'Kavya Nair', email: 'qa-ui-tasks-kavya@example.test', password: 'Ward-Round-2026!' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
let owner;
let nurse;
let patientId;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
});
test.beforeEach(async ({ page }) => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await signInPage(page, secret);
  owner = await clinicWithOwner(page.request, C);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 4 WHERE clinic_id = $1', [owner.clinicId]);
  await page.context().clearCookies();
  await signIn(page, C.ownerEmail, OWNER_PASSWORD, owner.ownerId, owner.secret);
  const invited = await page.request.post(`/api/clinic/${C.slug}/staff`, { headers: HEADERS, data: { name: NURSE.name, email: NURSE.email, role: 'nurse', mobile: '+91 98450 12345', mobileCountry: 'IN' } });
  expect(invited.status()).toBe(201);
  const id = (await invited.json()).staff.id;
  nurse = { id, ...(await acceptInvite(page.request, id, NURSE.password)) };
  const patient = await page.request.post(`/api/clinic/${C.slug}/patients`, { headers: HEADERS, data: { firstName: 'Ravi', lastName: 'Kumar', dateOfBirth: '1978-08-03', gender: 'Male', mobile: '98450 71001' } });
  expect(patient.status()).toBe(201);
  patientId = (await patient.json()).patient.id;
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

async function signIn(page, email, password, userId, secret) {
  const login = await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email, password } });
  expect(login.ok()).toBe(true);
  const mfa = await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(secret, userId) } });
  expect(mfa.ok()).toBe(true);
}

test('the owner gives the nurse two doses; the nurse marks one done with a note', async ({ page }) => {
  const today = (await (await page.request.get(`/api/clinic/${C.slug}/tasks`, { headers: HEADERS })).json()).today;
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

  await test.step('the owner gives a task: who, what, the patient, two times', async () => {
    await page.goto(`/clinic/${C.slug}/today`);
    await page.getByRole('link', { name: 'Tasks', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tasks');
    await expect(page.locator('.page-head .sub')).toHaveText('Nothing open for you');
    await page.getByRole('button', { name: 'Give a task' }).click();
    const dialog = page.getByRole('dialog', { name: 'Give a task' });
    await dialog.getByRole('button', { name: 'Give task' }).click();
    await expect(dialog.getByText('Choose who does it')).toBeVisible();
    await expect(dialog.getByText('Say what needs doing')).toBeVisible();

    await dialog.getByLabel('Who does it').selectOption({ label: 'Kavya Nair · Nurse / assistant' });
    await dialog.getByLabel('What to do').fill('Give Paracetamol 500 mg by mouth');
    await dialog.getByLabel(/^Patient/).fill('Ravi');
    await dialog.getByRole('button', { name: /Ravi Kumar/ }).click();
    await expect(dialog.locator('.picked')).toContainText('Ravi Kumar');
    await dialog.getByLabel(/^Instructions/).fill('After food.');
    await expect(dialog.getByLabel('Time 1', { exact: true })).toBeDisabled();
    await dialog.getByLabel(/^Starts/).fill(tomorrow);
    await dialog.getByLabel('Time 1', { exact: true }).fill('08:00');
    await dialog.getByRole('button', { name: 'Add a time' }).click();
    await dialog.getByLabel('Time 2', { exact: true }).fill('20:00');
    await expect(dialog.getByText('Makes 2 tasks, one for each time; each is marked done on its own.')).toBeVisible();
    await shot(page, 'tasks-give.png');
    await dialog.getByRole('button', { name: 'Give 2 tasks' }).click();
    await expect(page.getByRole('status')).toHaveText('2 tasks given to Kavya Nair.');
  });

  await test.step('the owner tracks them under Given by me and on My team', async () => {
    await page.getByRole('button', { name: 'Given by me (2)' }).click();
    const rows = page.locator('.task-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('08:00');
    await expect(rows.first()).toContainText('Patient: Ravi Kumar');
    await expect(rows.first()).toContainText('For Kavya Nair');
    await page.getByRole('button', { name: 'My team' }).click();
    const member = page.locator('.table tbody tr');
    await expect(member).toHaveCount(1);
    await expect(member).toContainText('Kavya Nair');
    await expect(member).toContainText('assists you');
    await expect(member).toContainText('2 open');
    await shot(page, 'tasks-team.png');
  });

  await test.step('Ravi’s record lists his tasks and gives one with him already picked', async () => {
    await page.goto(`/clinic/${C.slug}/patients/${patientId}`);
    await page.getByRole('tab', { name: 'Tasks' }).click();
    const panel = page.locator('#record-panel');
    await expect(panel.getByRole('heading', { name: 'Tasks' })).toBeVisible();
    await expect(panel.getByText('2 open', { exact: true })).toBeVisible();
    await expect(panel.locator('.task-row')).toHaveCount(2);
    await expect(panel.locator('.task-row').first()).not.toContainText('Patient:');
    await panel.getByRole('button', { name: 'Give a task' }).click();
    const dialog = page.getByRole('dialog', { name: 'Give a task' });
    await expect(dialog.locator('.picked')).toContainText('Ravi Kumar');
    await dialog.getByLabel('Who does it').selectOption({ label: 'Kavya Nair · Nurse / assistant' });
    await dialog.getByLabel('What to do').fill('Check blood pressure before the dose');
    await dialog.getByRole('button', { name: 'Give task' }).click();
    await expect(panel.getByRole('status')).toHaveText('Task given to Kavya Nair.');
    await expect(panel.getByText('3 open', { exact: true })).toBeVisible();
    await expect(panel.locator('.task-row')).toHaveCount(3);
    await shot(page, 'tasks-patient.png');
  });

  await test.step('the nurse signs in, sees the three tasks and marks the first dose done with a note', async () => {
    await page.context().clearCookies();
    await signIn(page, NURSE.email, NURSE.password, nurse.id, nurse.secret);
    await page.goto(`/clinic/${C.slug}/tasks`);
    await expect(page.locator('.page-head .sub')).toHaveText('3 open tasks for you');
    const rows = page.locator('.task-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('From Dr QA Owner');
    await expect(rows.first().getByRole('button', { name: /^Change/ })).toHaveCount(0);
    await rows.first().getByRole('button', { name: 'Mark done: Give Paracetamol 500 mg by mouth' }).click();
    const dialog = page.getByRole('dialog', { name: 'Mark done' });
    await dialog.getByLabel(/^Note/).fill('Given at 08:05.');
    await dialog.getByRole('button', { name: 'Mark done' }).click();
    await expect(page.getByRole('status')).toHaveText('Marked done.');
    await expect(rows).toHaveCount(2);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('“Given at 08:05.”');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await shot(page, 'tasks-phone.png');
  });
});
