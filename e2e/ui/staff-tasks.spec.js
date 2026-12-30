// Staff tasks in the browser: the owner gives a nurse a task to be checked, it arrives by itself, is done, sent back,
// done again and accepted; the Dashboard box; a warning for a day off; handing over tasks before someone is deactivated;
// phone, tablet and computer sizes.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, removeClinics } from '../support/clinic.js';
import { makeBookable, removePatients } from '../support/portal.js';
import { HEADERS, fitsAt, shot, signInAs, staffPages } from '../support/roles.js';

const C = { name: 'QA Tasks Portal', slug: 'qa-ui-tasks', ownerEmail: 'qa-ui-tasks-owner@example.test' };
const MOBILE = '+91 98450 41107';
const at = (path) => `/api/clinic/${C.slug}${path}`;
const url = (path) => `/clinic/${C.slug}/${path}`;

test.use({ actionTimeout: 15_000 });
test.beforeAll(async ({ apiServer }) => { await apiServer.restart(); await resetAuthState(); });
test.afterAll(async () => { await removeClinics([C.slug]); await removePatients([MOBILE]); });

test('a task from the owner to a nurse and back', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const { secret } = await enrollAdmin();
  await signInPage(page, secret);
  const c = await clinicWithOwner(page.request, C);
  await makeBookable(c);
  await page.context().clearCookies();
  await signInAs(page, C.slug, { email: C.ownerEmail, password: OWNER_PASSWORD, secret: c.secret, id: c.ownerId });
  const { nurse, reception } = await staffPages(browser, page, { slug: C.slug, clinicId: c.clinicId }, ['nurse', 'reception']);
  expect((await page.request.post(at('/patients'), { headers: HEADERS, data: { firstName: 'Ravi', lastName: 'Menon', dateOfBirth: '1979-06-01', gender: 'Male', mobile: '98450 41107', email: 'p9845041107@example.test' } })).ok()).toBe(true);

  await test.step('a nurse has only their own tasks, and can’t give any', async () => {
    await nurse.goto(url('tasks'));
    await expect(nurse.getByText('You have no open tasks.')).toBeVisible({ timeout: 30_000 });
    await expect(nurse.getByRole('button', { name: '+ Give a task' })).toHaveCount(0);
    await expect(nurse.getByRole('group', { name: 'Whose tasks' })).toHaveCount(0);
  });

  await test.step('the owner gives it; the nurse’s open page shows it by itself', async () => {
    await page.goto(url('tasks'));
    await page.getByRole('button', { name: '+ Give a task' }).click();
    const form = page.getByRole('dialog', { name: 'Give a task' });
    await form.getByRole('button', { name: 'Give task' }).click();
    await expect(form.getByText('Write what needs doing')).toBeVisible();
    await expect(form.getByText('Choose who does it')).toBeVisible();
    await form.getByLabel('What needs doing').fill('Prepare room 2 for the afternoon');
    await form.getByLabel('Who does it').selectOption({ label: 'QA nurse · Nurse / assistant' });
    await form.getByLabel(/^Details/).fill('Clean instruments first.\nThen the tray.');
    await form.getByLabel('High priority').check();
    await form.getByLabel('I want to check it when it’s done').check();
    await shot(page, 'task-form.png');
    await form.getByRole('button', { name: 'Give task' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Given to QA nurse.' })).toBeVisible();
    await expect(nurse.getByRole('button', { name: 'Prepare room 2 for the afternoon', exact: true })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /^Given by me/ }).click();
    await expect(page.locator('.tk-rows li')).toContainText('Not seen yet');
  });

  await test.step('the nurse’s Dashboard, then start and done', async () => {
    await nurse.goto(url('dashboard'));
    await nurse.getByRole('region', { name: 'Tasks' }).getByRole('link', { name: '1 due today' }).click();
    await nurse.getByRole('button', { name: 'Prepare room 2 for the afternoon', exact: true }).click();
    const task = nurse.getByRole('dialog', { name: 'Prepare room 2 for the afternoon' });
    await expect(task).toContainText('Clean instruments first.');
    await task.getByRole('button', { name: 'Start' }).click();
    await expect(task.getByRole('list', { name: 'History' })).toContainText('Started');
    await expect(task.getByRole('button', { name: 'Start' })).toHaveCount(0);
    await shot(nurse, 'task-nurse.png');
    await nurse.setViewportSize({ width: 390, height: 844 });
    await nurse.screenshot({ path: test.info().outputPath('task-phone.png'), animations: 'disabled' });
    // On a phone the dialog sits at the bottom and nothing runs off the side.
    const box = await nurse.locator('.modal').boundingBox();
    expect(Math.round(box.y + box.height)).toBe(844);
    expect(box.width).toBeLessThanOrEqual(390);
    await nurse.setViewportSize({ width: 1280, height: 860 });
    await task.getByRole('button', { name: 'Done' }).click();
    await nurse.getByRole('dialog', { name: 'Mark as done?' }).getByLabel(/^Note/).fill('All ready');
    await nurse.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
    await expect(nurse.getByRole('status').filter({ hasText: 'Dr. QA Owner will check it.' })).toBeVisible();
  });

  await test.step('the owner sends it back, then accepts', async () => {
    await page.goto(url('dashboard'));
    await expect(page.getByRole('region', { name: 'Tasks' })).toContainText('1 waiting for you to decide');
    await shot(page, 'dashboard-owner.png');
    await page.getByRole('link', { name: '1 waiting for you to decide' }).click();
    await page.getByRole('button', { name: 'Prepare room 2 for the afternoon', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Send back' }).click();
    const ask = page.getByRole('dialog', { name: 'Send the task back?' });
    await ask.getByRole('button', { name: 'Send back' }).click();
    await expect(ask.getByText('Say what still needs doing')).toBeVisible();
    await ask.getByLabel('What still needs doing').fill('The tray is missing');
    await ask.getByRole('button', { name: 'Send back' }).click();
    await expect(nurse.locator('.tk-rows li')).toContainText('The tray is missing', { timeout: 10_000 });
    await nurse.getByRole('button', { name: 'Prepare room 2 for the afternoon', exact: true }).click();
    await nurse.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
    await nurse.getByRole('dialog', { name: 'Mark as done?' }).getByRole('button', { name: 'Done' }).click();
    // The alert's own address opens the task.
    const id = (await q('SELECT id FROM clinic_tasks WHERE clinic_id = $1', [c.clinicId]))[0].id;
    await page.goto(url(`tasks?tab=given&task=${id}`));
    await expect(page.getByRole('list', { name: 'History' })).toContainText('Sent back: The tray is missing');
    await shot(page, 'task-check.png');
    await page.getByRole('dialog').getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Accepted.' })).toBeVisible();
    await page.getByRole('button', { name: 'Closed' }).click();
    await expect(page.locator('.tk-rows li')).toContainText('Done');
  });

  await test.step('with a patient, to reception, who can’t do it; given again', async () => {
    await page.goto(url('tasks?tab=all'));
    await page.getByRole('button', { name: '+ Give a task' }).click();
    const form = page.getByRole('dialog', { name: 'Give a task' });
    await form.getByLabel('What needs doing').fill('Call about the bill');
    await form.getByLabel('Who does it').selectOption({ label: 'QA reception · Reception' });
    await form.getByLabel(/^Patient/).fill('Ravi');
    await form.getByRole('button', { name: /Ravi Menon/ }).click();
    await form.getByRole('button', { name: 'Give task' }).click();
    await expect(page.locator('.tk-rows li')).toContainText('Ravi Menon');
    await reception.goto(url('tasks'));
    await reception.getByRole('button', { name: 'Call about the bill', exact: true }).click();
    await reception.getByRole('dialog').getByRole('button', { name: 'Can’t do it' }).click();
    await reception.getByRole('button', { name: 'Not enough time' }).click();
    await reception.getByRole('button', { name: 'Tell them' }).click();
    await expect(reception.getByText('You have no open tasks.')).toBeVisible();
    await expect(page.locator('.tk-rows li')).toContainText('Not enough time', { timeout: 10_000 });
    await shot(page, 'tasks-all.png');
    await fitsAt(page);
    await page.getByRole('button', { name: 'Call about the bill', exact: true }).click();
    await page.getByRole('button', { name: 'Give it again' }).click();
    const again = page.getByRole('dialog', { name: 'Give it again' });
    await again.getByLabel('Who does it').selectOption({ label: 'QA reception · Reception' });
    await again.getByRole('button', { name: 'Give task' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Given to QA reception.' })).toBeVisible();
    await expect(page.locator('.tk-rows li')).toContainText('Not started');
  });

  await test.step('a practitioner on leave that day: a warning, and the task can still be given', async () => {
    const { id } = (await q(`INSERT INTO clinic_users (clinic_id, name, email, role, status, is_practitioner, practitioner_type) VALUES ($1, 'QA Dentist', 'qa-ui-tasks-dentist@example.test', 'practitioner', 'active', true, 'dental') RETURNING id`, [c.clinicId]))[0];
    await q(`INSERT INTO clinic_staff_leave (clinic_id, clinic_user_id, start_date, end_date, kind, status) VALUES ($1, $2, current_date - 1, current_date + 2, 'leave', 'approved')`, [c.clinicId, id]);
    await page.getByRole('button', { name: '+ Give a task' }).click();
    const form = page.getByRole('dialog', { name: 'Give a task' });
    await form.getByLabel('What needs doing').fill('Sign the letters');
    await form.getByLabel('Who does it').selectOption({ label: 'QA Dentist · Practitioner' });
    await expect(form.getByRole('status')).toHaveText('QA Dentist is on leave that day. You can still give the task.');
    await shot(page, 'task-day-off.png');
    await form.getByLabel('Who does it').selectOption({ label: 'QA nurse · Nurse / assistant' });
    await expect(form.getByRole('status')).toHaveCount(0);
    await form.getByLabel('Who does it').selectOption({ label: 'QA reception · Reception' });
    await form.getByRole('button', { name: 'Give task' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Given to QA reception.' })).toBeVisible();
  });

  await test.step('reception leaves: both tasks are handed over first', async () => {
    const { id } = (await q(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'reception'`, [c.clinicId]))[0];
    await page.goto(url(`staff/${id}/deactivate`));
    const card = page.getByRole('region', { name: 'Open tasks' });
    await expect(card).toContainText('2 to give to someone else or cancel first.');
    await page.getByRole('combobox', { name: /^Reason/ }).selectOption({ label: 'Left the clinic' });
    const leave = page.getByRole('button', { name: 'Deactivate' });
    await expect(leave).toBeDisabled();
    await shot(page, 'deactivate-tasks.png');
    await fitsAt(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await card.screenshot({ path: test.info().outputPath('deactivate-tasks-phone.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 860 });
    const row = (title) => card.getByRole('listitem').filter({ hasText: title });
    await expect(row('Sign the letters').getByRole('button', { name: 'Give' })).toBeDisabled();
    await card.getByLabel('Give Sign the letters to').selectOption({ label: 'QA nurse · Nurse / assistant' });
    await row('Sign the letters').getByRole('button', { name: 'Give' }).click();
    await expect(card).toContainText('Gave “Sign the letters” to QA nurse. 1 to give');
    // A nurse can't open this patient: said so, and it stays.
    await card.getByLabel('Give Call about the bill to').selectOption({ label: 'QA nurse · Nurse / assistant' });
    await row('Call about the bill').getByRole('button', { name: 'Give' }).click();
    await expect(card.getByRole('alert')).toContainText('can’t open the record');
    await row('Call about the bill').getByRole('button', { name: 'Cancel it' }).click();
    await expect(card).toContainText('None left.');
    await leave.click();
    await expect(page.getByRole('status')).toContainText('was deactivated and signed out.');
    await nurse.goto(url('tasks'));
    await expect(nurse.locator('.tk-rows')).toContainText('Sign the letters');
  });
});
