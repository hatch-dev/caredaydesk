// A02 Clinic setup in the browser: the overview of every section, the clinic profile (name, logo, contact, address)
// and the opening hours with holidays and closures. Staff without the setup permission can look but not change.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';

const C = { name: 'QA Setup Dental', slug: 'qa-ui-setup', ownerEmail: 'qa-ui-setup-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
let adminSecret;
let owner;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async ({ apiServer, page }) => {
  await apiServer.restart();
  await resetAuthState();
  await removeClinics([C.slug]);
  await signInPage(page, adminSecret);
  owner = await clinicWithOwner(page.request, C);
  await page.context().clearCookies();
  const login = await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } });
  expect(login.ok()).toBe(true);
  const mfa = await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } });
  expect(mfa.ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test('the overview, the clinic profile, and hours with holidays', async ({ page }) => {
  const rows = page.locator('.overview-row');
  const side = page.getByRole('navigation', { name: 'Clinic setup' });

  await test.step('the overview: every section, what is done, and the booking page', async () => {
    await page.goto(`/clinic/${C.slug}`);
    await page.getByRole('link', { name: 'Clinic setup' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Clinic setup');
    await expect(page.locator('.clinic-nav a.active')).toHaveText('Clinic setup');
    await expect(side.locator('a.on')).toHaveText('Overview');
    await expect(page.locator('.setup-side-note')).toHaveText('Practitioner hours and leave are on each person in Staff & roles.');
    await expect(page.locator('.overview-head')).toContainText('3 of 8 done');
    await expect(rows.locator('h3')).toHaveText([
      'Clinic profile (done)', 'Hours & holidays (to finish)', 'Rooms & equipment (to finish)', 'Services & prices (done)',
      'Booking rules (done)', 'Tax & invoices (to finish)', 'Payments (to finish)', 'Forms & consent (to finish)',
    ]);
    await expect(rows.first()).toContainText('QA Setup Dental · Bengaluru, India · no logo yet');
    await expect(rows.nth(1).getByRole('link', { name: 'Finish hours & holidays' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Patient booking page is off' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Turn on online booking' })).toBeDisabled();
    await expect(page.locator('.overview-booking')).toContainText(`/clinic/${C.slug}/book`);
    await shot(page, 'setup-overview.png');
  });

  await test.step('the clinic profile: name, logo and contact patients see; the address', async () => {
    await rows.first().getByRole('link', { name: 'Edit clinic profile' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Clinic profile');
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveText('Clinic setup/Clinic profile');
    await expect(page.locator('#country')).toContainText('India');
    await expect(page.locator('#postalCode')).toHaveValue('560038');
    await expect(page.locator('.logo-preview')).toHaveText('QS');

    await page.getByRole('textbox', { name: /^Clinic name/ }).fill('QA Setup Smiles');
    await page.getByLabel('About the clinic').fill('Family dental care since 2012');
    await page.getByRole('textbox', { name: /^Email/ }).fill('');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.field .error')).toHaveText(['Enter a valid email']);
    await page.getByRole('textbox', { name: /^Email/ }).fill('hello@smiles.example');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.setup-save-msg')).toHaveText('Saved: Clinic name, Email, About the clinic.');
    await expect(page.locator('.sidebar .clinic-brand-name'), 'the sidebar follows').toHaveText('QA Setup Smiles');

    await page.getByLabel('Add logo').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.locator('.logo-preview img')).toHaveAttribute('src', /^\/uploads\/logos\/.+\.png$/);
    await expect(page.locator('.sidebar .clinic-brand-mark img')).toBeVisible();
    await page.getByLabel('Change logo').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from('nope') });
    await expect(page.getByRole('alert')).toHaveText('The logo must be a PNG or SVG file.');
    await shot(page, 'setup-profile.png');
  });

  await test.step('hours & holidays: the week, then a closed day and a short day', async () => {
    await side.getByRole('link', { name: 'Hours & holidays' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hours & holidays');
    await page.getByRole('button', { name: 'Save opening hours' }).click();
    await expect(page.locator('.setup-save-msg')).toHaveText(/Saved: Monday/);
    await expect(page.getByText('No holidays coming up.')).toBeVisible();

    const { today } = await (await page.request.get(`/api/clinic/${C.slug}/hours`, { headers: HEADERS })).json();
    await page.getByRole('button', { name: 'Add holiday' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add holiday' });
    await dialog.getByRole('button', { name: 'Add holiday' }).click();
    await expect(dialog.locator('.field .error')).toHaveText(['Choose the date', 'Name the holiday']);
    await dialog.locator('#holiday-date').fill(addDays(today, 6));
    await dialog.getByRole('textbox', { name: /^Name/ }).fill('Clinic event');
    await dialog.getByRole('button', { name: 'Add holiday' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Clinic event added.')).toBeVisible();

    await page.getByRole('button', { name: 'Add holiday' }).click();
    await dialog.locator('#holiday-date').fill(addDays(today, 2));
    await dialog.getByRole('textbox', { name: /^Name/ }).fill('Half day');
    await dialog.getByRole('radio', { name: /Shorter hours/ }).check();
    await dialog.locator('#holiday-from').fill('10:00');
    await dialog.locator('#holiday-to').fill('09:00');
    await dialog.getByRole('button', { name: 'Add holiday' }).click();
    await expect(dialog.locator('.field .error')).toHaveText(['Close after it opens']);
    await dialog.locator('#holiday-to').fill('13:00');
    await dialog.getByRole('button', { name: 'Add holiday' }).click();
    const holidays = page.locator('.holiday-table tbody tr');
    await expect(holidays).toHaveCount(2);
    await expect(holidays.nth(0)).toContainText('Half day10:00 – 13:00');
    await expect(holidays.nth(1)).toContainText('Clinic eventClosed');
    await shot(page, 'setup-hours.png');

    await page.getByRole('button', { name: 'Edit Clinic event' }).click();
    await page.getByRole('dialog', { name: 'Edit holiday' }).getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('dialog', { name: 'Remove Clinic event?' }).getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText('Clinic event removed.')).toBeVisible();
    await expect(holidays).toHaveCount(1);
  });

  await test.step('back on the overview: the hours are done, with the holiday counted', async () => {
    await side.getByRole('link', { name: 'Overview' }).click();
    await expect(page.locator('.overview-head')).toContainText('4 of 8 done');
    await expect(rows.nth(1)).toContainText('Mon–Sat 09:00–13:00, 17:00–20:00 · 1 holiday');
    await expect(rows.first()).toContainText('QA Setup Smiles · Bengaluru, India · logo added');
    await side.getByRole('link', { name: /Booking rules/ }).click();
    await expect(page.getByRole('heading', { name: 'Online booking', exact: true })).toBeVisible();
    await page.getByLabel('Ask for').selectOption('fixed');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Some fields need attention')).toBeVisible();
    await page.getByLabel('Amount').fill('300');
    await page.getByLabel('Free cancel until').selectOption({ label: '12 hours before' });
    await expect(page.locator('.policy-preview')).toContainText('Free cancellation up to 12 hours before. After that, or if you miss the visit, any deposit is kept.');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.success-text')).toHaveText('Saved: Deposit, Free cancel until.');
    await shot(page, 'setup-booking-rules.png');

    await side.getByRole('link', { name: /Tax & invoices/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tax & invoices');
    await expect(page.getByLabel('Tax type')).toHaveValue('GST (India)');
    const rates = page.locator('section[aria-labelledby="rates-title"] tbody tr');
    await expect(rates.locator('td.name')).toHaveText(['Exempt (healthcare)', 'GST 5%', 'GST 18%']);
    await page.getByRole('button', { name: '+ Add rate' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add tax rate' });
    await dialog.getByLabel(/^Name/).fill('GST 12%');
    await dialog.getByLabel(/^Rate/).fill('12');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toContainText('GST 12% saved.');
    await expect(rates.locator('td.name')).toHaveText(['Exempt (healthcare)', 'GST 5%', 'GST 12%', 'GST 18%']);
    await page.getByLabel('Invoice number').fill('QSS-{YYYY}-{0001}');
    await expect(page.getByText(`Next: QSS-${new Date().getFullYear()}-0001`)).toBeVisible();
    await page.getByLabel('Invoice number').fill('QSS-');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Include one running number, like {0001}')).toBeVisible();
    await page.getByLabel('Invoice number').fill('QSS-{YYYY}-{0001}');
    await page.getByLabel('Prices include tax').check();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.success-text')).toHaveText('Saved: Prices include tax, Invoice number.');
    await shot(page, 'setup-tax.png');

    await side.getByRole('link', { name: /Payments/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Payments');
    const gateway = page.locator('.gateway-row');
    await expect(gateway).toContainText('Not connected · cards, UPI, net banking');
    await gateway.getByRole('button', { name: 'Connect' }).click();
    await expect(gateway).toContainText('Connected · cards, UPI, net banking');
    await expect(page.getByLabel('Cash')).toBeChecked();
    await expect(page.getByLabel('Bank transfer')).not.toBeChecked();
    for (const m of ['Cash', 'Card (POS machine)', 'UPI']) await page.getByLabel(m).uncheck();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Choose at least one way to pay at the clinic')).toBeVisible();
    await page.getByLabel('Cash').check();
    await page.getByLabel('Bank transfer').check();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.success-text')).toHaveText('Saved: Bank transfer on, Card (POS machine) off, UPI off.');
    await expect(page.getByText('Currency: INR (from country).')).toBeVisible();
    await shot(page, 'setup-payments.png');

    await side.getByRole('link', { name: /Forms & consent/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forms & consent');
    const forms = page.locator('section[aria-labelledby="forms-title"] tbody tr');
    await expect(forms.locator('td.name')).toHaveText(['General intake form', 'Privacy notice', 'Dental procedure consent']);
    await expect(forms.nth(2)).toContainText('Dentistry');
    await expect(forms.nth(2)).toContainText('Before procedures');
    await expect(forms.nth(2).locator('.badge')).toHaveText('Draft');
    await forms.nth(1).getByRole('link', { name: 'Edit Privacy notice' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy notice');
    await expect(page.getByLabel('What the patient agrees to')).toHaveValue(/^We keep your contact details/);
    await page.getByLabel('Ready').check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status')).toHaveText('Privacy notice: saved.');
    await expect(forms.nth(1).locator('.badge')).toHaveText('Ready');

    await page.getByRole('link', { name: '+ New form' }).click();
    await page.getByLabel(/^Name/).fill('Physio assessment');
    await page.getByLabel('Type', { exact: true }).selectOption('intake');
    await page.getByLabel('When', { exact: true }).selectOption('First session');
    await page.getByLabel('Ready').check();
    await page.getByRole('button', { name: 'Add form' }).click();
    await expect(page.getByText('Add at least one question before marking it ready')).toBeVisible();
    await page.getByRole('button', { name: '+ Add question' }).click();
    await page.getByLabel('Question 1', { exact: true }).fill('Where does it hurt?');
    await page.getByLabel('Answer type for question 1').selectOption('Long answer');
    await shot(page, 'setup-form-edit.png');
    await page.getByRole('button', { name: 'Add form' }).click();
    await expect(page.getByRole('status')).toHaveText('Physio assessment added.');
    await expect(forms.locator('td.name')).toHaveText(['General intake form', 'Physio assessment', 'Privacy notice', 'Dental procedure consent']);
    await shot(page, 'setup-forms.png');
    await page.goto(`/clinic/${C.slug}/setup/schedules`);
    await expect(page, 'the old schedules page goes to Staff & roles').toHaveURL(new RegExp(`/clinic/${C.slug}/staff$`));
  });
});

test('services & prices: the list, the service editor, adding a service and no longer offering it', async ({ page }) => {
  const rows = page.locator('.svc-table tbody tr');
  const notice = page.locator('.svc-saved');

  await test.step('the list: by specialty; a price is optional', async () => {
    await page.goto(`/clinic/${C.slug}/setup`);
    await page.getByRole('link', { name: /services & prices/i }).last().click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Services & prices');
    await expect(page.locator('.svc-table thead th')).toHaveText(['Service', 'Length', 'Price', 'Booking', 'Edit']);
    await expect(rows).toHaveCount(6);
    await expect(page.getByText('6 services, 6 without a price')).toBeVisible();
    await expect(rows.first()).toContainText('No price');
    await expect(rows.first()).toContainText('Online');
  });

  const first = (await rows.first().locator('td.name').textContent()).trim();
  await test.step('the editor: name, length, price and online booking; the rest already filled in', async () => {
    await page.getByRole('link', { name: `Edit ${first}` }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(first);
    await expect(page.locator('.page-head .sub')).toHaveText('Dentistry');
    await expect(page.locator('.breadcrumbs')).toHaveText(`Clinic setup/Services & prices/${first}`);
    await expect(page.getByRole('navigation', { name: 'Clinic setup' }).locator('a.on')).toHaveText('Services & prices');
    const more = page.locator('details.svc-more');
    await expect(more).not.toHaveAttribute('open', '');
    await expect(more.locator('summary')).toHaveText('More options · already filled in, change only if needed');
    await page.getByRole('spinbutton', { name: /^Price/ }).fill('600');
    await page.getByRole('combobox', { name: /^Length/ }).selectOption({ label: '45 min' });
    await page.getByRole('checkbox', { name: /Patients can book this online/ }).uncheck();
    await shot(page, 'setup-service-edit.png');

    await more.locator('summary').click();
    await expect(page.getByRole('group', { name: 'Practitioners' }).getByRole('checkbox')).toHaveCount(1);
    await expect(page.getByRole('group', { name: 'Practitioners' }).getByRole('checkbox').first()).toBeChecked();
    await expect(page.getByText('Everyone in Dentistry by default.')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Room' })).toHaveValue('');
    await page.getByRole('combobox', { name: 'Tax' }).selectOption('GST 18% (18%)');
    await shot(page, 'setup-service-edit-more.png');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Services & prices');
    await expect(notice).toContainText(`${first}: saved length, price, tax, online booking.`);
    const row = rows.filter({ hasText: first });
    await expect(row).toContainText('45 min');
    await expect(row).toContainText('₹600');
    await expect(row).toContainText('Staff only');
    await expect(page.getByText('6 services, 5 without a price')).toBeVisible();
  });

  await test.step('adding a service, then no longer offering it', async () => {
    await page.getByRole('link', { name: 'Add service' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Add service');
    await page.locator('details.svc-more summary').click();
    await expect(page.getByRole('group', { name: /^Practitioners/ }).getByRole('checkbox').first()).toBeChecked();
    await page.getByRole('button', { name: 'Add service' }).click();
    await expect(page.getByText('Enter a name')).toBeVisible();
    await expect(page.getByText('Enter a price'), 'a price is optional').toHaveCount(0);
    await page.getByRole('textbox', { name: /^Name/ }).fill('Night guard fitting');
    await page.getByRole('spinbutton', { name: /^Price/ }).fill('4500');
    await page.getByRole('button', { name: 'Add service' }).click();
    await expect(notice).toContainText('Night guard fitting added.');
    await expect(rows).toHaveCount(7);

    await page.getByRole('link', { name: 'Edit Night guard fitting' }).click();
    await page.getByRole('button', { name: 'Stop offering' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop offering' }).click();
    await expect(notice).toContainText('Night guard fitting is no longer offered.');
    await expect(rows.filter({ hasText: 'Night guard fitting' })).toContainText('Not offered');
    await expect(page.getByRole('searchbox', { name: 'Search services' }), 'no search for a short list').toHaveCount(0);
    await page.reload();
    await expect(notice, 'the message shows once').toHaveCount(0);
    await expect(rows).toHaveCount(7);
    await shot(page, 'setup-services.png');
  });
});

test('staff without the setup permission see the setup but can’t change it', async ({ page }) => {
  await q(`UPDATE clinic_users SET role = 'reception' WHERE id = $1`, [owner.ownerId]);
  try {
    await page.goto(`/clinic/${C.slug}/setup`);
    await expect(page.getByRole('note')).toContainText('can change the clinic setup');
    await expect(page.locator('.overview-row').first().getByRole('link')).toHaveText('View');
    await page.goto(`/clinic/${C.slug}/setup/hours`);
    await expect(page.getByRole('button', { name: 'Add holiday' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save opening hours' })).toHaveCount(0);
    await page.goto(`/clinic/${C.slug}/setup/services`);
    await expect(page.getByRole('link', { name: 'Add service' })).toHaveCount(0);
    await page.getByRole('link', { name: /^Edit / }).first().click();
    await expect(page.getByRole('textbox', { name: /^Name/ })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    await page.goto(`/clinic/${C.slug}/setup/profile`);
    await expect(page.getByRole('textbox', { name: /^Clinic name/ })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  } finally {
    await q(`UPDATE clinic_users SET role = 'owner' WHERE id = $1`, [owner.ownerId]);
  }
});

test.describe('phone screen', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('the setup pages fit without sideways scrolling of the page', async ({ page }) => {
    for (const path of ['setup', 'setup/profile', 'setup/hours', 'setup/rooms', 'setup/services', 'setup/services/new']) {
      await page.goto(`/clinic/${C.slug}/${path}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('.page-head .sub')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), path).toBe(false);
    }
    await shot(page, 'setup-hours-phone.png');
  });
});
