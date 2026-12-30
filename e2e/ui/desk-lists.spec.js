// The front desk's lists in the browser: the Appointments page (picks, search, no-show on a past day, the panel, CSV,
// print), the Patients page's new filters, merging a duplicate, and telling patients that someone is running late.
import fs from 'node:fs';
import { test, expect } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';

const C = { name: 'QA Lists UI Dental', slug: 'qa-ui-desk-lists', ownerEmail: 'qa-ui-lists-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const TZ = 'Asia/Kolkata';
let adminSecret;
let c;
let svc;

test.describe.configure({ timeout: 150_000 });

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async ({ page }) => {
  await removeClinics([C.slug]);
  await signInPage(page, adminSecret);
  c = await clinicWithOwner(page.request, C);
  svc = await makeBookable(c);
  await page.context().clearCookies();
  expect((await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(c.secret, c.ownerId) } })).ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Nothing runs off the side, on a wide screen and on a phone. */
async function fits(page, name) {
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), { message: `${name} at ${width}` }).toBeLessThanOrEqual(0);
  }
}

async function register(page, body) {
  const res = await page.request.post(`/api/clinic/${C.slug}/patients`, { headers: HEADERS, data: { dateOfBirth: '1990-04-12', gender: 'Female', notDuplicate: true, email: body.guardianId ? '' : `p${String(body.mobile).replace(/\D/g, '')}@example.test`, ...body } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).patient;
}
const visit = (p, at, status = 'confirmed', source = 'desk') => one(
  `INSERT INTO appointments (clinic_id, patient_id, service_id, practitioner_id, starts_at, ends_at, busy_until, status, confirmed_at, source, overlap_ok)
   SELECT $1, $2, $3, $4, s, s + interval '30 minutes', s + interval '30 minutes', $6, now(), $7, true FROM (SELECT ($5::timestamp AT TIME ZONE '${TZ}') AS s) x RETURNING id, ref`,
  [c.clinicId, p.id, svc.plain.id, c.ownerId, at, status, source],
);

test('appointments list, patient filters, merge a duplicate, and running late', async ({ page }) => {
  const t = today();
  const priya = await register(page, { name: 'Priya Sharma', mobile: '98450 83001', email: 'priya.sharma@example.test' });
  const ravi = await register(page, { name: 'Ravi Kumar', mobile: '98450 83002', gender: 'Male', prefs: { sms: true } });
  const dup = await register(page, { name: '=Priya S', mobile: '98450 83009', dateOfBirth: '1990-12-04' });
  const missed = await visit(ravi, `${addDays(t, -2)} 10:00`);
  await visit(dup, `${addDays(t, -9)} 11:30`, 'completed', 'online');
  await visit(priya, `${addDays(t, -220)} 11:30`, 'completed');
  await visit(priya, `${addDays(t, -3)} 09:00`, 'cancelled');
  for (let i = 0; i < 26; i += 1) await visit(ravi, `${addDays(t, 20)} 09:${String(i).padStart(2, '0')}`);

  await test.step('Appointments: from the menu, today first; Not closed holds the past ones left open', async () => {
    await page.goto(`/clinic/${C.slug}/patients`);
    await page.getByRole('navigation').getByRole('link', { name: 'Appointments', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Appointments');
    await expect(page.getByText('No appointments today.')).toBeVisible();
    await page.getByRole('button', { name: 'Not closed 1' }).click();
    await expect(page).toHaveURL(/range=open/);
    await expect(page.locator('.dl-table tbody tr')).toHaveCount(1);
    await expect(page.locator('.dl-table tbody tr')).toContainText(missed.ref);
    // Its panel is the calendar's.
    await page.getByRole('button', { name: /^Open Ravi Kumar/ }).click();
    const panel = page.getByRole('complementary', { name: 'Appointment' });
    await expect(panel).toContainText('Ravi Kumar');
    await expect(panel).toContainText('· 10:00 – 10:30'); // with its date: the list covers many days
    await expect(panel.getByRole('link', { name: 'Reschedule' })).toBeVisible();
    await fits(page, 'appointments-panel');
    await panel.getByRole('button', { name: 'Close' }).click();
    // No-show on a past day asks first.
    await page.getByRole('button', { name: 'No-show: Ravi Kumar' }).click();
    await expect(page.getByRole('dialog')).toContainText('can’t be undone');
    await page.getByRole('button', { name: 'Mark no-show' }).click();
    await expect(page.getByRole('status')).toContainText('marked no-show');
    await expect(page.getByText('Nothing left open')).toBeVisible();
  });

  await test.step('search, pages, the CSV file and the printed list', async () => {
    await page.getByRole('button', { name: 'Past 30 days' }).click();
    await expect(page.locator('.dl-table tbody tr')).toHaveCount(3);
    await fits(page, 'appointments');
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()]);
    expect(file.suggestedFilename()).toBe(`appointments-${addDays(t, -30)}-to-${addDays(t, -1)}.csv`);
    const csv = fs.readFileSync(await file.path(), 'utf8').split('\r\n');
    expect(csv).toHaveLength(4);
    expect(csv[0]).toMatch(/^"Date","Time","Patient","Patient ID","Mobile"/);
    expect(csv.join('\n')).toContain(`"'=Priya S"`); // a name can't run as a formula
    await expect(page.getByRole('status')).toContainText('3 appointments downloaded.');

    await page.evaluate(() => { window.print = () => { window.printed = document.querySelector('.print-sheet')?.innerText ?? document.querySelector('.print-sheet')?.textContent; }; });
    await page.getByRole('button', { name: 'Print' }).click();
    await expect(page.locator('.print-sheet table')).toHaveCount(3); // a table per day
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.print-sheet')).toBeVisible();
    await expect(page.locator('.dl-page')).toBeHidden();
    await page.emulateMedia({ media: null });
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(page.locator('.print-sheet')).toHaveCount(0);

    await page.getByRole('button', { name: 'Any date' }).click();
    await page.getByLabel('Find an appointment').fill('ravi');
    await expect(page.getByText('27 appointments')).toBeVisible();
    await expect(page.locator('.dl-table tbody tr')).toHaveCount(25);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.locator('.dl-table tbody tr')).toHaveCount(2);
    await page.getByLabel('Status').selectOption('no_show');
    await expect(page.locator('.dl-table tbody tr')).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByLabel('Find an appointment')).toHaveValue('');
    await page.getByRole('button', { name: 'Choose dates' }).click();
    await page.getByLabel('From', { exact: true }).fill(addDays(t, 20));
    await expect(page.getByText('26 appointments')).toBeVisible();
  });

  await test.step('patients: found by email, and the new filters', async () => {
    await page.goto(`/clinic/${C.slug}/patients`);
    await page.getByRole('button', { name: /^Not seen for 6 months/ }).click();
    await expect(page.locator('.pl-row')).toHaveCount(1);
    await expect(page.locator('.pl-row')).toContainText('Priya Sharma');
    await fits(page, 'patients');
    await page.getByRole('button', { name: /^Owe money/ }).click();
    await expect(page.getByText('No patients with money due.')).toBeVisible();
    await page.getByRole('button', { name: /^All/ }).click();
    await page.getByLabel('Find a patient').fill('priya.sh');
    await expect(page.locator('.pl-row')).toHaveCount(1);
  });

  await test.step('merge the duplicate from its own record: the kept one opens', async () => {
    await page.goto(`/clinic/${C.slug}/patients/${dup.id}`);
    await page.getByRole('button', { name: 'Merge duplicate…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Merge duplicate' });
    await dialog.getByLabel('Other record').fill('priya');
    await expect(dialog.getByRole('listitem')).toHaveCount(1); // not the record itself
    await dialog.getByRole('button', { name: /Priya Sharma/ }).click();
    const merge = dialog.getByRole('button', { name: 'Merge records' });
    await expect(merge).toBeDisabled();
    await dialog.getByRole('radio', { name: `Keep Priya Sharma, ${priya.patientNo}` }).check();
    await expect(dialog).toContainText(`${dup.patientNo} is removed. This can’t be undone.`);
    await expect(merge).toBeDisabled(); // the dates of birth differ
    await dialog.getByRole('checkbox').check();
    await fits(page, 'merge');
    await merge.click();
    await expect(page).toHaveURL(new RegExp(`/patients/${priya.id}$`));
    await expect(page.getByRole('status').first()).toContainText(`=Priya S (${dup.patientNo}) was merged into this record.`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Priya Sharma');
    await page.goto(`/clinic/${C.slug}/patients/${dup.id}`); // an old link
    await expect(page).toHaveURL(new RegExp(`/patients/${priya.id}$`));
    await expect(page.getByText('The record you opened was a duplicate.')).toBeVisible();
    await fits(page, 'record');
  });

  await test.step('Today: running late tells the patients still to come', async () => {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: TZ }).format(new Date()));
    test.skip(hour === 23, 'nobody can be still to come today in the last hour of the day');
    await q('UPDATE patients SET mobile = NULL, email = NULL WHERE id = $1', [priya.id]);
    await visit(ravi, `${t} 23:30`);
    await visit(priya, `${t} 23:45`);
    await page.goto(`/clinic/${C.slug}/today`);
    await page.getByRole('button', { name: 'Running late' }).click();
    const dialog = page.getByRole('dialog', { name: 'Running late' });
    await expect(dialog.getByRole('listitem')).toHaveCount(2);
    await expect(dialog.getByRole('listitem').nth(1)).toContainText('Can’t be messaged');
    await dialog.getByRole('button', { name: '20', exact: true }).click();
    await fits(page, 'running-late');
    await dialog.getByRole('button', { name: 'Tell 1 patient' }).click();
    await expect(dialog).toContainText('1 patient told that Dr. QA Owner is running about 20 minutes late.');
    await expect(dialog.getByRole('listitem')).toHaveText([/Priya Sharma/]);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await fits(page, 'today');
    await page.getByRole('button', { name: 'Running late' }).click();
    await dialog.getByRole('button', { name: '20', exact: true }).click();
    await dialog.getByRole('button', { name: 'Tell 1 patient' }).click();
    await expect(dialog.getByRole('alert')).toContainText('less than 10 minutes ago');
  });
});
