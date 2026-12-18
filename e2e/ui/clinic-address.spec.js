// Create clinic, step 1: contact details and address for a clinic in any country.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';

const NAME = 'QA Address Clinic';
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
  await page.goto('/clinics/new');
});
test.afterAll(() => q("DELETE FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]));

const country = (page) => page.locator('#country');
const phone = (page) => page.locator('#phone');
const prefix = (page) => page.locator('.field:has(#phone) .input-prefix span');
/** Opens the country picker, searches and picks with Enter. */
async function chooseCountry(page, search, code) {
  await country(page).click();
  await page.getByRole('combobox', { name: 'Search country or code' }).fill(search);
  await page.keyboard.press('Enter');
  await expect(country(page)).toHaveAttribute('data-value', code);
}
const countryList = (page) => page.getByRole('listbox', { name: 'Countries' });
/** Opens a searchable dropdown, searches and picks the first match with Enter. */
async function pick(page, id, search) {
  await page.locator(`#${id}`).click();
  await page.locator('.search-select.open input[role="combobox"]').fill(search);
  await page.keyboard.press('Enter');
}
const label = (page, id) => page.locator(`label[for="${id}"]`);

test('India is chosen by default, with its flag, and every country can be picked', async ({ page }) => {
  await expect(country(page)).toHaveAttribute('data-value', 'IN');
  await expect(country(page)).toHaveText('India');
  await expect(country(page).locator('img.flag')).toHaveAttribute('src', /\/in(-[^/?]*)?\.svg(\?|$)/);
  await expect(prefix(page)).toHaveText('+91');
  await expect(prefix(page).locator('img.flag')).toHaveAttribute('src', /\/in(-[^/?]*)?\.svg(\?|$)/);
  await expect(label(page, 'stateCode')).toContainText('State or union territory');
  await expect(page.locator('#city'), 'city waits for the state').toBeDisabled();
  await expect(page.locator('#city')).toHaveText('Choose the state or union territory first');
  await expect(label(page, 'postalCode')).toContainText('PIN code');
  for (const id of ['phone', 'email', 'addressLine', 'addressLine2', 'postalCode']) {
    const placeholder = (await page.locator(`#${id}`).getAttribute('placeholder')) ?? '';
    expect(placeholder, `#${id} placeholder`).not.toMatch(/Bengaluru|Indiranagar|\.in\b/);
  }

  await country(page).click();
  const options = countryList(page).getByRole('option');
  expect(await options.count()).toBeGreaterThan(240);
  await expect(countryList(page).getByRole('option', { name: /^India/ })).toHaveAttribute('aria-selected', 'true');
  const flags = await page.locator('.search-select-list img.flag').evaluateAll((imgs) => imgs.length);
  expect(flags, 'a flag for every country').toBe(await options.count());
  const file = test.info().outputPath('country-open.png');
  await page.screenshot({ path: file });
  await test.info().attach('country picker', { path: file, contentType: 'image/png' });
});

test('the country picker searches by name, code and dialling code', async ({ page }) => {
  await country(page).click();
  const search = page.getByRole('combobox', { name: 'Search country or code' });
  await expect(search).toBeFocused();
  await search.fill('germ');
  await expect(countryList(page).getByRole('option')).toHaveText([/Germany/]);
  await search.fill('+971');
  await expect(countryList(page).getByRole('option')).toHaveText([/United Arab Emirates/]);
  await search.fill('cote');
  await expect(countryList(page).getByRole('option')).toHaveText([/Côte d'Ivoire/]);
  await search.fill('zzz');
  await expect(page.locator('.search-select-empty')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(country(page), 'Escape keeps the old choice').toHaveAttribute('data-value', 'IN');
  await expect(country(page)).toBeFocused();

  await test.step('arrow keys and Enter', async () => {
    await country(page).click();
    await search.fill('united');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(country(page)).toHaveAttribute('data-value', 'GB'); // United Arab Emirates, then United Kingdom
  });

  await test.step('clicking a country', async () => {
    await country(page).click();
    await search.fill('japan');
    await countryList(page).getByRole('option', { name: /Japan/ }).click();
    await expect(country(page)).toHaveText('Japan');
    await expect(prefix(page)).toHaveText('+81');
  });
});

test('a draft saved before addresses had a country reopens with India', async ({ page }) => {
  await page.locator('#displayName').fill(NAME);
  await page.locator('#specialties').click();
  await page.locator('#specialties-list').getByLabel('Dentistry', { exact: true }).click();
  await page.keyboard.press('Escape');
  await phone(page).fill('80 4123 4510');
  await page.locator('#email').fill('frontdesk@example.test');
  await pick(page, 'stateCode', 'Karnataka');
  await pick(page, 'city', 'Bengaluru');
  await page.locator('#addressLine').fill('12, 80 Feet Road');
  await page.locator('#postalCode').fill('560038');
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(page).toHaveURL(/\/clinics\/new\/[^/]+\/2$/);

  // Make it look like an old draft: no country, the postal code under its old name.
  await q(
    `UPDATE clinic_drafts SET data = jsonb_set(data #- '{details,country}' #- '{details,postalCode}' #- '{details,stateCode}', '{details,pinCode}', '"560038"')
     WHERE data->'details'->>'displayName' = $1`,
    [NAME],
  );
  await page.goto(page.url().replace(/\/2$/, '/1'));
  await expect(country(page)).toHaveAttribute('data-value', 'IN');
  await expect(prefix(page)).toHaveText('+91');
  await expect(phone(page)).toHaveValue('80 4123 4510');
  await expect(page.locator('#postalCode')).toHaveValue('560038');
  await expect(page.locator('#stateCode'), 'state found again by its name').toHaveAttribute('data-value', 'KA');
  await expect(page.locator('#city')).toHaveText('Bengaluru');
});

test('the state and city are chosen from lists that follow the country', async ({ page }) => {
  const state = page.locator('#stateCode');
  const city = page.locator('#city');

  await test.step('states of India, searchable', async () => {
    await state.click();
    const list = page.getByRole('listbox', { name: 'State or union territory' });
    await expect(list.getByRole('option')).toHaveCount(36);
    await page.locator('.search-select.open input[role="combobox"]').fill('karn');
    await expect(list.getByRole('option')).toHaveText(['Karnataka']);
    await page.keyboard.press('Enter');
    await expect(state).toHaveText('Karnataka');
  });

  await test.step('cities of the chosen state', async () => {
    await expect(city).toBeEnabled();
    await city.click();
    const list = page.getByRole('listbox', { name: 'Cities' });
    await expect(list.getByRole('option', { name: 'Bengaluru', exact: true })).toBeVisible();
    await expect(list.getByRole('option', { name: 'Mumbai' }), 'Mumbai is in Maharashtra').toHaveCount(0);
    const file = test.info().outputPath('city-open.png');
    await page.screenshot({ path: file });
    await test.info().attach('city picker', { path: file, contentType: 'image/png' });
    await list.getByRole('option', { name: 'Bengaluru', exact: true }).click();
    await expect(city).toHaveText('Bengaluru');
  });

  await test.step('a town that is not in the list can be typed', async () => {
    await city.click();
    await page.locator('.search-select.open input[role="combobox"]').fill('Kalasa Village');
    await expect(page.getByRole('option', { name: 'Use “Kalasa Village”' })).toBeVisible();
    await page.keyboard.press('Enter'); // the only entry
    await expect(city).toHaveText('Kalasa Village');
  });

  await test.step('changing the state clears the city', async () => {
    await pick(page, 'stateCode', 'Maharashtra');
    await expect(city).toHaveText('Choose the city or town');
    await pick(page, 'city', 'Mumbai');
    await expect(city).toHaveText('Mumbai');
  });

  await test.step('changing the country clears both', async () => {
    await chooseCountry(page, 'United States', 'US');
    await expect(state).toHaveText('Choose the state');
    await expect(city).toBeDisabled();
  });

  await test.step('saving without a state shows the error on it', async () => {
    await page.getByRole('button', { name: /Save and continue/ }).click();
    await expect(page.locator('.field:has(#stateCode) .error')).toHaveText('Choose the state');
  });
});

test('the fields follow the chosen country', async ({ page }) => {
  await test.step('United States: +1, State, ZIP code', async () => {
    await chooseCountry(page, 'United States', 'US');
    await expect(prefix(page)).toHaveText('+1');
    await expect(label(page, 'stateCode')).toContainText('State');
    await expect(label(page, 'postalCode')).toContainText('ZIP code');
  });

  await test.step('switching country changes the country code in front of the number', async () => {
    await phone(page).fill('20 7946 0000');
    await chooseCountry(page, 'United Kingdom', 'GB');
    await expect(prefix(page)).toHaveText('+44');
    await expect(phone(page)).toHaveValue('20 7946 0000');
    await expect(label(page, 'stateCode')).toContainText('County');
    await expect(label(page, 'postalCode')).toContainText('Postcode');
  });

  await test.step('a full number pasted with its own code loses the duplicate code', async () => {
    await phone(page).fill('+33 1 23 45 67 89');
    await chooseCountry(page, 'France', 'FR');
    await expect(phone(page)).toHaveValue('1 23 45 67 89');
  });

  await test.step('UAE: Emirate, and no postal code field', async () => {
    await chooseCountry(page, 'United Arab Emirates', 'AE');
    await expect(label(page, 'stateCode')).toContainText('Emirate');
    await expect(page.locator('#postalCode')).toHaveCount(0);
  });

  await test.step('Singapore: no state field', async () => {
    await chooseCountry(page, 'Singapore', 'SG');
    await expect(page.locator('#state, #stateCode')).toHaveCount(0);
    await expect(page.locator('input#city'), 'no state list, so the city is typed').toBeVisible();
    await expect(label(page, 'postalCode')).toContainText('Postal code');
  });

  await test.step("Kenya: the data's own name, County", async () => {
    await chooseCountry(page, 'Kenya', 'KE');
    await expect(label(page, 'stateCode')).toContainText('County');
  });

  await test.step('mixed kinds of states: the general name', async () => {
    await chooseCountry(page, 'Brazil', 'BR');
    await expect(label(page, 'stateCode')).toContainText('State / province / region');
    await expect(label(page, 'postalCode')).toContainText('Postal code');
  });
});

test('a clinic in the United States saves, with the postal code checked first', async ({ page }) => {
  await page.locator('#displayName').fill(NAME);
  await page.locator('#specialties').click();
  await page.locator('#specialties-list').getByLabel('Dentistry', { exact: true }).click();
  await page.keyboard.press('Escape');
  await chooseCountry(page, 'United States', 'US');
  await phone(page).pressSequentially('415 555 0100');
  await page.locator('#email').fill('frontdesk@example.test');
  await pick(page, 'stateCode', 'California');
  await pick(page, 'city', 'San Francisco');
  await page.locator('#addressLine').fill('1 Market Street');
  await page.locator('#addressLine2').fill('Suite 300');
  await page.locator('#postalCode').fill('560038');

  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(page.locator('.field:has(#postalCode) .error')).toHaveText("That doesn't look like a United States ZIP code, e.g. 94105");

  await page.locator('#postalCode').fill('94105');
  const file = test.info().outputPath('address-us.png');
  await page.locator('section:has(#country)').first().screenshot({ path: file });
  await test.info().attach('address (US)', { path: file, contentType: 'image/png' });
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(page).toHaveURL(/\/clinics\/new\/[^/]+\/2$/);

  const [draft] = await q("SELECT data FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]);
  expect(draft.data.details).toMatchObject({
    country: 'US', phone: '+1 415 555 0100' /* code added in front of the typed number */, city: 'San Francisco', addressLine: '1 Market Street',
    addressLine2: 'Suite 300', stateCode: 'CA', state: 'California', postalCode: '94105',
  });
  expect(draft.data.details).not.toHaveProperty('pinCode');

  await test.step('reopening step 1 shows the code and the number apart again', async () => {
    await page.goto(page.url().replace(/\/2$/, '/1'));
    await expect(country(page)).toHaveAttribute('data-value', 'US');
    await expect(prefix(page)).toHaveText('+1');
    await expect(phone(page)).toHaveValue('415 555 0100');
    await expect(page.locator('#postalCode')).toHaveValue('94105');
    await expect(page.locator('#stateCode')).toHaveText('California');
    await expect(page.locator('#city')).toHaveText('San Francisco');
  });
});

test('the phone number is checked against the chosen country', async ({ page }) => {
  await expect(phone(page), 'an Indian number as the example').toHaveAttribute('placeholder', 'e.g. 81234 56789');
  // No more digits than the country's numbers take: 10 in India, one more after the trunk 0.
  await phone(page).fill('987627471111111');
  await expect(phone(page), 'pasted: cut to 10 digits').toHaveValue('9876274711');
  await phone(page).fill('');
  await phone(page).pressSequentially('98762 74711 11');
  await expect(phone(page), 'typed: digits after the 10th are ignored').toHaveValue('98762 74711');
  await phone(page).fill('080 4123 45109');
  await expect(phone(page), 'with the trunk 0, 11 digits').toHaveValue('080 4123 4510');
  await phone(page).fill('+91 80 4123 4510 99999');
  await expect(phone(page), 'with its own code: at most 15 digits in all').toHaveValue('+91 80 4123 4510 999');

  const error = page.locator('.field:has(#phone) .error');

  await phone(page).fill('98762');
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(error).toHaveText('Too few digits for a phone number in India, e.g. 81234 56789');

  await phone(page).fill('98762 74711');
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(error, 'a 10-digit Indian mobile is fine').toHaveCount(0);

  await chooseCountry(page, 'France', 'FR');
  await phone(page).fill('1 23 45 67 89 00');
  await expect(phone(page), 'France: 9 digits').toHaveValue('1 23 45 67 89');
  await expect(phone(page)).toHaveAttribute('placeholder', 'e.g. 6 12 34 56 78');

  await chooseCountry(page, 'United States', 'US');
  await phone(page).fill('98762 74711');
  await expect(phone(page), 'the example follows the country').toHaveAttribute('placeholder', 'e.g. 201 555 0123');
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(error, 'the same digits are not a US number').toHaveText("That isn't a valid phone number in the United States, e.g. 201 555 0123");
});

test('a clinic in the UAE saves without a postal code', async ({ page }) => {
  await page.locator('#displayName').fill(NAME);
  await page.locator('#specialties').click();
  await page.locator('#specialties-list').getByLabel('Dermatology', { exact: true }).click();
  await page.keyboard.press('Escape');
  await chooseCountry(page, 'United Arab Emirates', 'AE');
  await phone(page).pressSequentially('4 312 3456');
  await page.locator('#email').fill('frontdesk@example.test');
  await pick(page, 'stateCode', 'Dubai');
  await pick(page, 'city', 'Dubai Marina');
  await page.locator('#addressLine').fill('Building 4, Dubai Healthcare City');
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(page).toHaveURL(/\/clinics\/new\/[^/]+\/2$/);
  await expect(page.locator('.region-strip'), 'step 2 follows the address').toContainText('United Arab Emirates');
  await expect(page.locator('.region-strip')).toContainText('AED');
});
