// Create clinic, step 3: only the Free plan is offered; there is no subscription section or modules step any more.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';

const NAME = 'QA Plan Clinic';
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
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

test('only the Free plan is offered, and no subscription details are asked for', async ({ page }) => {
  const step1 = await page.request.post('/api/drafts', {
    headers: HEADERS,
    data: {
      displayName: NAME, specialties: ['dental'], primarySpecialty: 'dental', email: 'frontdesk@example.test', addressLine: '1 Test Road',
      country: 'IN', phone: '+91 80 4123 4510', stateCode: 'KA', city: 'Bengaluru', postalCode: '560038',
    },
  });
  const { draft } = await step1.json();
  const step2 = await page.request.put(`/api/drafts/${draft.id}/steps/2`, { headers: HEADERS, data: { slug: 'qa-plan-clinic', taxRegistered: false } });
  expect(step2.status(), await step2.text()).toBe(200);
  await page.goto(`/clinics/new/${draft.id}/3`);

  const cards = page.locator('.plan-card');
  await expect(cards.locator('.pname')).toHaveText(['Free']);
  await expect(cards.first().locator('.price')).toHaveText('Free');
  await expect(cards.first(), 'chosen already').toHaveClass(/\bon\b/);
  await expect(page.getByText('New clinics start on the Free plan')).toBeVisible();
  for (const gone of ['Subscription', 'Practitioner seats', 'Billing cycle', 'Trial', 'Start date', 'Pilot / discount code', 'First charge']) {
    await expect(page.getByText(gone, { exact: true }), gone).toHaveCount(0);
  }
  await expect(page.locator('#seats, #billingCycle, #trialDays, #startDate, #discountCode')).toHaveCount(0);

  const file = test.info().outputPath('plans.png');
  await page.screenshot({ path: file });
  await test.info().attach('plans', { path: file, contentType: 'image/png' });

  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/4$/);
  const [row] = await q("SELECT data FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]);
  expect(row.data.plan).toEqual({ planCode: 'free', seats: 2, billingCycle: 'monthly', trialDays: 0 });
  await expect(page.locator('.sofar')).toContainText('Free · 2 practitioners');

  // No "Modules & limits" step: the plan leads straight to the owner, and the modules follow the plan.
  await expect(page.getByRole('heading', { level: 1, name: 'Owner account' })).toBeVisible();
  await expect(page.locator('.stepper-count')).toHaveText('Step 4 of 5');
  await expect(page.locator('.stepper')).not.toContainText('Modules');
  await expect(page.locator('.stepper'), 'no starter setup step').not.toContainText('Starter setup');
  await expect(page.locator('.sofar')).not.toContainText('Starter setup');
  await expect(page.getByText('Billing contact'), 'the owner is always the billing contact; not asked').toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Two-factor sign-in required (owners and managers)' })).toBeChecked();
  await expect(page.locator('.check-cards'), 'a plain line, not a card').toHaveCount(0);
  for (const gone of ['More admins', 'Add person', 'Invite and support access', "Don't send yet"]) {
    await expect(page.getByText(gone), gone).toHaveCount(0);
  }
  await expect(page.locator('.step-note')).toHaveText(/The owner gets an invite email and SMS as soon as the workspace is created\. They add their own team \(managers, reception, practitioners, nurses\) later from Staff & roles \(A03\)\./);
  // Practitioner types come only from the specialties offered (dental here).
  await expect(page.locator('#practitionerType option')).toHaveText(['No', /^Yes · /]);
  const owner = test.info().outputPath('owner.png');
  await page.screenshot({ path: owner, fullPage: true });
  await expect(page.locator('.sofar'), 'modules follow the plan; not listed').not.toContainText('Modules');

  // The mobile has the flag and code of the clinic's country (India) in front, and it can be changed.
  const code = page.getByRole('button', { name: 'Country code' });
  await expect(code).toHaveAttribute('data-value', 'IN');
  await expect(code).toHaveText('+91');
  await expect(code.locator('img.flag')).toHaveAttribute('src', /in\.svg/);
  await page.getByLabel('Full name').fill('Dr. QA Owner');
  await page.getByLabel('Work email').fill('qa-plan-owner@example.test');
  await code.click();
  await page.getByRole('combobox', { name: 'Search country or code' }).fill('+971');
  await page.getByRole('listbox', { name: 'Countries' }).getByRole('option', { name: /United Arab Emirates/ }).click();
  await expect(code).toHaveText('+971');
  await expect(code.locator('img.flag')).toHaveAttribute('src', /ae\.svg/);
  await page.getByLabel('Mobile').fill('50 123 4567');
  const mobileBox = test.info().outputPath('owner-mobile.png');
  await page.locator('.form-section').first().screenshot({ path: mobileBox });
  await page.getByRole('button', { name: 'Save and review' }).click();
  await expect(page).toHaveURL(/\/5$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Review & create' }), 'the owner step leads straight to review').toBeVisible();
  const [saved] = await q("SELECT data FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]);
  expect(saved.data.owner).toMatchObject({ mobile: '+971 50 123 4567', mobileCountry: 'AE' });

  // Review: the summary only. No modules line, no checks list, no confirmation boxes; Create is ready straight away.
  const summary = page.locator('.review-table');
  await expect(summary.locator('td:first-child')).toHaveText(['Clinic', 'Workspace', 'Region', 'Plan', 'Owner']);
  for (const gone of ['Checks', 'Confirm', 'Terms accepted', 'Pilot clinic', 'Workspace name available']) {
    await expect(page.getByText(gone, { exact: true }), gone).toHaveCount(0);
  }
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create clinic workspace' })).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('review.png'), fullPage: true });

  // A failed check shows up as one alert with a link to fix it, and blocks creating.
  await q(`UPDATE clinic_drafts SET data = jsonb_set(data, '{plan,planCode}', '"clinic"') WHERE data->'details'->>'displayName' = $1`, [NAME]);
  await page.reload();
  const problems = page.locator('.review-problems');
  await expect(problems).toContainText('The Clinic plan is no longer offered: choose a plan');
  await expect(problems.getByRole('link', { name: 'Fix in step 3' })).toHaveAttribute('href', /\/3$/);
  await expect(page.getByRole('button', { name: 'Create clinic workspace' })).toBeDisabled();
  await q(`UPDATE clinic_drafts SET data = jsonb_set(data, '{plan,planCode}', '"free"') WHERE data->'details'->>'displayName' = $1`, [NAME]);
  await page.reload();
  await expect(page.locator('.review-problems')).toHaveCount(0);

  // Reopened, the code and the number are shown apart again.
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/\/4$/);
  await expect(page.getByRole('button', { name: 'Country code' })).toHaveText('+971');
  await expect(page.getByLabel('Mobile')).toHaveValue('50 123 4567');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/\/3$/);
});
