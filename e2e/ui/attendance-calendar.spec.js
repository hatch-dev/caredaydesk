// The attendance calendar in the browser: day, week, month and year for everyone and for one person, an earlier year,
// filters, the CSV file, and a nurse's own. Phone, tablet and computer sizes.
import fs from 'node:fs';
import { test, expect } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, removeClinics } from '../support/clinic.js';
import { fitsAt, shot, signInAs, staffPages } from '../support/roles.js';

const C = { name: 'QA Calendar Clinic', slug: 'qa-ui-att-calendar', ownerEmail: 'qa-ui-cal-owner@example.test' };
const url = (path) => `/clinic/${C.slug}/${path}`;

test.use({ actionTimeout: 15_000 });
test.beforeAll(async ({ apiServer }) => { await apiServer.restart(); await resetAuthState(); });
test.afterAll(() => removeClinics([C.slug]));

test('any day, week, month or year of attendance, for everyone and one person', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await removeClinics([C.slug]);
  const { secret } = await enrollAdmin();
  await signInPage(page, secret);
  const c = await clinicWithOwner(page.request, C);
  await q(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{attendance}', '{"on":true,"graceMinutes":10}') WHERE id = $1`, [c.clinicId]);
  await page.context().clearCookies();
  await signInAs(page, C.slug, { email: C.ownerEmail, password: OWNER_PASSWORD, secret: c.secret, id: c.ownerId });
  const { nurse } = await staffPages(browser, page, { slug: C.slug, clinicId: c.clinicId }, ['nurse']);
  const day = new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  // A day a year ago.
  const { id } = await one(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'nurse'`, [c.clinicId]);
  const Y = Number(day.slice(0, 4)) - 1;
  const d = await one(`INSERT INTO attendance_days (clinic_id, clinic_user_id, day, kind, expected, closed_at) VALUES ($1, $2, $3, 'work', '[{"from":"09:00","to":"18:00"}]', now()) RETURNING id`, [c.clinicId, id, `${Y}-05-14`]);
  await q('INSERT INTO attendance_entries (day_id, clinic_user_id, in_at, out_at) VALUES ($1, $2, $3, $4)', [d.id, id, new Date(`${Y}-05-14T09:00:00+05:30`), new Date(`${Y}-05-14T13:00:00+05:30`)]);
  await page.goto(url('attendance?tab=calendar'));
  const grid = page.getByRole('region', { name: 'Attendance grid' });
  await expect(grid.getByRole('row').filter({ hasText: 'QA nurse' })).toBeVisible();
  await shot(page, 'cal-month.png');
  await fitsAt(page);
  await page.getByLabel('Year', { exact: true }).selectOption(String(Y));
  await page.getByLabel('Month', { exact: true }).selectOption({ label: 'May' });
  await expect(page.locator('.pk-day')).toHaveText(`May ${Y}`);
  await expect(page.getByRole('region', { name: 'Half days' })).toContainText('1');
  // The date picker opens the month of the day chosen, and offers no day still to come.
  await page.getByRole('button', { name: `May ${Y}` }).click();
  await page.locator('.dp-days button:not(.other)', { hasText: /^15$/ }).click();
  await expect(page).toHaveURL(new RegExp(`date=${Y}-05-15`));
  await grid.getByRole('button', { name: /QA nurse: Half day, 09:00–13:00$/ }).click();
  await expect(page.getByRole('dialog')).toContainText('4 h');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  expect(file.suggestedFilename()).toBe(`attendance-${Y}-05-01-to-${Y}-05-31.csv`);
  const csv = fs.readFileSync(await file.path(), 'utf8').replaceAll('"', '');
  expect(csv).toContain(`${Y}-05-14,QA nurse,Nurse / assistant,09:00–18:00,09:00–13:00,4,Present,Yes,,300,`);
  expect(csv).toContain('QA nurse,Nurse / assistant,1,1,1,0,0,1,0,0,4,9');
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Week' }).click();
  await expect(grid.locator('.by-week').getByRole('button', { name: /QA nurse: Half day/ })).toBeVisible();
  await page.getByLabel('Status', { exact: true }).selectOption('absent');
  await expect(page.getByText('No attendance matches these filters.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Year' }).click();
  await shot(page, 'cal-year.png');
  await fitsAt(page);
  await grid.getByRole('button', { name: /^May, QA nurse: present 1 of 1 working days/ }).click();
  await expect(page.locator('.ac-cal .ac-cell.half')).toContainText('09:00–13:00');
  await shot(page, 'cal-person.png');
  await fitsAt(page);
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Year' }).click();
  await expect(page.getByRole('region', { name: 'May' }).locator('.ac-mark.half')).toHaveCount(1);
  await shot(page, 'cal-person-year.png');
  await fitsAt(page);
  await page.getByRole('button', { name: 'Next year' }).click();
  await expect(page.getByRole('button', { name: 'Next year' })).toBeDisabled();
  // The nurse has their own, without anyone else's.
  await nurse.goto(url('attendance'));
  await expect(nurse.getByLabel('Staff member')).toHaveCount(0);
  await nurse.getByRole('button', { name: 'Week' }).click();
  await expect(nurse.locator('.ac-cal.by-week')).toBeVisible();
  await fitsAt(nurse);
});
