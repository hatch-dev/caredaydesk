// Staff attendance in the browser: turned on in Clinic setup, a nurse checks in and out on the Dashboard, the owner sees
// who is in, corrects a day, and sets someone's hours; phone, tablet and computer sizes.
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
    expect(await menu(nurse)).toContain('Attendance');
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
    await expect(nurse.locator('.pk-table tbody tr')).toHaveCount(1);
    await nurse.locator('.pk-table tbody .tk-title').click();
    await expect(nurse.getByRole('dialog')).toContainText('Still working');
    await expect(nurse.getByRole('button', { name: 'Correct' })).toHaveCount(0);
    await nurse.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
    await fitsAt(nurse);
  });

  await test.step('the owner sees who is in, and corrects a missing check-out', async () => {
    const { id } = await one(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'nurse'`, [c.clinicId]);
    await q(`UPDATE clinic_users SET activated_at = now() - interval '9 days' WHERE id = $1`, [id]);
    const day = new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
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
});
