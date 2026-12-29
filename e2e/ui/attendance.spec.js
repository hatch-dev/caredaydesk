// Staff attendance in the browser: turned on in Clinic setup, a nurse checks in and out on the Dashboard, the owner sees
// who is in, corrects a day, and sets someone's hours; the nurse asks for a correction and the owner accepts it; the
// report with its files; the clinic's internet connection saved and a check-in from another one marked; the question when
// signing out. Phone, tablet and computer sizes.
import fs from 'node:fs';
import { test, expect } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';
import { fitsAt, menu, shot, signInAs, staffPages } from '../support/roles.js';

const C = { name: 'QA Attendance Portal', slug: 'qa-ui-attendance', ownerEmail: 'qa-ui-att-owner@example.test' };
const url = (path) => `/clinic/${C.slug}/${path}`;

test.use({ actionTimeout: 15_000 });
test.beforeAll(async ({ apiServer }) => { await apiServer.restart(); await resetAuthState(); });
test.afterAll(() => removeClinics([C.slug]));

test('turned on, checked in and out, seen and corrected', async ({ page, browser }) => {
  test.setTimeout(150_000);
  await removeClinics([C.slug]);
  const { secret } = await enrollAdmin();
  await signInPage(page, secret);
  const c = await clinicWithOwner(page.request, C);
  await makeBookable(c);
  await page.context().clearCookies();
  await signInAs(page, C.slug, { email: C.ownerEmail, password: OWNER_PASSWORD, secret: c.secret, id: c.ownerId });
  const { nurse } = await staffPages(browser, page, { slug: C.slug, clinicId: c.clinicId }, ['nurse']);
  const card = (p) => p.locator('.at-card');
  const day = new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

  await test.step('nothing about attendance until it is turned on', async () => {
    await nurse.goto(url('dashboard'));
    expect(await menu(nurse)).not.toContain('Attendance');
    await expect(card(nurse)).toHaveCount(0);
    await page.goto(url('setup/modules'));
    await page.getByRole('button', { name: 'Turn on Attendance' }).click();
    await expect(page.getByRole('button', { name: 'Turn off Attendance' })).toBeVisible();
    await page.getByLabel('Late after').fill('15');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Saved.')).toBeVisible();
    await shot(page, 'setup.png');
  });

  await test.step('the nurse checks in, out and in again', async () => {
    await nurse.reload();
    await expect.poll(() => menu(nurse)).toContain('Attendance');
    await expect(card(nurse)).toContainText('QA nurse');
    await card(nurse).getByRole('button', { name: /^Check in/ }).click();
    await expect(card(nurse)).toContainText('Working since');
    await shot(nurse, 'card-working.png');
    await card(nurse).getByRole('button', { name: 'Check out' }).click();
    await expect(card(nurse)).toContainText('Checked out at');
    await card(nurse).getByRole('button', { name: 'Check in again' }).click();
    await expect(card(nurse)).toContainText('Working since');
    await nurse.goto(url('attendance'));
    await expect(nurse.getByRole('group', { name: 'Attendance' })).toHaveCount(0);
    await shot(nurse, 'mine.png');
    await nurse.locator('.ac-cal .ac-cell.working').click();
    await expect(nurse.getByRole('dialog')).toContainText('Still working');
    await expect(nurse.getByRole('button', { name: 'Correct', exact: true })).toHaveCount(0);
    await nurse.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
    await fitsAt(nurse);
  });

  await test.step('the owner sees who is in, and corrects a missing check-out', async () => {
    const { id } = await one(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'nurse'`, [c.clinicId]);
    await q(`UPDATE clinic_users SET activated_at = now() - interval '9 days' WHERE id = $1`, [id]);
    const d = await one(`INSERT INTO attendance_days (clinic_id, clinic_user_id, day, kind, expected, closed_at) VALUES ($1, $2, $3, 'work', '[{"from":"09:00","to":"18:00"}]', now()) RETURNING id`, [c.clinicId, id, day]);
    await q('INSERT INTO attendance_entries (day_id, clinic_user_id, in_at, missed_out) VALUES ($1, $2, $3, true)', [d.id, id, new Date(`${day}T09:20:00+05:30`)]);
    await page.goto(url('attendance?tab=today'));
    await expect(page.getByRole('region', { name: 'Working now' })).toContainText('1');
    await shot(page, 'today.png');
    await fitsAt(page);
    await page.goto(url(`attendance?tab=records&from=${day}&to=${day}`));
    const row = page.locator('.pk-table tbody tr').filter({ hasText: 'QA nurse' });
    await expect(row).toContainText('No check-out');
    await expect(row).toContainText('Late 20 min');
    await shot(page, 'records.png');
    await fitsAt(page);
    await row.getByRole('button').click();
    await page.getByRole('button', { name: 'Correct', exact: true }).click();
    const form = page.getByRole('dialog', { name: /^Correct/ });
    await form.getByLabel('Check-out 1', { exact: true }).fill('18:05');
    await form.getByRole('button', { name: 'Save correction' }).click();
    await expect(form.getByText('Say why it is corrected')).toBeVisible();
    await form.getByLabel(/^Reason/).fill('Forgot to check out');
    await page.screenshot({ path: test.info().outputPath('correct.png') });
    await form.getByRole('button', { name: 'Save correction' }).click();
    await expect(page.getByText(/^QA nurse’s attendance of .* is corrected\.$/)).toBeVisible();
    await expect(row).toContainText('8 h 45 min');
    await row.getByRole('button').click();
    await expect(page.getByRole('list', { name: 'Corrections' })).toContainText('09:20–no check-out → 09:20–18:05');
    await page.screenshot({ path: test.info().outputPath('day.png') });
  });

  await test.step('the nurse’s own hours, set by the owner', async () => {
    const { id } = await one(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'nurse'`, [c.clinicId]);
    await page.goto(url(`staff/${id}`));
    await expect(page.getByLabel('Can be late or absent')).toBeChecked();
    await shot(page, 'person.png');
    await page.getByRole('link', { name: 'Working hours and leave' }).click();
    await expect(page.getByRole('heading', { name: 'Slots patients see' })).toHaveCount(0);
    await page.locator('.week-day').first().getByRole('checkbox').first().click();
    await page.getByRole('button', { name: 'Save hours' }).click();
    await expect.poll(async () => (await one('SELECT work_hours FROM clinic_users WHERE id = $1', [id])).work_hours).not.toBeNull();
    await shot(page, 'hours.png');
    await fitsAt(page);
  });

  await test.step('the nurse asks for a correction, and the owner accepts it', async () => {
    await nurse.goto(url(`attendance?day=${day}`));
    const dialog = nurse.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Ask for a correction' }).click();
    await dialog.getByRole('textbox', { name: 'Check-in 1' }).fill('09:00');
    await dialog.getByRole('button', { name: 'Send request' }).click();
    await expect(dialog.getByText('Say what went wrong')).toBeVisible();
    await dialog.getByLabel(/^Reason/).fill('I was with a patient first');
    await nurse.screenshot({ path: test.info().outputPath('ask.png') });
    await dialog.getByRole('button', { name: 'Send request' }).click();
    await expect(nurse.getByText(/^Your request for .* is sent\.$/)).toBeVisible();
    await nurse.getByRole('button', { name: 'Day', exact: true }).click();
    await nurse.goto(url(`attendance?date=${day}`));
    await expect(nurse.getByRole('button', { name: /correction asked for/ })).toHaveCount(1);
    await nurse.goto(url('attendance'));
    await expect(nurse).toHaveURL(url('attendance'));
    await page.goto(url('attendance'));
    await page.getByRole('button', { name: 'Requests 1' }).click();
    const row = page.locator('.pk-table tbody tr');
    await expect(row).toContainText('09:20–18:05');
    await expect(row).toContainText('09:00–18:05');
    await shot(page, 'requests.png');
    await fitsAt(page);
    await row.getByRole('button', { name: 'Decline' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Decline' }).click();
    await expect(page.getByText('Say why it is declined')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Back' }).click();
    await row.getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByText(/^QA nurse’s request for .* is accepted\.$/)).toBeVisible();
    await expect(page.getByText('No corrections to decide.')).toBeVisible();
  });

  await test.step('the report and its files', async () => {
    await page.goto(url('reports'));
    await page.getByRole('tab', { name: 'Team and services' }).click();
    await page.getByRole('tab', { name: 'Attendance' }).click();
    await page.getByLabel('Date range').selectOption('custom');
    await page.getByLabel('From').fill(day);
    await expect(page.getByLabel('Booking source')).toHaveCount(0);
    const row = page.locator('.rp-at tbody tr').filter({ hasText: 'QA nurse' });
    await expect(row).toContainText('9 h 5 min');
    await shot(page, 'report.png');
    await fitsAt(page);
    const file = async (name) => {
      const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()]);
      return fs.readFileSync(await d.path(), 'utf8').replaceAll('"', '');
    };
    expect(await file('Export CSV')).toContain('QA nurse,Nurse / assistant,1,1,0,0,0,0,0,9.08,9');
    expect(await file('Day by day CSV')).toContain(`${day},QA nurse,Nurse / assistant,09:00–18:00,09:00–18:05,9.08,Present,,`);
  });

  await test.step('the clinic’s internet is saved, and a check-in from elsewhere is marked', async () => {
    await page.goto(url('setup/modules'));
    await page.getByRole('button', { name: /^Save this connection/ }).click();
    await expect(page.getByRole('list', { name: 'Clinic internet' })).toContainText('you are on it now');
    await expect(page.getByRole('button', { name: /^(Save|Add) this connection/ })).toHaveCount(0);
    await shot(page, 'internet.png');
    await fitsAt(page);
    await nurse.goto(url('dashboard'));
    await card(nurse).getByRole('button', { name: 'Check out' }).click();
    await nurse.setExtraHTTPHeaders({ 'X-Forwarded-For': '198.51.100.44' });
    await card(nurse).getByRole('button', { name: 'Check in again' }).click();
    await expect(card(nurse)).toContainText('Working since');
    await nurse.setExtraHTTPHeaders({});
    await page.goto(url('attendance?tab=records&status=away'));
    const row = page.locator('.pk-table tbody tr');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Not on clinic internet');
    await shot(page, 'elsewhere.png');
    await fitsAt(page);
    await row.getByRole('button').click();
    await expect(page.getByRole('dialog')).toContainText('198.51.100.44');
    await page.screenshot({ path: test.info().outputPath('elsewhere-day.png') });
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  });

  await test.step('signing out while checked in asks about checking out', async () => {
    await nurse.getByRole('button', { name: 'Sign out' }).click();
    const dialog = nurse.getByRole('dialog', { name: 'Check out too?' });
    await expect(dialog).toBeVisible();
    await nurse.screenshot({ path: test.info().outputPath('sign-out.png') });
    await dialog.getByRole('button', { name: 'Check out and sign out' }).click();
    await expect(nurse.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    const { n } = await one(`SELECT count(*)::int AS n FROM attendance_entries e JOIN clinic_users u ON u.id = e.clinic_user_id WHERE u.clinic_id = $1 AND e.out_at IS NULL`, [c.clinicId]);
    expect(n).toBe(0);
    // Not checked in: no question.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  });
});
