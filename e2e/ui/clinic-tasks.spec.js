// Tasks in the browser: the owner (a practitioner) assigns the nurse who assists them two medication doses for a
// patient, tracks them on Team tasks, By patient and the Overview workload, and assigns one more from the patient's
// record (confirming a clash with the first dose). The nurse signs in, sees the new-task update under Alerts, starts and
// completes one dose with a note, records the other as missed with a reason, and finds both under Completed. The owner
// sees the doses on the task calendar.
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

/** Picks the nurse in the form's "Assign to" list. */
async function pickNurse(dialog) {
  const select = dialog.getByLabel(/^Assign to/);
  const value = await select.locator('option', { hasText: NURSE.name }).getAttribute('value');
  await select.selectOption(value);
}

/** Submits the form; any "Check before you assign" warnings (hours, days off, clashes) are confirmed. */
async function assign(page, dialog, button) {
  await dialog.getByRole('button', { name: button, exact: true }).click();
  const anyway = dialog.getByRole('button', { name: 'Assign anyway' });
  await expect(page.locator('.alert.success[role="status"]').or(anyway)).toBeVisible();
  const warned = await anyway.isVisible();
  if (warned) await anyway.click();
  return warned;
}

test('the owner assigns two doses; the nurse completes one and records the other as missed', async ({ page }) => {
  const today = (await (await page.request.get(`/api/clinic/${C.slug}/tasks`, { headers: HEADERS })).json()).today;
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const title = 'Give Paracetamol after food';

  await test.step('the owner opens Tasks and assigns two medication doses for Ravi', async () => {
    await page.goto(`/clinic/${C.slug}/today`);
    await page.getByRole('link', { name: 'Tasks', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tasks');
    await expect(page.getByRole('tab', { name: 'Team tasks' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('No open tasks match.')).toBeVisible();

    await page.getByRole('button', { name: 'Assign task' }).click();
    const dialog = page.getByRole('dialog', { name: 'Assign task' });
    await dialog.getByRole('button', { name: 'Assign task', exact: true }).click();
    await expect(dialog.getByText('Choose who does it')).toBeVisible();
    await expect(dialog.getByText('Enter the task')).toBeVisible();

    await pickNurse(dialog);
    await dialog.getByLabel('Category').selectOption({ label: 'Medication' });
    await expect(dialog.getByRole('group', { name: 'Medication' })).toBeVisible();
    await dialog.getByLabel('Task title').fill(title);
    await dialog.getByRole('button', { name: 'Assign task', exact: true }).click();
    await expect(dialog.locator('.error').first()).toBeVisible();

    await dialog.getByLabel(/^Patient/).fill('Ravi');
    await dialog.getByRole('button', { name: /Ravi Kumar/ }).click();
    await expect(dialog.locator('.picked')).toContainText('Ravi Kumar');
    await dialog.getByLabel(/^Medicine/).fill('Paracetamol');
    await dialog.getByLabel(/^Dose/).fill('500 mg');
    await dialog.getByLabel(/^Route/).selectOption('By mouth');
    await dialog.getByLabel('Priority').selectOption('high');
    await dialog.getByLabel('Instructions').fill('After breakfast and after dinner.');
    await dialog.getByLabel('Custom').check();
    await dialog.getByLabel('Date 1', { exact: true }).fill(tomorrow);
    await dialog.getByLabel('Time 1', { exact: true }).fill('08:00');
    await dialog.getByRole('button', { name: 'Add a date and time' }).click();
    await dialog.getByLabel('Date 2', { exact: true }).fill(tomorrow);
    await dialog.getByLabel('Time 2', { exact: true }).fill('20:00');
    await shot(page, 'tasks-assign.png');
    await assign(page, dialog, 'Assign task');
    await expect(page.getByRole('status')).toHaveText('2 tasks assigned to Kavya Nair.');
    await expect(dialog).toHaveCount(0);
  });

  await test.step('the owner tracks them on Team tasks, By patient and the Overview', async () => {
    const rows = page.locator('.task-table tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(title);
    await expect(rows.first()).toContainText('Paracetamol 500 mg · By mouth');
    await expect(rows.first()).toContainText('Ravi Kumar');
    await expect(rows.first()).toContainText('Kavya Nair');
    await expect(rows.first()).toContainText('08:00');
    await expect(rows.first()).toContainText('Pending');
    await expect(page.locator('.task-tile', { hasText: 'Pending' })).toContainText('2');

    await page.getByRole('tab', { name: 'By patient' }).click();
    await expect(page.locator('.task-group')).toHaveCount(1);
    await expect(page.locator('.task-group')).toContainText('Ravi Kumar');

    await page.getByRole('tab', { name: 'Overview' }).click();
    const kavya = page.locator('section[aria-labelledby="workload-title"] tbody tr', { hasText: 'Kavya Nair' });
    await expect(kavya).toBeVisible();
    await expect(kavya.locator('td').nth(1)).toHaveText('2');
    await shot(page, 'tasks-overview.png');
  });

  await test.step('Ravi’s record lists his tasks and assigns one more with him already picked', async () => {
    await page.goto(`/clinic/${C.slug}/patients/${patientId}`);
    await page.getByRole('tab', { name: 'Tasks' }).click();
    const panel = page.locator('#record-panel');
    await expect(panel.getByText('2 open', { exact: true })).toBeVisible();
    await expect(panel.locator('.task-table tbody tr')).toHaveCount(2);
    await panel.getByRole('button', { name: 'Assign task' }).click();
    const dialog = page.getByRole('dialog', { name: 'Assign task' });
    await expect(dialog.locator('.picked')).toContainText('Ravi Kumar');
    await pickNurse(dialog);
    await dialog.getByLabel('Task title').fill('Check blood pressure before the dose');
    await dialog.getByLabel('Date', { exact: true }).fill(tomorrow);
    await dialog.getByLabel('Time', { exact: true }).fill('08:00');
    await dialog.getByRole('button', { name: 'Assign task', exact: true }).click();
    await expect(dialog.getByText(/already has “Give Paracetamol after food” at 08:00/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Assign anyway' }).click();
    await expect(panel.getByRole('status')).toHaveText('Task assigned to Kavya Nair.');
    await expect(panel.getByText('3 open', { exact: true })).toBeVisible();
    await expect(panel.locator('.task-table tbody tr')).toHaveCount(3);
    await shot(page, 'tasks-patient.png');
  });

  await test.step('the owner sees the doses on the task calendar', async () => {
    await page.getByRole('link', { name: 'Task calendar' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Task calendar');
    await page.getByRole('button', { name: 'Week', exact: true }).click();
    if (!(await page.locator('.cal-task').first().isVisible())) await page.getByRole('button', { name: 'Later' }).click();
    await expect(page.locator('.cal-task', { hasText: title })).toHaveCount(2);
    await shot(page, 'tasks-calendar.png');
  });

  await test.step('the nurse sees the update, completes one dose and records the other as missed', async () => {
    await page.context().clearCookies();
    await signIn(page, NURSE.email, NURSE.password, nurse.id, nurse.secret);
    await page.goto(`/clinic/${C.slug}/tasks`);
    await expect(page.getByRole('tab', { name: 'My tasks' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: 'Team tasks' })).toHaveCount(0);
    await page.getByRole('button', { name: /^Alerts/ }).click();
    await expect(page.locator('.notes-list li.unread', { hasText: `2 new tasks: ${title}` })).toBeVisible();
    await page.getByRole('button', { name: /^Alerts/ }).click();

    const rows = page.locator('.task-table tbody tr');
    await expect(rows).toHaveCount(3);
    await rows.filter({ hasText: title }).first().getByRole('button', { name: title, exact: true }).click();
    let drawer = page.getByRole('dialog', { name: 'Task' });
    await expect(drawer.getByText('Paracetamol', { exact: true })).toBeVisible();
    await expect(drawer.locator('.task-patient')).toContainText('Ravi Kumar');
    await expect(drawer.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await drawer.getByRole('button', { name: 'Start' }).click();
    await expect(drawer.getByRole('status')).toHaveText('Started.');
    await expect(drawer.locator('.task-panel-tags')).toContainText('In progress');
    await drawer.getByRole('button', { name: 'Mark completed' }).click();
    await drawer.getByLabel(/^Completion note/).fill('Given at 08:05 after breakfast.');
    await drawer.getByRole('button', { name: 'Mark completed' }).click();
    await expect(drawer.getByRole('status')).toHaveText('Marked completed.');
    await expect(drawer.locator('.task-history')).toContainText('Completed');
    await drawer.getByRole('button', { name: 'Close' }).click();
    await expect(rows).toHaveCount(2);

    await rows.filter({ hasText: title }).getByRole('button', { name: `Actions: ${title}` }).click();
    await page.getByRole('menuitem', { name: 'Couldn’t do' }).click();
    drawer = page.getByRole('dialog', { name: 'Task' });
    await drawer.getByRole('button', { name: 'Record it' }).click();
    await expect(drawer.locator('.error')).toBeVisible();
    await drawer.getByLabel(/^Why couldn’t it be done/).fill('Patient refused the evening dose.');
    await drawer.getByRole('button', { name: 'Record it' }).click();
    await expect(drawer.getByRole('status')).toHaveText('Recorded as couldn’t do.');
    await drawer.getByRole('button', { name: 'Close' }).click();
    await expect(rows).toHaveCount(1);

    await page.getByRole('tab', { name: 'Completed' }).click();
    await expect(rows).toHaveCount(2);
    await expect(page.locator('.task-table')).toContainText('“Given at 08:05 after breakfast.”');
    await expect(page.locator('.task-table')).toContainText('Couldn’t do');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('tab', { name: 'My tasks' }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Check blood pressure before the dose');
    await shot(page, 'tasks-phone.png');
  });
});
