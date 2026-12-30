// The day between a patient's phone and the clinic, in two browsers: a question asked and answered, "running late" seen
// on Today, the queue number on the waiting-room screen and the phone, a prescription from a saved set with the allergy
// warning and its printed copy, a certificate shared, then the report the patient sends and the rating they leave.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { PATIENT_PASSWORD, makeBookable, patientLogin, publish, removePatients } from '../support/portal.js';
import { startScanner, stopScanner } from '../support/scanner.js';

const C = { name: 'QA Care Day Dental', slug: 'qa-ui-care', ownerEmail: 'qa-ui-care-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const MOBILE = '+91 98450 72011';
let c;
let patientId;
let apptId;
let email;

freshApiServerPerFile();
test.use({ actionTimeout: 15_000 });
// eslint-disable-next-line no-unused-vars
test.beforeAll(async ({ apiServer }) => {
  await startScanner();
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  const svc = await makeBookable(c);
  await publish(c);
  await q(`UPDATE clinic_forms SET status = 'ready' WHERE clinic_id = $1`, [c.clinicId]);
  email = await patientLogin(MOBILE);
  const acc = await one('SELECT id FROM patient_accounts WHERE mobile = $1', [MOBILE]);
  patientId = (await one(`INSERT INTO patients (account_id, name, relation, date_of_birth, gender, mobile, email) VALUES ($1, 'Priya Sharma', 'self', '1990-05-14', 'Female', $2, $3) RETURNING id`, [acc.id, MOBILE, email])).id;
  await q('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2)', [c.clinicId, patientId]);
  apptId = (await one(
    `INSERT INTO appointments (clinic_id, patient_id, account_id, practitioner_id, service_id, starts_at, ends_at, busy_until, status, source)
     VALUES ($1, $2, $3, $4, $5, now() - interval '1 minute', now() + interval '29 minutes', now() + interval '29 minutes', 'confirmed', 'portal') RETURNING id`,
    [c.clinicId, patientId, acc.id, c.ownerId, svc.plain.id],
  )).id;
});
test.afterAll(async () => {
  await stopScanner();
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
});

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });
const noSidewaysScroll = async (page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test('question, arrival, queue number, prescription, letter, report and rating', async ({ page, browser }) => {
  test.setTimeout(150_000);
  // The print window would block the test: printing is counted instead.
  await page.addInitScript(() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; });
  expect((await page.request.post(at('/auth/login'), { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(at('/auth/mfa'), { headers: HEADERS, data: { code: await freshClinicCode(c.secret, c.ownerId) } })).ok()).toBe(true);
  const phone = await (await browser.newContext({ baseURL: E2E.webUrl, viewport: { width: 390, height: 844 } })).newPage();

  await test.step('the patient asks from their phone', async () => {
    await phone.goto('/my/messages');
    await phone.getByLabel('Email').fill(email);
    await phone.getByLabel('Password', { exact: true }).fill(PATIENT_PASSWORD);
    await phone.getByRole('button', { name: 'Sign in' }).click();
    await phone.getByLabel('Your question').fill('Can I eat before my visit?');
    await phone.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(phone.locator('.pm-messages')).toContainText('Can I eat before my visit?');
    await noSidewaysScroll(phone);
  });

  await test.step('the clinic answers', async () => {
    await page.goto(`/clinic/${C.slug}/questions`);
    await page.getByRole('link', { name: /Priya Sharma/ }).first().click();
    await page.getByLabel('Your answer').fill('Yes, a light meal is fine.');
    await shot(page, 'questions.png');
    await page.getByRole('button', { name: 'Send answer' }).click();
    await expect(page.locator('.qn-thread').getByRole('status')).toContainText('Sent.');
    await page.setViewportSize({ width: 390, height: 844 });
    await noSidewaysScroll(page);
    await shot(page, 'questions-390.png');
    await page.setViewportSize({ width: 1440, height: 900 });
    await phone.reload();
    await expect(phone.locator('.pm-messages')).toContainText('a light meal is fine');
    await shot(phone, 'portal-messages.png');
  });

  await test.step('running late, seen on Today; then checked in with a number', async () => {
    await phone.goto('/my/home');
    await expect(phone.getByRole('main').getByText(/General check|Consultation|QA Care Day/).first()).toBeVisible();
    await shot(phone, 'portal-home.png');
    await phone.goto('/my');
    await phone.getByRole('button', { name: 'Running late' }).click();
    await phone.getByRole('button', { name: '10 min' }).click();
    await expect(phone.getByText('about 10 minutes late')).toBeVisible();
    await shot(phone, 'portal-late.png');
    await page.goto(`/clinic/${C.slug}/today`);
    await expect(page.getByText(/10 min late/)).toBeVisible();
    await shot(page, 'today.png');
    await page.getByRole('button', { name: 'Waiting-room screens' }).click();
    const link = await page.getByRole('link', { name: 'Open the screen: All practitioners' }).getAttribute('href');
    await shot(page, 'queue-dialog.png');
    await page.getByRole('button', { name: 'Close', exact: true }).last().click();
    expect((await page.request.post(at(`/appointments/${apptId}/status`), { headers: HEADERS, data: { action: 'check_in' } })).ok()).toBe(true);
    // The TV has no one signed in on it: a number, never a name.
    const tv = await (await browser.newContext({ baseURL: E2E.webUrl, viewport: { width: 1920, height: 1080 } })).newPage();
    await tv.goto(link);
    await expect(tv.locator('.qs-next')).toHaveText('1');
    await expect(tv.locator('body')).not.toContainText('Priya');
    await shot(tv, 'queue-tv.png');
    await tv.context().close();
    await phone.reload();
    await expect(phone.locator('.vd-token')).toContainText('You’re next');
    await shot(phone, 'portal-token.png');
  });

  await test.step('a prescription: allergy warning, a set, the printed copy', async () => {
    await q(`UPDATE clinic_patients SET alerts = '[{"id":"a1","kind":"allergy","text":"Amoxicillin"}]' WHERE patient_id = $1`, [patientId]);
    await page.goto(`/clinic/${C.slug}/visits/${apptId}`);
    await page.getByRole('button', { name: '+ Add medicine' }).click();
    await page.getByLabel('Medicine 1', { exact: true }).fill('Amoxicillin 500');
    await expect(page.getByRole('alert').filter({ hasText: 'Check first' })).toContainText('Amoxicillin');
    await shot(page, 'allergy.png');
    await page.getByLabel('Medicine 1', { exact: true }).fill('Paracetamol');
    await page.getByLabel('Dose 1', { exact: true }).fill('500 mg');
    await page.getByLabel('How often 1', { exact: true }).fill('Twice a day');
    await page.getByLabel('Instructions 1', { exact: true }).fill('After food');
    await page.getByRole('button', { name: 'Save these as a set' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Pain, adult');
    await page.getByRole('button', { name: 'Save set' }).click();
    await page.getByRole('button', { name: 'Remove medicine 1' }).click();
    await page.getByRole('button', { name: 'Pain, adult', exact: true }).click();
    await expect(page.getByLabel('Medicine 1', { exact: true })).toHaveValue('Paracetamol');
    await shot(page, 'prescription.png');
    await page.locator('.rec-card').filter({ hasText: 'Prescription' }).getByRole('button', { name: 'Print' }).click();
    await expect.poll(() => page.evaluate(() => window.printed)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.print-sheet')).toBeVisible();
    await expect(page.locator('.print-sheet')).toContainText('Paracetamol');
    await expect(page.locator('#root')).toBeHidden();
    await shot(page, 'print-prescription.png');
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(page.locator('.print-sheet')).toHaveCount(0);
  });

  await test.step('a certificate, issued and shared', async () => {
    await page.getByRole('button', { name: '+ Write a letter' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Issue', exact: true }).click();
    // The blanks have to be filled in.
    await expect(dialog.locator('.field.invalid')).toHaveCount(1);
    await dialog.getByLabel('Letter', { exact: true }).fill('They are unfit for work for 2 days because of a dental procedure.');
    await dialog.getByLabel('Share with the patient in the portal').check();
    await shot(page, 'letter.png');
    await dialog.getByRole('button', { name: 'Issue', exact: true }).click();
    await expect(page.locator('.letter-list')).toContainText('Shared');
    await phone.goto('/my/bills');
    await phone.getByRole('link', { name: /Medical certificate/ }).click();
    await expect(phone.getByText('unfit for work for 2 days')).toBeVisible();
    await shot(phone, 'portal-letter.png');
  });

  await test.step('the patient sends a report and rates the visit', async () => {
    const before = phone.viewportSize();
    await phone.goto('/my/bills');
    await phone.getByRole('button', { name: 'Send a report' }).click();
    // The page behind is covered edge to edge; the dialog is centred on a computer and sits at the bottom on a tablet or phone.
    for (const [width, height, sheet] of [[1440, 900, false], [820, 1180, true], [390, 844, true]]) {
      await phone.setViewportSize({ width, height });
      await expect.poll(() => phone.locator('.modal-backdrop').boundingBox()).toEqual({ x: 0, y: 0, width, height });
      await expect.poll(async () => { const b = await phone.getByRole('dialog').boundingBox(); return Math.round(height - b.y - b.height) < 1; }).toBe(sheet);
      if (sheet) expect((await phone.getByRole('dialog').boundingBox()).width).toBe(width);
      await shot(phone, `portal-send-${width}.png`);
    }
    await phone.setViewportSize(before);
    await phone.getByLabel('File', { exact: true }).setInputFiles({ name: 'blood_test.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') });
    await expect(phone.getByLabel('What is it?')).toHaveValue('blood test');
    await shot(phone, 'portal-send.png');
    await phone.getByRole('dialog').getByRole('button', { name: 'Send', exact: true }).click();
    await expect(phone.getByText(/was sent to QA Care Day Dental/)).toBeVisible();
    await shot(phone, 'portal-records.png');
    await page.goto(`/clinic/${C.slug}/patients/${patientId}`);
    await page.getByRole('tab', { name: /Documents/ }).click();
    await expect(page.getByText('From the patient')).toBeVisible();
    await shot(page, 'record-documents.png');

    await q(`UPDATE appointments SET status = 'completed', completed_at = now() WHERE id = $1`, [apptId]);
    await phone.goto('/my');
    await phone.getByRole('tab', { name: /Past/ }).click();
    await phone.getByRole('button', { name: /Rate/ }).click();
    await phone.getByRole('dialog').locator('label').filter({ hasText: '4 stars' }).click();
    await phone.getByLabel(/Anything to add/).fill('Kind and on time');
    await shot(phone, 'portal-rate.png');
    await phone.getByRole('dialog').getByRole('button', { name: 'Send', exact: true }).click();
    await expect(phone.getByRole('dialog')).toHaveCount(0);
    // The rating sits on the card without touching the buttons.
    const rated = phone.getByRole('img', { name: 'You gave 4 of 5 stars' });
    await expect(rated).toBeVisible();
    for (const width of [1440, 820, 390]) {
      await phone.setViewportSize({ width, height: 844 });
      // Measured in one go, so the card's fade-in can't come between.
      const [r, again, ask] = await phone.locator('.pt-booking-actions').evaluate((row) => [...row.children].map((el) => el.getBoundingClientRect().toJSON()));
      expect(r.right <= again.left || r.bottom <= again.top).toBe(true);
      expect(again.top).toBe(ask.top);
      await shot(phone, `portal-rated-${width}.png`);
    }
    await phone.setViewportSize(before);
    await page.goto(`/clinic/${C.slug}/feedback`);
    await expect(page.getByText('Kind and on time')).toBeVisible();
    await shot(page, 'feedback.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await noSidewaysScroll(page);
    await shot(page, 'feedback-390.png');
  });
  await phone.context().close();
});
