// Front desk in the browser (R01–R05): register a patient (and a possible duplicate), find them from the top bar, book
// from their record, a walk-in through the day's queue, and the calendar's side panel with cancel.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';

const C = { name: 'QA Desk UI Dental', slug: 'qa-ui-desk', ownerEmail: 'qa-ui-desk-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
let adminSecret;
let svc;

// One long walk through the desk, with real 2-step codes: it needs more than the usual minute.
test.describe.configure({ timeout: 120_000 });

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async ({ page }) => {
  await removeClinics([C.slug]);
  await signInPage(page, adminSecret);
  const owner = await clinicWithOwner(page.request, C);
  svc = await makeBookable(owner);
  await page.context().clearCookies();
  expect((await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });
const todayIn = (tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function fillPatient(page, { name, dob, gender = 'Female', mobile, email }) {
  await page.getByLabel(/^Full name/).fill(name);
  await page.getByLabel(/^Date of birth/).fill(dob);
  await page.getByRole('radio', { name: gender }).check();
  await page.getByLabel(/^Mobile/).fill(mobile);
  await page.getByLabel(/^Email/).fill(email);
}

test('register, find, book, a walk-in through the queue, and the calendar', async ({ page }) => {
  const day = addDays(todayIn(), 3);

  await test.step('register a patient with an allergy and the privacy notice, on the portal-style form', async () => {
    await page.goto(`/clinic/${C.slug}`);
    await page.getByRole('link', { name: 'Patients', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Patients');
    await expect(page.getByText('No patients yet.')).toBeVisible();
    await page.getByRole('link', { name: 'Register patient' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Register patient');
    await page.getByRole('button', { name: 'Save patient' }).click();
    await expect(page.getByText('Enter the full name')).toBeVisible();
    await expect(page.getByText('Choose the gender')).toBeVisible();
    for (const h of ['Patient details', 'Health questions', 'Reminders']) await expect(page.getByRole('heading', { name: h })).toBeVisible();
    // The cursor starts in Full name; a date of birth under 18 makes "Family member of" required.
    await expect(page.getByLabel(/^Full name/)).toBeFocused();
    await page.getByLabel(/^Date of birth/).fill(addDays(todayIn(), -9 * 365));
    await expect(page.getByText('Under 18: link a parent or guardian')).toBeVisible();
    await fillPatient(page, { name: 'Priya Sharma', dob: '1990-04-12', mobile: '98450 41001', email: 'qa-ui-desk-priya@example.test' });
    await expect(page.getByText(/^\d+ years old$/)).toBeVisible();
    // Health answers are chips: Enter adds one, a pasted list splits at its commas, × takes one away.
    const allergies = page.getByLabel(/^Allergies/);
    await allergies.fill('Penicillin');
    await allergies.press('Enter');
    await allergies.fill('Latex');
    await allergies.press('Enter');
    await expect(page.locator('.multipick-chip')).toHaveText(['Penicillin×', 'Latex×']);
    await page.getByRole('button', { name: 'Remove Latex' }).click();
    await page.getByLabel(/^Current medicines or conditions/).fill('Thyroid, takes thyroxine');
    await page.getByLabel(/accepted by the patient/).check();
    await expect(page.locator('.multipick-chip')).toHaveText(['Penicillin×', 'Thyroid×', 'takes thyroxine×']);
    await shot(page, 'desk-register.png');
    // On a wide screen the cards sit in two columns, and Save stays in view at the bottom while the page scrolls.
    await page.setViewportSize({ width: 1920, height: 1000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.getByRole('button', { name: 'Save patient' })).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath('desk-register-wide.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.getByRole('button', { name: 'Save patient' })).toBeInViewport();
    await page.getByRole('button', { name: 'Save patient' }).click();
    await expect(page.getByRole('status')).toContainText(/Registered Priya Sharma · CDD-P-\d{5}\. Sign-in details sent to qa-ui-desk-priya@example\.test\./);
    await expect(page.locator('.kv')).toContainText('Not signed in yet');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Priya Sharma');
    await expect(page.locator('.record-head')).toContainText('Allergy: Penicillin');
    await expect(page.locator('.record-head')).toContainText('Condition: Thyroid');
    await expect(page.locator('.kv')).toContainText(/Consent.*signed/);
    // Editing fills the same form back in; saving it untouched changes nothing (the alerts keep their kinds).
    await page.goto(`${page.url()}/edit`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Edit Priya Sharma');
    await expect(page.getByLabel(/^Full name/)).toHaveValue('Priya Sharma');
    await expect(page.getByRole('radio', { name: 'Female' })).toBeChecked();
    await expect(page.locator('.multipick-chip')).toHaveText(['Penicillin×', 'Thyroid×', 'takes thyroxine×']);
    await page.getByRole('button', { name: 'Save patient' }).click();
    await expect(page.getByRole('status')).toContainText('No changes to save.');
  });

  await test.step('an email or mobile another patient has is refused; a possible duplicate saves with "Not the same, continue"', async () => {
    await page.goto(`/clinic/${C.slug}/patients/new`);
    await fillPatient(page, { name: 'P Sharma', dob: '1990-04-12', mobile: '98450 41001', email: 'qa-ui-desk-priya@example.test' });
    await page.getByRole('button', { name: 'Save patient' }).click();
    const banner = page.locator('.dup-banner');
    await expect(banner).toContainText(/Already registered\. Priya Sharma, CDD-P-\d+ has this email and mobile\./);
    await expect(page.getByText(/^Already used by Priya Sharma/)).toHaveCount(2);
    await expect(banner.getByRole('button', { name: 'Not the same, continue' })).toHaveCount(0);
    await fillPatient(page, { name: 'Priya Sharma', dob: '1990-04-12', mobile: '98450 41002', email: 'qa-ui-desk-p@example.test' });
    await page.getByRole('button', { name: 'Save patient' }).click();
    await expect(banner).toContainText('Possible duplicate. Priya Sharma, CDD-P-');
    await page.getByLabel(/^Full name/).fill('P Sharma');
    await expect(banner.getByRole('link', { name: 'Open existing' })).toBeVisible();
    await shot(page, 'desk-duplicate.png');
    await banner.getByRole('button', { name: 'Not the same, continue' }).click();
    await expect(page.getByRole('status')).toContainText('Registered P Sharma');
  });

  await test.step('"Add as family" links the match as guardian and saves without the warning', async () => {
    await page.goto(`/clinic/${C.slug}/patients/new`);
    await fillPatient(page, { name: 'Riya Sharma', dob: '1990-04-12', mobile: '98450 41001', email: '' });
    await page.getByRole('button', { name: 'Save patient' }).click();
    await page.locator('.dup-banner').getByRole('button', { name: 'Add as family' }).click();
    await expect(page.locator('.dup-banner')).toHaveCount(0);
    await expect(page.locator('.picked-patient')).toContainText('Sharma');
    await expect(page.getByLabel(/^Mobile/)).toHaveValue('');
    await page.getByRole('button', { name: 'Save patient' }).click();
    await expect(page.getByRole('status')).toContainText('Registered Riya Sharma');
  });

  await test.step('the Patients list: count, rows with contact and visits, search, Enter opens the only match', async () => {
    await page.goto(`/clinic/${C.slug}/patients`);
    await expect(page.getByText('3 patients · newest first')).toBeVisible();
    const box = page.getByLabel('Find a patient');
    await expect(box).toBeFocused();
    // By the name link: Riya Sharma's row names Priya too (same mobile / family).
    const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Priya Sharma', exact: true }) });
    await expect(row).toContainText('98450 41001');
    await expect(row).toContainText('None booked');
    await expect(row.getByRole('link', { name: 'Book' })).toBeVisible();
    // Filters with their counts: all three were added this month, only Priya has an alert, none has a visit booked yet.
    const show = page.getByRole('group', { name: 'Show' });
    await expect(show.getByRole('button', { name: 'All 3' })).toHaveAttribute('aria-pressed', 'true');
    await expect(show.getByRole('button', { name: 'New this month 3' })).toBeVisible();
    await show.getByRole('button', { name: 'With alerts 1' }).click();
    await expect(page.getByText('1 patient with an alert, of 3')).toBeVisible();
    await expect(page).toHaveURL(/[?&]show=alerts/);
    await expect(page.getByRole('link', { name: 'Priya Sharma', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'P Sharma', exact: true })).toHaveCount(0);
    await show.getByRole('button', { name: 'Visit booked 0' }).click();
    await expect(page.getByText('No patients with a visit booked.')).toBeVisible();
    await page.getByRole('button', { name: 'Show all patients' }).click();
    await expect(page.getByText('3 patients · newest first')).toBeVisible();
    await shot(page, 'desk-patients.png');
    await box.fill('p');
    await expect(page.getByText('Type one more letter to search.')).toBeVisible();
    await box.fill('zzzz');
    await expect(page.getByText('No patients match “zzzz”.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear the search' }).first().click();
    await expect(box).toHaveValue('');
    await box.fill('P Sharma');
    await expect(page.getByText('1 match for “P Sharma”')).toBeVisible();
    await box.press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('P Sharma');
  });

  await test.step('the Patients list in pages of 20: Next, the page in the address, and Back from a record returns to it', async () => {
    for (let i = 1; i <= 20; i += 1) {
      const res = await page.request.post(`/api/clinic/${C.slug}/patients`, { headers: HEADERS, data: { name: `Paging Patient ${String(i).padStart(2, '0')}`, dateOfBirth: '1985-01-15', gender: 'Female', mobile: `98450 5${String(i).padStart(4, '0')}`, email: `paging${i}@example.test` } });
      expect(res.status()).toBe(201);
    }
    await page.goto(`/clinic/${C.slug}/patients`);
    const pager = page.getByRole('navigation', { name: 'Pages' });
    await expect(pager).toContainText('Showing 1–20 of 23');
    await expect(pager.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await expect(pager.getByRole('button', { name: 'Page 1' })).toHaveAttribute('aria-current', 'page');
    await shot(page, 'desk-patients-pages.png');
    await pager.getByRole('button', { name: 'Next' }).click();
    await expect(pager).toContainText('Showing 21–23 of 23');
    await expect(page).toHaveURL(/[?&]page=2/);
    await expect(page.getByRole('link', { name: 'Priya Sharma', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Priya Sharma', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Priya Sharma');
    await page.goBack();
    await expect(pager).toContainText('Showing 21–23 of 23');
    // A search starts again at page 1 and only pages when it has more than 20.
    await page.getByLabel('Find a patient').fill('paging');
    await expect(page.getByText('20 matches for “paging”')).toBeVisible();
    await expect(page).not.toHaveURL(/page=/);
    await expect(pager).toHaveCount(0);
  });

  const pickService = async (s) => {
    await page.getByRole('checkbox', { name: `Add ${s.name}` }).check();
    await page.getByRole('button', { name: `Continue with 1 service · ${s.duration_min} min` }).click();
  };

  await test.step('the top-bar search opens the record; Book from there', async () => {
    const search = page.getByRole('searchbox', { name: 'Search patients' });
    await search.fill('priya');
    await page.locator('#patient-search-results').getByRole('link', { name: /Priya Sharma/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Priya Sharma');
    await page.getByRole('link', { name: 'Book', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Book appointment');
    // In steps like the portal: the patient is chosen already, so it opens on Service.
    await expect(page.locator('.pt-step-label')).toHaveText('Step 2 of 6 · Service');
    await expect(page.locator('.book-summary')).toContainText('Priya Sharma');
    await shot(page, 'desk-book-service.png');
    // As in the portal: a click ticks the service, then Continue.
    await pickService(svc.plain);
    await expect(page.locator('.pt-step-label')).toHaveText('Step 3 of 6 · Practitioner');
    await expect(page.getByRole('button', { name: 'Any available', exact: true })).toContainText('Next:');
    await shot(page, 'desk-book-practitioner.png');
    await page.getByRole('button', { name: 'Dr. QA Owner', exact: true }).click();
    await expect(page.locator('.pt-step-label')).toHaveText('Step 4 of 6 · Time');
    await page.locator(`.pt-day[data-date="${day}"]`).click();
    await page.getByRole('radio', { name: '10:00', exact: true }).click();
    await shot(page, 'desk-book.png');
    await page.getByRole('button', { name: /^Hold .*, 10:00 and continue$/ }).click();
    await expect(page.locator('.pt-step-label')).toHaveText('Step 5 of 6 · Details');
    await expect(page.getByRole('timer')).toContainText('Time held for');
    await page.getByLabel(/^Reason for visit/).fill('Cold drinks hurt');
    await page.getByLabel('Note for practitioner').fill('Sensitivity lower left');
    await expect(page.locator('.book-summary')).toContainText('10:00');
    // Change from the summary goes back to that step, with the held time still picked, and on again.
    await page.locator('.book-summary').getByRole('button', { name: 'Change time' }).click();
    await expect(page.getByRole('radio', { name: '10:00', exact: true })).toHaveAttribute('aria-checked', 'true');
    await page.goBack(); // the browser's Back is a step back
    await expect(page.getByLabel('Note for practitioner')).toHaveValue('Sensitivity lower left');
    await page.goForward();
    await page.getByRole('button', { name: /^Hold .*, 10:00 and continue$/ }).click();
    await expect(page.getByLabel('Note for practitioner')).toHaveValue('Sensitivity lower left');
    await shot(page, 'desk-book-confirm.png');
    await page.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.locator('.pt-step-label')).toHaveText('Step 6 of 6 · Done');
    await expect(page.locator('.pt-done')).toContainText(/Priya Sharma is booked for .* at 10:00.*Confirmation sent by WhatsApp\..*CDD-\d+/s);
    await expect(page.getByRole('region', { name: 'Booking details' })).toContainText('Dr. QA Owner');
    await shot(page, 'desk-book-done.png');
    await page.getByRole('link', { name: 'Open patient record' }).click();
    await expect(page.getByRole('region', { name: 'Coming up' })).toContainText(svc.plain.name);
    await page.getByRole('tab', { name: 'Visits and notes' }).click();
    await expect(page.getByRole('region', { name: 'Visits and appointments' }).locator('.table')).toContainText('Scheduled');
    await shot(page, 'desk-record.png');
    // Every tab of the record, on a wide screen: each is a card with its heading.
    await page.setViewportSize({ width: 1920, height: 1000 });
    const tabs = page.getByRole('tablist', { name: 'Patient record' }).getByRole('tab');
    for (let i = 0; i < await tabs.count(); i += 1) {
      const t = (await tabs.nth(i).textContent()).replace(/\d+$/, '');
      await tabs.nth(i).click();
      await expect(page.locator('#record-panel h2').first()).toBeVisible();
      await shot(page, `desk-record-${t.replace(/\W+/g, '-').toLowerCase()}.png`);
    }
    await page.setViewportSize({ width: 1280, height: 860 });
  });

  await test.step('a walk-in joins the queue, is sent in and completed', async () => {
    await page.getByRole('link', { name: 'Today', exact: true }).click();
    await page.getByRole('link', { name: '+ Walk-in' }).click();
    // A walk-in has no Time step: Patient, Service, Practitioner, Details, Done.
    await expect(page.locator('.pt-step-label')).toHaveText('Step 1 of 5 · Patient');
    await page.getByLabel('Search by name, mobile or ID').fill('Sharma');
    await page.getByRole('button', { name: /^P Sharma, / }).click();
    await pickService(svc.plain);
    await page.getByRole('button', { name: 'Any available', exact: true }).click();
    await expect(page.locator('.book-summary')).toContainText('Now (walk-in)');
    await page.getByRole('button', { name: 'Add walk-in' }).click();
    await expect(page.locator('.pt-done')).toContainText('P Sharma is in today’s queue');
    await page.getByRole('link', { name: 'Go to today’s list' }).click();
    const row = page.locator('.queue-table tbody tr').filter({ hasText: 'P Sharma' });
    await expect(row).toContainText('Walk-in');
    await expect(row).toContainText('Arrived');
    await shot(page, 'desk-today.png');
    await row.getByRole('button', { name: 'Send in P Sharma' }).click();
    await expect(row).toContainText('In treatment');
    // The practitioner completes it by signing; the desk can only where the clinic keeps no clinical records here.
    await expect(row.getByRole('link', { name: 'Open visit: P Sharma' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Complete P Sharma' })).toHaveCount(0);
    await q(`UPDATE clinics SET settings = coalesce(settings, '{}') || '{"clinicalRecords": false}' WHERE slug = $1`, [C.slug]);
    await page.reload();
    await row.getByRole('button', { name: 'Complete P Sharma' }).click();
    await expect(row).toContainText('Completed');
    await expect(page.locator('.today-stats')).toContainText('Completed1');
    // The counts filter the queue: Arrived has no one now, Completed has P Sharma; clicking again shows everyone.
    const tile = (name) => page.locator('.today-stats').getByRole('button', { name: new RegExp(`^${name}`) });
    await tile('Arrived').click();
    await expect(tile('Arrived')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('No arrived appointments.')).toBeVisible();
    await tile('Completed').click();
    await expect(row).toBeVisible();
    await page.getByRole('button', { name: 'Showing Completed only. Show everyone' }).click();
    await expect(tile('Completed')).toHaveAttribute('aria-pressed', 'false');
    await expect(row).toBeVisible();
  });

  await test.step('the calendar: the booking in its column, the side panel, cancel with a reason', async () => {
    await page.getByRole('link', { name: 'Calendar', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Calendar');
    await expect(page.locator('.cal-col-head')).toContainText('Dr. QA Owner');
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Next day' }).click();
    const block = page.getByRole('button', { name: /^Priya Sharma, 10:00/ });
    await block.click();
    const panel = page.getByRole('complementary', { name: 'Appointment' });
    await expect(panel).toContainText('Sensitivity lower left');
    await expect(panel.getByRole('link', { name: 'Reschedule' })).toBeVisible();
    await shot(page, 'desk-calendar.png');
    // Drag to move (FD-08): the reschedule form opens with the nearest free time to where it was dropped.
    const col = page.locator('.cal-col').first();
    const [b, c] = [await block.boundingBox(), await col.boundingBox()];
    await block.dragTo(col, { sourcePosition: { x: 10, y: 5 }, targetPosition: { x: 10, y: b.y - c.y + 5 + 60 * 1.2 } });
    await expect(page).toHaveURL(/appointments\/new\?reschedule=.*&time=11:00/);
    await expect(page.locator('.pt-step-label')).toHaveText('Step 2 of 4 · Time');
    await expect(page.locator('.pt-time.on')).toHaveText('11:00');
    await page.goBack();
    await expect(page).toHaveURL(/\/calendar/);
    const calendarUrl = page.url();
    // A free stretch is a button: clicking it opens a new booking for that practitioner at that time.
    await page.getByRole('button', { name: /^Book Dr\. QA Owner at \d\d:\d\d$/ }).first().click();
    await expect(page).toHaveURL(/appointments\/new\?date=[\d-]+&practitioner=[0-9a-f-]+&time=\d\d:\d\d&back=calendar/);
    // No patient yet: Patient first, then Service; the practitioner from the calendar skips their step.
    await expect(page.locator('.pt-step-label')).toHaveText('Step 1 of 6 · Patient');
    await page.getByLabel('Search by name, mobile or ID').fill('Priya');
    await page.getByRole('button', { name: /^Priya Sharma, / }).click();
    await pickService(svc.plain);
    await expect(page.locator('.pt-step-label')).toHaveText('Step 4 of 6 · Time');
    await expect(page.locator('.pt-time.on')).toHaveCount(1);
    await expect(page.locator('.alert.info')).toHaveCount(0);
    // Several services in one visit: tick them, then Continue; the visit is as long as all of them.
    const extra = svc.services.find((x) => x.id !== svc.plain.id && x.id !== svc.withDeposit.id);
    await page.locator('.book-summary').getByRole('button', { name: 'Change service' }).click();
    await expect(page.getByRole('checkbox', { name: `Add ${svc.plain.name}` })).toBeChecked();
    await page.getByRole('checkbox', { name: `Add ${extra.name}` }).check();
    await shot(page, 'desk-book-services.png');
    await page.getByRole('button', { name: `Continue with 2 services · ${svc.plain.duration_min + extra.duration_min} min` }).click();
    await expect(page.locator('.pt-step-label')).toHaveText('Step 4 of 6 · Time');
    await expect(page.locator('.book-summary')).toContainText(`${svc.plain.name} + ${extra.name} · ${svc.plain.duration_min + extra.duration_min} min`);
    await page.goto(calendarUrl);
    await block.click();
    await panel.getByRole('button', { name: 'Cancel' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Reason').selectOption('Patient asked');
    await dialog.getByRole('button', { name: 'Cancel appointment' }).click();
    await expect(panel).toContainText('Cancelled');
    await expect(block).toHaveCount(0);
  });

  await test.step('the week view: Monday to Sunday, an appointment opens in the panel, a day opens from its heading', async () => {
    await page.getByRole('button', { name: 'Week', exact: true }).click();
    await expect(page.locator('.cal-day-head')).toHaveCount(7);
    // Back to this week when the day view was on a later week.
    const thisWeek = page.getByRole('button', { name: 'Today', exact: true });
    if (await thisWeek.count()) await thisWeek.click();
    await expect(page.locator('.cal-day-head.today')).toHaveCount(1);
    const walkIn = page.getByRole('button', { name: /^P Sharma, / });
    await walkIn.click();
    await expect(page.getByRole('complementary', { name: 'Appointment' })).toContainText('P Sharma');
    await page.getByLabel('Practitioner', { exact: true }).selectOption({ label: 'Dr. QA Owner' });
    await expect(page).toHaveURL(/who=/);
    await expect(walkIn).toBeVisible();
    await shot(page, 'desk-calendar-week.png');
    const head = page.locator('.cal-day-head.today');
    const label = (await head.locator('b').textContent()).trim();
    await head.click();
    await expect(page.locator('.cal-date')).toHaveText(label);
    // The date is a button that opens a date picker; a date picked opens that day.
    await expect(page.getByRole('button', { name: /^Choose a date/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'By room & equipment' })).toHaveCount(0);
    await page.locator('.cal-pick input').fill('2027-01-04');
    await expect(page).toHaveURL(/date=2027-01-04/);
    await expect(page.locator('.cal-date')).toHaveText('Mon 4 Jan');
    await expect(page.locator('.cal-day-head')).toHaveCount(0);
  });
});
