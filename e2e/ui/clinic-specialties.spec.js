// Create clinic, step 1: the "Specialties offered" dropdown and the primary specialty chosen from it.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';

let secret;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret } = await enrollAdmin());
});

test.beforeEach(async ({ apiServer, page }) => {
  await apiServer.restart();
  await resetAuthState();
  await q("DELETE FROM clinic_drafts WHERE data->'details'->>'displayName' = 'QA Specialty Clinic'");
  await signInPage(page, secret);
  await page.goto('/clinics/new');
});

const specialties = (page) => page.locator('#specialties');
const list = (page) => page.locator('#specialties-list');
const optionsIn = (page) => list(page).locator('label.multi-select-option:not(.multi-select-all)');
const selectAll = (page) => list(page).getByLabel('Select all', { exact: true });
const primary = (page) => page.locator('#primarySpecialty');
const options = (page) => primary(page).locator('option:not([value=""])');

/** Ticks or unticks specialties in the dropdown, then closes it. */
async function pick(page, ...labels) {
  if ((await specialties(page).getAttribute('aria-expanded')) !== 'true') await specialties(page).click();
  for (const label of labels) await list(page).getByLabel(label, { exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(list(page)).toBeHidden();
}

test('all 22 specialties are in one dropdown, with no markers or hint', async ({ page }) => {
  await expect(specialties(page)).toHaveText('Select specialties');
  await expect(list(page)).toBeHidden();
  await expect(page.locator('.chip')).toHaveCount(0);
  await expect(page.getByText('starter services and consent forms')).toHaveCount(0);

  await page.getByText('Specialties offered', { exact: false }).click(); // the label opens it too
  await expect(specialties(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(optionsIn(page)).toHaveCount(22);
  await expect(list(page).locator('label').first(), '"Select all" comes first').toHaveText('Select all');
  await expect(optionsIn(page).first()).toHaveText('General medicine');
  await expect(optionsIn(page).last()).toHaveText('Diagnostics (lab & imaging)');
  await expect(list(page)).not.toContainText('●');

  await list(page).getByLabel('Dentistry', { exact: true }).click();
  await list(page).getByLabel('Cardiology', { exact: true }).click();
  await expect(list(page), 'stays open while ticking').toBeVisible();
  const file = test.info().outputPath('specialties-open.png');
  await list(page).evaluate((el) => { el.scrollTop = 0; el.scrollIntoView({ block: 'center' }); });
  await page.screenshot({ path: file });
  await test.info().attach('specialties open', { path: file, contentType: 'image/png' });

  await page.locator('#displayName').click(); // clicking elsewhere closes it
  await expect(list(page)).toBeHidden();
  await expect(specialties(page)).toContainText('Dentistry, Cardiology');
  await expect(specialties(page).locator('.multi-select-count')).toHaveText('2');
  const closed = test.info().outputPath('specialties-closed.png');
  await page.locator('.field:has(#specialties)').locator('..').screenshot({ path: closed });
  await test.info().attach('specialties closed', { path: closed, contentType: 'image/png' });
});

test('the dropdown works from the keyboard', async ({ page }) => {
  await specialties(page).focus();
  await page.keyboard.press('Enter');
  await expect(list(page)).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(selectAll(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(list(page).getByLabel('General medicine', { exact: true })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(list(page)).toBeHidden();
  await expect(specialties(page)).toBeFocused();
  await expect(specialties(page)).toHaveText('General medicine');
});

test('"Select all" ticks every specialty, and clears them all again', async ({ page }) => {
  await pick(page, 'Dentistry');
  await specialties(page).click();
  await expect(selectAll(page)).not.toBeChecked();
  expect(await selectAll(page).evaluate((el) => el.indeterminate), 'half-ticked when some are chosen').toBe(true);

  await selectAll(page).click();
  await expect(selectAll(page)).toBeChecked();
  await expect(optionsIn(page).locator('input:checked')).toHaveCount(22);
  await expect(specialties(page).locator('.multi-select-count')).toHaveText('22');
  await expect(options(page)).toHaveCount(22);
  await expect(primary(page), 'keeps the primary specialty').toHaveValue('dental');

  await list(page).getByLabel('Cardiology', { exact: true }).click();
  await expect(selectAll(page), 'one unticked: no longer all').not.toBeChecked();
  await selectAll(page).click();
  await expect(selectAll(page)).toBeChecked();

  await selectAll(page).click();
  await expect(optionsIn(page).locator('input:checked')).toHaveCount(0);
  expect(await selectAll(page).evaluate((el) => el.indeterminate)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(specialties(page)).toHaveText('Select specialties');
  await expect(primary(page)).toBeDisabled();
});

test('the primary specialty list follows the selected specialties', async ({ page }) => {
  await test.step('disabled until a specialty is selected', async () => {
    await expect(primary(page)).toBeDisabled();
    await expect(primary(page).locator('option:checked')).toHaveText('Select specialties first');
  });

  await test.step('one specialty: it becomes the primary automatically', async () => {
    await pick(page, 'Dentistry');
    await expect(primary(page)).toBeEnabled();
    await expect(primary(page)).toHaveValue('dental');
    await expect(options(page)).toHaveText(['Dentistry']);
  });

  await test.step('more specialties: only the selected ones can be chosen', async () => {
    await pick(page, 'Cardiology', 'Paediatrics');
    await expect(options(page)).toHaveText(['Dentistry', 'Paediatrics', 'Cardiology']);
    await expect(primary(page), 'keeps the existing choice').toHaveValue('dental');
    await primary(page).selectOption('cardiology');
  });

  await test.step('unticking the primary specialty clears the choice', async () => {
    await pick(page, 'Cardiology');
    await expect(primary(page)).toHaveValue('');
    await expect(options(page)).toHaveText(['Dentistry', 'Paediatrics']);
  });

  await test.step('down to one specialty again: it is picked automatically', async () => {
    await pick(page, 'Paediatrics');
    await expect(primary(page)).toHaveValue('dental');
  });
});

test('saving without a primary specialty shows the error; with one, step 1 saves', async ({ page }) => {
  await page.locator('#displayName').fill('QA Specialty Clinic');
  await pick(page, 'Dentistry', 'Orthopaedics');
  await page.locator('#phone').fill('+91 80 4123 4510');
  await page.locator('#email').fill('frontdesk@example.test');
  await page.locator('#addressLine').fill('12, 80 Feet Road');
  await page.locator('#stateCode').click();
  await page.locator('.search-select.open input[role="combobox"]').fill('Karnataka');
  await page.keyboard.press('Enter');
  await page.locator('#city').click();
  await page.locator('.search-select.open input[role="combobox"]').fill('Bengaluru');
  await page.keyboard.press('Enter');
  await page.locator('#postalCode').fill('560038');

  // Dentistry became primary automatically when it was the only one; clear it to try saving without.
  await expect(primary(page)).toHaveValue('dental');
  await primary(page).selectOption('');
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(page.locator('.field:has(#primarySpecialty) .error')).toHaveText('Choose the primary specialty');

  await primary(page).selectOption('orthopaedics');
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(page).toHaveURL(/\/clinics\/new\/[^/]+\/2$/);
  const [draft] = await q("SELECT data FROM clinic_drafts WHERE data->'details'->>'displayName' = 'QA Specialty Clinic'");
  expect(draft.data.details.primarySpecialty).toBe('orthopaedics');
  expect(draft.data.details.specialties).toEqual(['orthopaedics', 'dental']);
});

test('saving with no specialties shows the error on the dropdown', async ({ page }) => {
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(page.locator('.field:has(#specialties) .error')).toBeVisible();
});

test.describe('phone screen', () => {
  test.use({ viewport: { width: 375, height: 760 }, isMobile: true, hasTouch: true });

  test('the open dropdown fits the screen', async ({ page }) => {
    await specialties(page).click();
    await expect(list(page).getByLabel('AYUSH (Ayurveda, Homeopathy, Unani, Siddha)', { exact: true })).toBeAttached();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
