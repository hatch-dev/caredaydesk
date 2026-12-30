// Billing in the browser: the Invoices list, a refund requested and approved with the manager's 2-step code then paid
// out (B03), and the day's collections reconciled and closed (B04).
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';

const C = { name: 'QA Billing UI Dental', slug: 'qa-ui-billing', ownerEmail: 'qa-ui-billing-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let owner;
let svc;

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
  await page.context().clearCookies();
  expect((await page.request.post(at('/auth/login'), { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(at('/auth/mfa'), { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

test('invoices, a refund approved and paid out, and closing the day', async ({ page }) => {
  // A 4500 visit: 300 deposit online, then 1000 cash and 3200 UPI.
  const post = async (path, data, status = 200) => {
    const r = await page.request.post(at(path), { headers: HEADERS, data });
    expect(r.status(), await r.text()).toBe(status);
    return r.json();
  };
  const patient = (await post('/patients', { firstName: 'Kiran', lastName: 'Patel', dateOfBirth: '1985-02-01', gender: 'Male', mobile: '98450 71001', email: 'p9845071001@example.test' }, 201)).patient;
  const id = (await post('/appointments', { patientId: patient.id, serviceId: svc.withDeposit.id, mode: 'walk_in' }, 201)).appointments[0].id;
  await q(`INSERT INTO patient_payments (clinic_id, appointment_id, kind, amount, currency, provider, provider_ref, status, receipt_no, paid_at)
           VALUES ($1, $2, 'deposit', 300, 'INR', 'test', 'pay_ui_1', 'paid', 'DEP-UI-1', now())`, [owner.clinicId, id]);
  await post(`/visits/${id}/check-in`, { identityConfirmed: true });
  await post(`/visits/${id}/sign`, { items: [{ serviceId: svc.withDeposit.id, done: true }] });
  await post(`/visits/${id}/invoice/issue`);
  await post(`/visits/${id}/payments`, { payments: [{ method: 'cash', amount: 1000 }, { method: 'upi', amount: 3200, reference: 'UTR40291187' }] });

  await test.step('the Invoices list', async () => {
    await page.goto(`/clinic/${C.slug}`);
    await page.getByRole('link', { name: 'Invoices' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Invoices');
    await expect(page.locator('.table tbody tr')).toHaveCount(1);
    await expect(page.locator('.table')).toContainText('QA-0001');
    await expect(page.locator('.table')).toContainText('Paid');
    await page.getByRole('button', { name: 'Owing' }).click();
    await expect(page.getByText('Nothing is owed right now.')).toBeVisible();
    await page.getByRole('button', { name: 'All' }).click();
    await shot(page, 'b-invoices.png');
  });

  await test.step('B03: request a cash refund from the invoice', async () => {
    await page.getByRole('link', { name: 'Refund or credit QA-0001' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Credit notes and refunds');
    await expect(page.locator('.picked')).toContainText('QA-0001 · Kiran Patel');
    await page.getByLabel('Payment').selectOption({ label: 'Cash 1000' });
    await page.getByLabel('Amount').fill('100');
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await expect(page.getByText('Choose a reason')).toBeVisible();
    await page.getByLabel('Reason').selectOption('Billing error');
    await page.getByLabel('Note').fill('Charged twice for the X-ray');
    await expect(page.getByLabel('Back through the gateway')).toBeDisabled();
    await page.getByLabel('Cash', { exact: true }).check();
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await expect(page.getByRole('status')).toHaveText('CN-0001 sent for approval.');
    await expect(page.getByText('1 waiting for approval')).toBeVisible();
    await shot(page, 'b03-request.png');
  });

  await test.step('B03: approve with the 2-step code, then pay out with a reference', async () => {
    await page.getByRole('button', { name: 'Approve CN-0001' }).click();
    await page.getByLabel('Your 2-step code').fill('000000');
    await page.getByRole('button', { name: /^Approve ₹100/ }).click();
    await expect(page.getByText("That code didn't work. Codes change every 30 seconds.")).toBeVisible();
    await page.getByLabel('Your 2-step code').fill(await freshClinicCode(owner.secret, owner.ownerId));
    await page.getByRole('button', { name: /^Approve ₹100/ }).click();
    await expect(page.getByRole('status')).toHaveText('CN-0001 approved.');
    await expect(page.getByText('Nothing is waiting.')).toBeVisible();
    await expect(page.locator('.badge').filter({ hasText: 'Approved · to pay out' })).toBeVisible();
    await page.getByRole('button', { name: 'Pay out CN-0001' }).click();
    await page.getByLabel('Receipt number or UTR').fill('RF-0012');
    await page.getByRole('button', { name: /^Paid out/ }).click();
    await expect(page.getByRole('status')).toHaveText('CN-0001 paid out.');
    await expect(page.locator('.badge').filter({ hasText: 'Refunded · recorded offline' })).toBeVisible();
    await expect(page.getByText('Cash · RF-0012')).toBeVisible();
    await shot(page, 'b03-processed.png');
  });

  await test.step('B04: reconcile the desk payments and close the day', async () => {
    await page.getByRole('link', { name: 'Collections' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Daily collections');
    await expect(page.getByRole('region', { name: 'Cash' })).toContainText('₹900');
    await expect(page.getByRole('region', { name: 'UPI' })).toContainText('₹3,200');
    await expect(page.getByRole('region', { name: 'Online (gateway)' })).toContainText('₹300');
    await expect(page.getByRole('button', { name: 'Unreconciled 2' })).toBeVisible();
    await page.getByRole('button', { name: 'Close the day' }).click();
    await page.getByLabel('Cash counted in the drawer').fill('850');
    await page.getByRole('dialog').getByRole('button', { name: 'Close the day' }).click();
    await expect(page.getByRole('dialog')).toContainText('Reconcile or flag the 2 payments recorded offline first.');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await page.getByLabel('Select all').check();
    await page.getByRole('button', { name: 'Mark selected reconciled' }).click();
    await expect(page.getByRole('status')).toHaveText('2 payments marked reconciled.');
    await expect(page.getByRole('region', { name: 'UPI' })).toContainText('1 of 1 matched');
    await page.getByRole('button', { name: 'Close the day' }).click();
    await page.getByLabel('Cash counted in the drawer').fill('850');
    await page.getByRole('dialog').getByRole('button', { name: 'Close the day' }).click();
    await expect(page.getByRole('status')).toHaveText('Day closed. Cash short by ₹50.');
    await expect(page.getByText(/was closed by Dr QA Owner/)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Cash' })).toContainText('Drawer counted ₹850 · ₹50 short');
    await expect(page.getByRole('button', { name: 'Close the day' })).toHaveCount(0);
    await shot(page, 'b04-collections.png');
  });
});
