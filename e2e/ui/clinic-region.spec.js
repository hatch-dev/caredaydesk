// Create clinic, step 2: regional settings are worked out from the clinic's address, not typed in.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { E2E } from '../support/env.js';

const NAME = 'QA Region Clinic';
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const STEP_1 = {
  displayName: NAME, specialties: ['dental'], primarySpecialty: 'dental', email: 'frontdesk@example.test',
  addressLine: '1 Test Road',
};
let secret;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret } = await enrollAdmin());
});

test.beforeEach(async ({ apiServer, page }) => {
  await apiServer.restart();
  await resetAuthState();
  await q("DELETE FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]);
  await signInPage(page, secret);
});
test.afterAll(() => q("DELETE FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]));

/** Saves step 1 through the API with the given address, then opens step 2. */
async function openStep2(page, address) {
  const res = await page.request.post('/api/drafts', { headers: HEADERS, data: { ...STEP_1, ...address } });
  expect(res.status(), await res.text()).toBe(201);
  const { draft } = await res.json();
  await page.goto(`/clinics/new/${draft.id}/2`);
  await expect(page.locator('.region-strip')).toBeVisible();
  return draft.id;
}
const strip = (page, term) => page.locator('.region-strip div', { has: page.locator('dt', { hasText: term }) }).locator('dd');

test('an Indian clinic: everything is set from the country, nothing to fill in', async ({ page }) => {
  await openStep2(page, { country: 'IN', phone: '+91 80 4123 4510', stateCode: 'KA', city: 'Bengaluru', postalCode: '560038' });

  await test.step("no domain while running locally: the workspace address is the clinic app's", async () => {
    const local = new URL(E2E.webUrl).host;
    await expect(page.locator('.field:has(#slug) .input-before')).toHaveText(`${local}/clinic/`);
    await expect(page.locator('.field:has(#slug) .input-suffix span')).toHaveCount(1);
    await expect(page.locator('#slug')).toHaveValue('qa-region-clinic');
    const links = page.locator('.workspace-links');
    await expect(links.locator('.field-ok')).toHaveText('Available');
    await expect(links).toContainText('They start working once the clinic is created in the last step.');
    await expect(links.locator('dt')).toHaveText(['Staff sign-in', 'Booking page']);
    await expect(links.locator('.workspace-url')).toHaveText([`${local}/clinic/qa-region-clinic`, `${local}/clinic/qa-region-clinic/book`]);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await links.getByRole('button', { name: 'Copy link' }).first().click();
    await expect(links.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText()), 'the full staff sign-in link').toBe(`${E2E.webUrl}/clinic/qa-region-clinic`);
    const shot = test.info().outputPath('workspace-local.png');
    await page.locator('section:has(#slug)').screenshot({ path: shot });
    await test.info().attach('workspace address (local)', { path: shot, contentType: 'image/png' });
  });

  await expect(strip(page, 'Country')).toHaveText('India');
  await expect(strip(page, 'Country').locator('img.flag')).toBeVisible();
  await expect(strip(page, 'Currency')).toHaveText('INR (₹)');
  await expect(strip(page, 'Time zone')).toHaveText('Asia/Kolkata');
  await expect(page.locator('.region-strip dt'), 'country, currency, time zone, data region and date format are shown').toHaveText(['Country', 'Currency', 'Time zone', 'Data region', 'Date format']);
  for (const gone of ['Set automatically from the country', 'Data stored in', 'Nothing to fill in here', "can't be changed after creation"]) {
    await expect(page.getByText(gone), gone).toHaveCount(0);
  }
  await expect(page.locator('#timezone'), 'one time zone: nothing to choose').toHaveCount(0);
  await expect(page.locator('select#country, select#dataRegion, select#currency, select#language, select#dateFormat')).toHaveCount(0);

  // Tax follows the country: GST with a GSTIN.
  await expect(page.locator('.section-head .badge')).toHaveText(['Tax type: GST']);
  await expect(page.getByText('from the country')).toHaveCount(0);
  await expect(page.locator('#taxId'), 'the number is asked for only when registered').toHaveCount(0);
  await page.getByLabel('Registered for GST').check();
  const taxId = page.locator('#taxId');
  await expect(page.locator('label[for="taxId"]')).toContainText('GSTIN');
  await expect(taxId).toHaveAttribute('placeholder', 'e.g. 29ABCDE1234F1Z5');
  await taxId.fill('29abcde1234');
  await expect(page.locator('.field:has(#taxId) .field-warn')).toHaveText("Doesn't match the GSTIN format, e.g. 29ABCDE1234F1Z5");
  await taxId.fill('29abcde1234f1z5');
  await expect(taxId, 'typed in capitals').toHaveValue('29ABCDE1234F1Z5');
  await expect(page.locator('.field:has(#taxId) .field-ok')).toHaveText('Valid format');
  await page.locator('#invoicePrefix').fill('SD-INV-');
  await expect(page.locator('.field:has(#invoicePrefix) .hint')).toHaveText('Example: SD-INV-0001');
  const taxShot = test.info().outputPath('tax-india.png');
  await page.locator('section:has(#taxId)').screenshot({ path: taxShot });
  await test.info().attach('tax (India)', { path: taxShot, contentType: 'image/png' });
  const file = test.info().outputPath('region-india.png');
  await page.locator('section.regional').screenshot({ path: file });
  await test.info().attach('regional settings (India)', { path: file, contentType: 'image/png' });

  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/3$/);
  const [draft] = await q("SELECT data FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]);
  expect(draft.data.workspace).toMatchObject({
    country: 'IN', currency: 'INR', timezone: 'Asia/Kolkata', dataRegion: 'in-mumbai', taxRegistered: true, taxId: '29ABCDE1234F1Z5', taxName: 'GST',
  });
});

test('a clinic in New York: the time zone is suggested from the state and can be changed', async ({ page }) => {
  await openStep2(page, { country: 'US', phone: '+1 212 555 0100', stateCode: 'NY', city: 'New York', postalCode: '10001' });
  await expect(strip(page, 'Currency')).toHaveText('USD ($)');
  const zone = page.locator('#timezone');
  await expect(zone).toHaveValue('America/New_York');
  await expect(page.locator('.field:has(#timezone) .hint')).toHaveText("Suggested from the clinic's state, New York.");
  await expect(page.getByText('Tax type: Sales tax', { exact: true })).toBeVisible();
  await page.getByLabel('Registered for Sales tax').check();
  await expect(page.locator('label[for="taxId"]')).toContainText('EIN');
  await page.getByLabel('Not registered').check();
  await expect(page.locator('#taxId')).toHaveCount(0);
  const file = test.info().outputPath('region-us.png');
  await page.locator('section.regional').screenshot({ path: file });
  await test.info().attach('regional settings (US)', { path: file, contentType: 'image/png' });

  await zone.selectOption('America/Chicago');
  await expect(strip(page, 'Time zone')).toHaveText('America/Chicago');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/3$/);
  const [draft] = await q("SELECT data FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]);
  expect(draft.data.workspace).toMatchObject({ country: 'US', currency: 'USD', timezone: 'America/Chicago' });
});

test('a clinic in Kenya: Kenyan settings, and Back returns to the address', async ({ page }) => {
  await openStep2(page, { country: 'KE', phone: '+254 20 123 4567', stateCode: '30', city: 'Nairobi', postalCode: '00100' });
  await expect(strip(page, 'Currency')).toHaveText(/^KES/);
  await expect(strip(page, 'Time zone')).toHaveText('Africa/Nairobi');
  await page.getByLabel('Registered for VAT').check();
  await expect(page.locator('label[for="taxId"]')).toContainText('KRA PIN');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/\/1$/);
  await expect(page.locator('#country')).toHaveAttribute('data-value', 'KE');
});

test('a clinic in Hong Kong: no sales tax, so nothing to register', async ({ page }) => {
  const states = await (await page.request.get('/api/geo/HK/states')).json();
  await openStep2(page, { country: 'HK', phone: '+852 2123 4567', stateCode: states.states[0].code, city: 'Central' });
  await expect(strip(page, 'Currency')).toHaveText(/^HKD/);
  await expect(page.getByText('No sales tax in Hong Kong')).toBeVisible();
  await expect(page.getByText('Hong Kong has no VAT, GST or sales tax')).toBeVisible();
  await expect(page.locator('input[name="taxRegistered"]')).toHaveCount(0);
  await expect(page.locator('#taxId')).toHaveCount(0);
  await expect(page.locator('#invoicePrefix'), 'invoice numbering still applies').toBeVisible();
});

test('moving the clinic to another country clears the old tax number', async ({ page }) => {
  const draftId = await openStep2(page, { country: 'IN', phone: '+91 80 4123 4510', stateCode: 'KA', city: 'Bengaluru', postalCode: '560038' });
  await page.getByLabel('Registered for GST').check();
  await page.locator('#taxId').fill('29ABCDE1234F1Z5');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/3$/);

  // The address moves to Ireland after step 2 was saved.
  const res = await page.request.put(`/api/drafts/${draftId}/steps/1`, {
    headers: HEADERS,
    data: { ...STEP_1, country: 'IE', phone: '+353 1 234 5678', stateCode: 'D', city: 'Dublin', postalCode: 'D02 X285' },
  });
  expect(res.status(), await res.text()).toBe(200);
  await page.goto(`/clinics/new/${draftId}/2`);
  await expect(page.locator('.region-strip')).toContainText('Ireland');
  await expect(page.getByText('Tax type: VAT', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Not registered')).toBeChecked();
  await page.getByLabel('Registered for VAT').check();
  await expect(page.locator('#taxId'), 'the Indian GSTIN is gone').toHaveValue('');
});
