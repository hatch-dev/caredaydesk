// The in-clinic visit in the browser (V00–V08): from Today's queue through check-in, the consultation, a treatment plan
// accepted in the clinic, procedures signed off, the invoice issued with the deposit deducted, a split payment with a
// UTR, the receipt sent by email, and a reminder to book later.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';

const C = { name: 'QA Visit UI Dental', slug: 'qa-ui-visit', ownerEmail: 'qa-ui-visit-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let svc;
let owner;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async ({ page }) => {
  await removeClinics([C.slug]);
  await signInPage(page, adminSecret);
  owner = await clinicWithOwner(page.request, C);
  svc = await makeBookable(owner);
  await q(`UPDATE clinic_forms SET status = 'ready' WHERE clinic_id = $1`, [owner.clinicId]);
  await page.context().clearCookies();
  expect((await page.request.post(at('/auth/login'), { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(at('/auth/mfa'), { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

test('a visit from the queue to follow-up, in eight steps', async ({ page }) => {
  // Priya is booked for now (scheduled, not arrived) with a 300 deposit paid online.
  const reg = await page.request.post(at('/patients'), {
    headers: HEADERS, data: { firstName: 'Priya', lastName: 'Sharma', dateOfBirth: '1990-04-12', gender: 'Female', mobile: '98450 51001', email: 'priya.visit@example.test' },
  });
  expect(reg.status()).toBe(201);
  const patient = (await reg.json()).patient;
  const walk = await page.request.post(at('/appointments'), { headers: HEADERS, data: { patientId: patient.id, serviceId: svc.withDeposit.id, mode: 'walk_in' } });
  expect(walk.status()).toBe(201);
  const apptId = (await walk.json()).appointments[0].id;
  await q(`UPDATE appointments SET status = 'confirmed', arrived_at = NULL, source = 'desk' WHERE id = $1`, [apptId]);
  await q(`INSERT INTO patient_payments (clinic_id, appointment_id, kind, amount, currency, provider, status, receipt_no, paid_at) VALUES ($1, $2, 'deposit', 300, 'INR', 'test', 'paid', $3, now())`, [
    owner.clinicId, apptId, `DEPUI-${Date.now()}`,
  ]);

  await test.step('the map', async () => {
    await page.goto(`/clinic/${C.slug}`);
    await page.getByRole('link', { name: 'Visit steps map' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('In-clinic visit');
    await expect(page.locator('.visit-map li')).toHaveCount(8);
  });

  await test.step('1 check-in from Today: identity first', async () => {
    await page.getByRole('link', { name: 'Today' }).first().click();
    await page.getByRole('link', { name: 'Open visit: Priya Sharma' }).click();
    await expect(page.getByRole('heading', { name: 'Confirm identity' })).toBeVisible();
    await expect(page.locator('.visit-steps li.open')).toContainText('Check-in');
    await expect(page.getByText(/Deposit · .*300 paid online/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Fill now' }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Check in: mark Arrived' }).click();
    await expect(page.getByText('Confirm the patient’s name, date of birth and mobile')).toBeVisible();
    await page.getByLabel('The patient confirmed their name, date of birth and mobile').check();
    await page.getByLabel(/Note for the practitioner/).fill('Nervous about needles');
    await shot(page, 'v01-check-in.png');
    await page.getByRole('button', { name: 'Check in: mark Arrived' }).click();
    await expect(page.getByRole('status')).toContainText('Priya Sharma is checked in.');
    await expect(page.locator('.visit-steps li.open')).toContainText('Consultation');
  });

  await test.step('2 consultation: vitals checked, diagnosis and a prescription', async () => {
    await page.getByLabel('Chief complaint').fill('Pain lower right');
    await page.getByLabel('BP').fill('12');
    await page.getByLabel('Pulse').fill('72');
    await page.getByLabel('Teeth / area examined').fill('46');
    await page.getByLabel('Findings').fill('Deep caries');
    await page.getByLabel('Clinical notes').fill('Root canal advised.');
    await page.getByLabel('Diagnoses').fill('Dental caries, 46');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('button', { name: '+ Add medicine' }).click();
    await page.getByLabel('Medicine 1', { exact: true }).fill('Amoxicillin');
    await page.getByLabel('Dose 1', { exact: true }).fill('500 mg');
    await page.getByRole('button', { name: 'Next: treatment plan' }).click();
    await expect(page.getByText('Enter as 120/80')).toBeVisible();
    await page.getByLabel('BP').fill('120/80');
    await shot(page, 'v02-consultation.png');
    await page.getByRole('button', { name: 'Next: treatment plan' }).click();
    await expect(page.locator('.visit-steps li.open')).toContainText('Treatment plan');
  });

  await test.step('3 treatment plan: two procedures, accepted in the clinic', async () => {
    await page.getByRole('button', { name: '+ Add procedure' }).click();
    await page.getByLabel('Procedure 1', { exact: true }).selectOption({ label: svc.withDeposit.name });
    await page.getByLabel('Tooth or area 1').fill('46');
    await page.getByLabel('Do today 1').check();
    await page.getByRole('button', { name: '+ Add stage' }).click();
    await page.getByRole('button', { name: '+ Add procedure' }).nth(1).click();
    await page.getByLabel('Procedure 2', { exact: true }).selectOption({ label: svc.plain.name });
    await expect(page.locator('.plan-total')).toContainText('5,000');
    await page.getByRole('button', { name: 'Save plan' }).click();
    await expect(page.getByRole('status')).toContainText('Plan saved.');
    await page.getByRole('button', { name: 'Record acceptance', exact: true }).click();
    await page.getByLabel('Verbal consent').check();
    await page.getByRole('button', { name: /^Record acceptance of/ }).click();
    await expect(page.getByRole('status')).toContainText('Acceptance recorded.');
    await expect(page.locator('#plan-title').locator('..')).toContainText('Accepted');
    await shot(page, 'v03-plan.png');
    await page.getByRole('button', { name: 'Next: procedures' }).click();
    await expect(page.locator('.visit-steps li.open')).toContainText('Procedures');
  });

  await test.step('4 procedures: the planned one is ticked; sign and complete', async () => {
    await expect(page.getByLabel(`Done: ${svc.withDeposit.name}`)).toBeChecked();
    await expect(page.getByLabel(`Done: ${svc.plain.name}`)).not.toBeChecked();
    await page.getByLabel('Consent on file').check();
    await expect(page.getByText(/To billing: 1 item/)).toBeVisible();
    await shot(page, 'v04-procedures.png');
    await page.getByRole('button', { name: 'Sign & complete visit' }).click();
    await expect(page.getByRole('status')).toContainText('Signed. The visit is completed and ready to bill.');
    await expect(page.locator('.visit-head')).toContainText('Completed');
  });

  await test.step('5 invoice: deposit deducted, issued', async () => {
    await expect(page.locator('.invoice-totals')).toContainText(/Deposit paid.*300/);
    await expect(page.locator('.invoice-totals')).toContainText(/To collect.*4,200/);
    await shot(page, 'v05-invoice.png');
    await page.getByRole('button', { name: 'Issue invoice and take payment' }).click();
    await expect(page.getByRole('status')).toContainText(/Invoice QA-0001 issued\./);
    await expect(page.locator('.visit-steps li.open')).toContainText('Payment');
  });

  await test.step('6 payment: cash and UPI (UTR needed)', async () => {
    await page.getByLabel('Amount 1').fill('1000');
    await page.getByRole('button', { name: '+ Add another method' }).click();
    await expect(page.getByLabel('Amount 2')).toHaveValue('3200');
    await page.getByRole('button', { name: /^Record / }).click();
    await expect(page.getByText('Enter the UTR')).toBeVisible();
    await page.getByLabel('UTR 2').fill('UTR998877');
    await shot(page, 'v06-payment.png');
    await page.getByRole('button', { name: /^Record / }).click();
    await expect(page.getByRole('status')).toContainText(/Payment recorded\. Receipt RCP-\d{4}-0001\./);
  });

  await test.step('7 receipt: lists the deposit too; sent by email', async () => {
    const receipt = page.locator('.receipt-card');
    await expect(receipt).toContainText('Deposit (online)');
    await expect(receipt).toContainText('UTR998877');
    await expect(receipt).toContainText(/Balance due.*0/);
    await page.getByRole('button', { name: 'Send by email' }).click();
    await expect(page.getByText('Sent to priya.visit@example.test.')).toBeVisible();
    await shot(page, 'v07-receipt.png');
    await page.getByRole('button', { name: 'Next: follow-up' }).click();
    await expect(page.locator('.visit-steps li.open')).toContainText('Follow-up');
  });

  await test.step('8 follow-up: remind to book later, close', async () => {
    await expect(page.getByText(`Next in the treatment plan: ${svc.plain.name}`)).toBeVisible();
    await expect(page.getByLabel('Remind to book later')).toBeChecked();
    await page.getByRole('button', { name: 'Save and close visit' }).click();
    await expect(page.getByRole('status')).toContainText('The visit is closed.');
    await expect(page.locator('.visit-steps li.done')).toHaveCount(8);
    await shot(page, 'v08-follow-up.png');
  });
});
