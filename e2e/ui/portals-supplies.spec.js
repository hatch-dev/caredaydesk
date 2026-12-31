// The Pharmacy and Finance portals in the browser: medicines and batches, a prescription signed and dispensed, a
// purchase order approved and received, an expense approved, and the finance summary.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, removeClinics } from '../support/clinic.js';
import { makeBookable, removePatients } from '../support/portal.js';
import { HEADERS, fitsAt, menu, shot, signInAs, staffPages } from '../support/roles.js';

const C = { name: 'QA Supplies Portal', slug: 'qa-ui-supplies', ownerEmail: 'qa-ui-supplies-owner@example.test' };
const MOBILE = '+91 98450 41102';
const at = (path) => `/api/clinic/${C.slug}${path}`;
const url = (path) => `/clinic/${C.slug}/${path}`;
const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test.use({ actionTimeout: 15_000 });
test.beforeAll(async ({ apiServer }) => { await apiServer.restart(); await resetAuthState(); });
test.afterAll(async () => { await removeClinics([C.slug]); await removePatients([MOBILE]); });

test('medicines, dispensing, ordering, expenses and the finance summary', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const { secret } = await enrollAdmin();
  await signInPage(page, secret);
  const c = await clinicWithOwner(page.request, C);
  const svc = await makeBookable(c);
  await page.context().clearCookies();
  await signInAs(page, C.slug, { email: C.ownerEmail, password: OWNER_PASSWORD, secret: c.secret, id: c.ownerId });
  const { pharmacy, finance } = await staffPages(browser, page, { slug: C.slug, clinicId: c.clinicId }, ['pharmacy', 'finance']);

  await test.step('the pharmacy adds a medicine and its stock', async () => {
    await pharmacy.goto(url(''));
    // The first page of the run: the development server may still be compiling it.
    await expect(pharmacy.getByRole('region', { name: 'Your overview' })).toContainText('To dispense', { timeout: 30_000 });
    expect(await menu(pharmacy)).toEqual(['Dashboard', 'Tasks', 'HR', 'Prescriptions', 'Stock', 'Purchase orders', 'Suppliers', 'Expenses']);
    await shot(pharmacy, 'pharmacy-dashboard.png');
    await pharmacy.getByRole('link', { name: 'Stock', exact: true }).click();
    await pharmacy.getByRole('button', { name: 'Add medicine' }).click();
    const form = pharmacy.getByRole('dialog', { name: 'Add a medicine' });
    await form.getByLabel('Name and strength').fill('Amoxicillin 500 mg');
    await form.getByLabel(/^Price for one/).fill('10');
    await form.getByLabel(/^Reorder at/).fill('20');
    await form.getByRole('button', { name: 'Save medicine' }).click();
    const stock = pharmacy.getByRole('dialog', { name: 'Add stock of Amoxicillin 500 mg' });
    await stock.getByLabel('Batch number').fill('A1');
    await stock.getByLabel(/^Expires/).fill(inDays(30));
    await stock.getByLabel(/^How many/).fill('8');
    await stock.getByRole('button', { name: 'Add stock' }).click();
    await expect(pharmacy.getByRole('status')).toContainText('Added to stock.');
    await pharmacy.getByRole('button', { name: 'Add stock' }).click();
    await stock.getByLabel('Batch number').fill('B2');
    await stock.getByLabel(/^Expires/).fill(inDays(300));
    await stock.getByLabel(/^How many/).fill('10');
    await stock.getByRole('button', { name: 'Add stock' }).click();
    await expect(pharmacy.getByRole('region', { name: 'In stock' })).toContainText('18');
    await shot(pharmacy, 'medicine.png');
    await fitsAt(pharmacy);
    await pharmacy.goto(url('stock?show=low'));
    await expect(pharmacy.locator('tbody tr')).toContainText(['Amoxicillin 500 mg']);
    await shot(pharmacy, 'stock.png');
    await fitsAt(pharmacy);
  });

  const handOut = pharmacy.getByRole('textbox', { name: 'Hand out' });
  let visit;
  await test.step('the practitioner picks it from the list, with the quantity, and signs', async () => {
    const patient = (await (await page.request.post(at('/patients'), { headers: HEADERS, data: { firstName: 'Ravi', lastName: 'Menon', dateOfBirth: '1979-06-01', gender: 'Male', mobile: '98450 41102', email: 'p9845041102@example.test', alerts: [{ kind: 'allergy', text: 'Penicillin' }, { kind: 'allergy', text: 'Latex' }, { kind: 'condition', text: 'Asthma' }] } })).json()).patient;
    visit = (await (await page.request.post(at('/appointments'), { headers: HEADERS, data: { patientId: patient.id, serviceId: svc.plain.id, mode: 'walk_in' } })).json()).appointments[0].id;
    await page.request.post(at(`/visits/${visit}/check-in`), { headers: HEADERS, data: { identityConfirmed: true } });
    await page.goto(url(`visits/${visit}/2`));
    await page.getByLabel('Chief complaint').fill('Sore throat');
    await page.getByRole('button', { name: '+ Add medicine' }).click();
    await page.getByLabel('Medicine 1', { exact: true }).pressSequentially('amox');
    await page.getByRole('option', { name: /Amoxicillin 500 mg/ }).click();
    await page.getByLabel('Dose 1', { exact: true }).fill('1 tablet');
    await page.getByLabel('How to take 1').selectOption('By mouth');
    await page.getByLabel('Quantity 1').fill('15');
    await page.getByLabel('Instructions 1').fill('After food');
    await shot(page, 'visit-prescription.png');
    await page.getByRole('button', { name: 'Sign note' }).click();
    await expect(page.getByRole('region', { name: 'Prescription in force' })).toContainText('RX-0001');
  });

  await test.step('a change after signing replaces it, with a reason', async () => {
    await page.getByRole('region', { name: 'Prescription in force' }).getByRole('button', { name: 'Change' }).click();
    const form = page.getByRole('dialog', { name: 'Change the prescription' });
    await expect(form.getByLabel('Quantity 1')).toHaveValue('15');
    await form.getByLabel('Quantity 1').fill('10');
    await form.getByRole('button', { name: 'Sign prescription' }).click();
    await expect(form).toContainText('Say why it changes');
    await form.getByLabel('Why is it changed?').fill('Shorter course');
    await shot(page, 'prescription-change.png');
    await form.getByRole('button', { name: 'Sign prescription' }).click();
    const card = page.getByRole('region', { name: 'Prescription in force' });
    await expect(card).toContainText('RX-0002');
    await expect(card).toContainText('Replaced');
    await fitsAt(page);
  });

  await test.step('the pharmacy hands it out, the first to expire first', async () => {
    await pharmacy.goto(url('prescriptions'));
    await expect(pharmacy.locator('tbody tr')).toHaveCount(1);
    await pharmacy.getByRole('link', { name: 'RX-0002' }).click();
    // Whoever hands out medicine must see the allergies on the record; a condition alone is not an allergy.
    const warning = pharmacy.locator('p.alert').first();
    await expect(warning).toHaveText('Allergies: Penicillin, Latex. Condition: Asthma.');
    await expect(warning).toHaveClass(/error/);
    await shot(pharmacy, 'rx-allergies.png');
    const setAlerts = (alerts) => q('UPDATE clinic_patients SET alerts = $2 WHERE clinic_id = $1', [c.clinicId, JSON.stringify(alerts)]);
    await setAlerts([{ id: 'a1', kind: 'condition', text: 'Asthma' }]);
    await pharmacy.reload();
    await expect(warning).toHaveText('No allergies recorded. Condition: Asthma.');
    await setAlerts([]);
    await pharmacy.reload();
    await expect(warning).toHaveText('No allergies recorded.');
    // The medicine an allergy names is marked, by its name or its generic name, and the mark goes when another is given.
    const row = pharmacy.locator('.op-disp');
    const mark = row.getByRole('alert');
    await expect(row).toHaveCount(1);
    await expect(mark).toHaveCount(0);
    await setAlerts([{ id: 'a1', kind: 'allergy', text: 'Latex' }, { id: 'a2', kind: 'allergy', text: 'Amoxicillin' }]);
    await pharmacy.reload();
    await expect(mark).toHaveText('Check first. The record says: Allergy: Amoxicillin');
    await shot(pharmacy, 'rx-clash.png');
    await fitsAt(pharmacy);
    await q("INSERT INTO medicines (clinic_id, name, generic_name) VALUES ($1, 'Brandix 200', 'Cefixime')", [c.clinicId]);
    await pharmacy.getByRole('button', { name: 'Give a different medicine' }).click();
    await pharmacy.getByLabel('Give a different medicine').pressSequentially('brand');
    await pharmacy.getByRole('option', { name: /Brandix 200/ }).click();
    await expect(pharmacy.getByText('Giving Brandix 200')).toBeVisible();
    await expect(mark).toHaveCount(0);
    await setAlerts([{ id: 'a1', kind: 'allergy', text: 'Clavulanate' }]);
    await q("UPDATE medicines SET generic_name = 'Amoxicillin + clavulanate' WHERE clinic_id = $1 AND name = 'Amoxicillin 500 mg'", [c.clinicId]);
    await pharmacy.reload();
    await expect(mark).toHaveText('Check first. The record says: Allergy: Clavulanate');
    await setAlerts([]);
    await q("UPDATE medicines SET generic_name = '' WHERE clinic_id = $1 AND name = 'Amoxicillin 500 mg'", [c.clinicId]);
    await q("DELETE FROM medicines WHERE clinic_id = $1 AND name = 'Brandix 200'", [c.clinicId]);
    await pharmacy.reload();
    await expect(handOut.nth(0)).toHaveValue('8');
    await expect(handOut.nth(1)).toHaveValue('2');
    await handOut.nth(1).fill('1');
    await expect(pharmacy.getByText('Not everything is handed out:')).toBeVisible();
    await pharmacy.getByRole('button', { name: 'Hand out' }).click();
    await expect(pharmacy.getByText('Not everything is handed out: say why')).toBeVisible();
    await pharmacy.getByLabel('Why', { exact: true }).fill('Counting the rest');
    await shot(pharmacy, 'dispense.png');
    await fitsAt(pharmacy);
    await pharmacy.getByRole('button', { name: 'Hand out' }).click();
    await expect(pharmacy.getByRole('status')).toContainText('Partly dispensed.');
    await expect(handOut).toHaveValue('1');
    await pharmacy.getByRole('button', { name: 'Hand out' }).click();
    await expect(pharmacy.getByRole('status')).toContainText('Dispensed.');
    await pharmacy.getByRole('button', { name: 'Take back Amoxicillin 500 mg' }).last().click();
    const back = pharmacy.getByRole('dialog', { name: 'Take back Amoxicillin 500 mg' });
    await back.getByLabel('Reason').fill('Not needed');
    await back.getByLabel(/Put back on the shelf/).check();
    await back.getByRole('button', { name: 'Take back' }).click();
    await expect(pharmacy.getByRole('status')).toContainText('Recorded.');
    await shot(pharmacy, 'dispensed.png');
  });

  await test.step('what is low is ordered from a supplier', async () => {
    await pharmacy.goto(url('suppliers'));
    await pharmacy.getByRole('button', { name: 'Add supplier' }).click();
    await pharmacy.getByRole('button', { name: 'Save supplier' }).click();
    await expect(pharmacy.getByRole('dialog').locator('.field.invalid')).toHaveCount(5); // all but the tax number
    for (const [id, value] of [['name', 'MediSupply'], ['contact', 'Ravi Kumar'], ['phone', '98450 12345'], ['email', 'orders@medisupply.test'], ['address', '12 MG Road, Bengaluru']]) await pharmacy.locator(`#s-${id}`).fill(value);
    await pharmacy.getByRole('button', { name: 'Save supplier' }).click();
    await expect(pharmacy.getByRole('status')).toContainText('MediSupply is saved.');
    await pharmacy.goto(url('purchase-orders/new'));
    await expect(pharmacy.getByLabel('Supplier')).not.toHaveValue('');
    await pharmacy.getByRole('button', { name: 'Add what is low (1)' }).click();
    await pharmacy.getByLabel('Quantity 1').fill('50');
    await pharmacy.getByLabel('Cost 1').fill('4');
    await shot(pharmacy, 'purchase-order-new.png');
    await fitsAt(pharmacy);
    await pharmacy.getByRole('button', { name: 'Send for approval' }).click();
    await expect(pharmacy.getByRole('heading', { level: 1 })).toHaveText('PO-0001');
    await expect(pharmacy.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  });

  await test.step('finance records an expense', async () => {
    await finance.goto(url('expenses'));
    expect(await menu(finance)).toEqual(['Dashboard', 'Tasks', 'HR', 'Invoices', 'Collections', 'Refund approvals', 'Expenses', 'Reports', 'Finance summary']);
    await finance.getByRole('button', { name: 'Add expense' }).click();
    const form = finance.getByRole('dialog', { name: 'Add an expense' });
    await form.getByLabel('Category').selectOption('Rent');
    await form.getByLabel('Paid to').fill('Landlord');
    await form.getByLabel('Amount, with tax').fill('12000');
    await form.getByRole('button', { name: 'Send for approval' }).click();
    await expect(finance.getByRole('status')).toContainText('EXP-0001 is sent for approval.');
    await shot(finance, 'expenses.png');
    await fitsAt(finance);
  });

  await test.step('the owner decides both on one page', async () => {
    await page.goto(url('approvals'));
    await shot(page, 'approvals.png');
    await fitsAt(page);
    await page.getByRole('button', { name: 'Ask about EXP-0001' }).click();
    const ask = page.getByRole('dialog', { name: 'Ask about EXP-0001?' });
    await ask.getByLabel('Your question').fill('For which month?');
    await ask.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Your question is sent.');
    await page.getByRole('button', { name: 'Approve PO-0001' }).click();
    await expect(page.getByText('Nothing waits for you.')).toBeVisible();

    await finance.reload();
    await finance.getByRole('button', { name: 'Answer EXP-0001' }).click();
    const form = finance.getByRole('dialog', { name: 'Edit EXP-0001' });
    await expect(form).toContainText('For which month?');
    await form.getByLabel(/^What for/).fill('December');
    await form.getByRole('button', { name: 'Send for approval' }).click();
    await expect(form).toHaveCount(0);
    await page.reload();
    await page.getByRole('button', { name: 'Approve EXP-0001' }).click();
    await expect(page.getByRole('status')).toContainText('EXP-0001 is approved.');
  });

  await test.step('the delivery goes into stock', async () => {
    await pharmacy.reload();
    await pharmacy.getByLabel('Arrived').fill('30');
    await pharmacy.getByLabel('Batch number').fill('C3');
    await pharmacy.getByLabel('Expires').fill(inDays(400));
    await shot(pharmacy, 'receive.png');
    await pharmacy.setViewportSize({ width: 390, height: 844 });
    await shot(pharmacy, 'receive-phone.png');
    await pharmacy.setViewportSize({ width: 1280, height: 860 });
    await fitsAt(pharmacy);
    await pharmacy.getByRole('button', { name: 'Receive into stock' }).click();
    await expect(pharmacy.getByRole('status')).toContainText('The rest is still to come.');
    await pharmacy.getByRole('button', { name: 'Close without the rest' }).click();
    const ask = pharmacy.getByRole('dialog', { name: 'Close without the rest?' });
    await ask.getByLabel('What isn’t coming').fill('20 not available');
    await ask.getByRole('button', { name: 'Close order' }).click();
    await expect(pharmacy.getByRole('status')).toContainText('Closed.');
    await pharmacy.goto(url('stock'));
    await expect(pharmacy.locator('tbody tr')).toContainText(['39']);
  });

  await test.step('the finance summary counts the approved expense', async () => {
    await finance.goto(url('finance'));
    await expect(finance.getByRole('region', { name: 'Expenses', exact: true })).toContainText('12,000');
    await expect(finance.getByRole('region', { name: 'Expenses by category' })).toContainText('Rent');
    await shot(finance, 'finance.png');
    await fitsAt(finance);
  });
  for (const x of [pharmacy, finance]) await x.context().close();
});
