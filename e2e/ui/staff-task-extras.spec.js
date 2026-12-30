// Staff tasks, the extras in the browser: a repeating task with proof from the form, the list of repeating tasks (change,
// stop), adding a photo before Done, giving a task from a patient's record, handing a repeating task over.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, removeClinics } from '../support/clinic.js';
import { makeBookable, removePatients } from '../support/portal.js';
import { HEADERS, fitsAt, shot, signInAs, staffPages } from '../support/roles.js';
import { startScanner, stopScanner } from '../support/scanner.js';

const C = { name: 'QA Task Extras Portal', slug: 'qa-ui-task-extras', ownerEmail: 'qa-ui-task-extras-owner@example.test' };
const MOBILE = '+91 98450 41108';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const at = (path) => `/api/clinic/${C.slug}${path}`;
const url = (path) => `/clinic/${C.slug}/${path}`;

test.use({ actionTimeout: 15_000 });
test.beforeAll(async ({ apiServer }) => { await startScanner(); await apiServer.restart(); await resetAuthState(); });
test.afterAll(async () => { await stopScanner(); await removeClinics([C.slug]); await removePatients([MOBILE]); });

test('repeating tasks, proof, and a task from a patient’s record', async ({ page, browser }) => {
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
  const added = await page.request.post(at('/patients'), { headers: HEADERS, data: { firstName: 'Ravi', lastName: 'Menon', dateOfBirth: '1979-06-01', gender: 'Male', mobile: '98450 41108', email: 'p9845041108@example.test' } });
  expect(added.ok(), await added.text()).toBe(true);
  const patientId = (await q(`SELECT id FROM patients WHERE clinic_id = $1`, [c.clinicId]))[0].id;
  const form = page.getByRole('dialog', { name: 'Give a task' });

  await test.step('the form: the choices for repeating, and a daily one with proof', async () => {
    await page.goto(url('tasks'));
    await expect(page.getByText('You have no open tasks.'), 'the first page of the run takes longest').toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: '+ Give a task' }).click();
    await form.getByLabel('What needs doing').fill('Opening checklist');
    await form.getByLabel('Who does it').selectOption({ label: 'QA nurse · Nurse / assistant' });
    await expect(form.getByLabel(/^Until/)).toHaveCount(0);
    await form.getByLabel('Repeat').selectOption('week');
    const days = form.getByRole('group', { name: 'Days' });
    await expect(days.getByRole('checkbox', { checked: true }), 'the day it starts').toHaveCount(1);
    await expect(form.getByText('Days the clinic is closed are skipped.')).toBeVisible();
    await shot(page, 'repeat-week.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: test.info().outputPath('repeat-week-phone.png'), animations: 'disabled' });
    const box = await page.locator('.modal').boundingBox();
    expect(Math.round(box.y + box.height)).toBe(844);
    expect(box.width).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1280, height: 860 });
    await form.getByLabel('Repeat').selectOption('month');
    await expect(form.getByLabel('Day of the month')).toBeVisible();
    await form.getByLabel('Repeat').selectOption('day');
    await expect(form.getByLabel('Day of the month')).toHaveCount(0);
    await form.getByLabel('Ask for a photo or file as proof').check();
    await form.getByRole('button', { name: 'Give task' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Given to QA nurse. Every day.' })).toBeVisible();
  });

  await test.step('the nurse adds a photo before Done', async () => {
    await nurse.goto(url('tasks'));
    await expect(nurse.getByRole('button', { name: 'Repeating' })).toHaveCount(0);
    await nurse.getByRole('button', { name: 'Opening checklist', exact: true }).click();
    const task = nurse.getByRole('dialog', { name: 'Opening checklist' });
    await expect(task).toContainText('Every day');
    await expect(task.getByText('Add a photo or file before you mark it as done.')).toBeVisible();
    await expect(task.getByRole('button', { name: 'Done' })).toBeDisabled();
    await task.getByLabel('Add a photo or file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a picture') });
    await expect(task.getByText('Upload a PDF, JPG, PNG or WebP file')).toBeVisible();
    await task.getByLabel('Add a photo or file').setInputFiles({ name: 'tray.png', mimeType: 'image/png', buffer: PNG });
    await expect(task.getByRole('link', { name: 'tray.png' })).toBeVisible();
    await expect(task.getByText('Upload a PDF, JPG, PNG or WebP file')).toHaveCount(0);
    await shot(nurse, 'proof.png');
    await nurse.setViewportSize({ width: 390, height: 844 });
    // Four buttons: on a narrow phone they wrap, inside the card's edge.
    for (const width of [390, 340]) {
      await nurse.setViewportSize({ width, height: 844 });
      const edges = await task.locator('.actions .btn').evaluateAll((all) => all.map((b) => b.getBoundingClientRect()).map((b) => [b.left, b.right]));
      expect(edges).toHaveLength(4);
      for (const [left, right] of edges) { expect(left, `${width}px`).toBeGreaterThanOrEqual(16); expect(right).toBeLessThanOrEqual(width - 16); }
    }
    await nurse.setViewportSize({ width: 390, height: 844 });
    await nurse.screenshot({ path: test.info().outputPath('proof-phone.png'), animations: 'disabled' });
    await nurse.setViewportSize({ width: 1280, height: 860 });
    const file = await nurse.request.get(await task.getByRole('link', { name: 'tray.png' }).getAttribute('href'));
    expect(file.headers()['content-type']).toBe('image/png');
    await task.getByRole('button', { name: 'Done' }).click();
    await nurse.getByRole('dialog', { name: 'Mark as done?' }).getByRole('button', { name: 'Done' }).click();
    await expect(nurse.getByText('You have no open tasks.')).toBeVisible();
  });

  await test.step('from the patient’s record: only those who may open it are listed', async () => {
    await page.goto(url(`patients/${patientId}`));
    await page.getByRole('button', { name: 'Give a task' }).click();
    await expect(form.locator('.tk-picked')).toContainText('Ravi Menon');
    await expect(form.getByLabel('Who does it')).toContainText('QA reception');
    await expect(form.getByLabel('Who does it')).not.toContainText('QA nurse');
    await form.getByLabel('What needs doing').fill('Call about the bill');
    await form.getByLabel('Who does it').selectOption({ label: 'QA reception · Reception' });
    await form.getByLabel('Repeat').selectOption('month');
    await shot(page, 'record-give.png');
    await form.getByRole('button', { name: 'Give task' }).click();
    await expect(page.getByText(/Given to QA reception\./)).toBeVisible();
    await shot(page, 'record.png');
    await fitsAt(page);
    await nurse.goto(url('tasks'));
    await reception.goto(url(`patients/${patientId}`));
    await expect(reception.getByRole('heading', { name: /Ravi Menon/ }).first()).toBeVisible();
    await expect(reception.getByRole('button', { name: 'Give a task' }), 'reception gives no tasks').toHaveCount(0);
  });

  await test.step('the repeating list: change one, stop one', async () => {
    await page.goto(url('tasks?tab=given&show=repeats'));
    const list = page.getByRole('region', { name: 'Repeating tasks' });
    const row = (title) => list.getByRole('listitem').filter({ hasText: title });
    await expect(row('Opening checklist')).toContainText('Every day · for QA nurse');
    await expect(row('Call about the bill')).toContainText('Ravi Menon');
    await shot(page, 'repeats.png');
    await fitsAt(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: test.info().outputPath('repeats-phone.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 860 });
    await row('Opening checklist').getByRole('button', { name: 'Change' }).click();
    const change = page.getByRole('dialog', { name: 'Change the repeating task' });
    await expect(change.getByLabel('Repeat')).toHaveValue('day');
    await change.getByLabel('Repeat').selectOption('week');
    await change.getByRole('button', { name: 'Save' }).click();
    await expect(change.getByText('Choose at least one day')).toBeVisible();
    await change.getByText('Mon', { exact: true }).click();
    await change.getByText('Thu', { exact: true }).click();
    await shot(page, 'repeat-change.png');
    await change.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'It applies from the next one.' })).toBeVisible();
    await expect(row('Opening checklist')).toContainText(/Mon.*Thu/);
    page.once('dialog', (d) => d.accept());
    await row('Opening checklist').getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'no longer repeats.' })).toBeVisible();
    await expect(list.getByRole('listitem')).toHaveCount(1);
  });

  await test.step('reception leaves: the repeating task is on their list too', async () => {
    const { id } = (await q(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'reception'`, [c.clinicId]))[0];
    await page.goto(url(`staff/${id}/deactivate`));
    const card = page.getByRole('region', { name: 'Open tasks' });
    await expect(card).toContainText('2 to give to someone else or cancel first.');
    await shot(page, 'leave-repeats.png');
    await card.getByRole('button', { name: 'Stop it' }).click();
    await expect(card).toContainText('1 to give to someone else or cancel first.');
    await card.getByRole('button', { name: 'Cancel it' }).click();
    await expect(card).toContainText('None left.');
  });
});
