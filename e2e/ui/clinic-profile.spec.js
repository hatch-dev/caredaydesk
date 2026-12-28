// S13 clinic page: everything set in the create-clinic wizard is shown on the Overview tab and can be edited section by
// section. Workspace name, country, currency and data region are shown as locked.
import { test, expect } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { E2E } from '../support/env.js';

// Running locally there is no domain: a clinic's address is the clinic app's plus /clinic/<slug>.
const LOCAL = new URL(E2E.webUrl).host;

const NAME = 'QA Profile UI Clinic';
const SLUG = 'qa-profile-ui';
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
let secret;

async function cleanUp() {
  await q("DELETE FROM clinic_drafts WHERE data->'details'->>'displayName' = $1", [NAME]);
  await q('DELETE FROM clinics WHERE slug = $1', [SLUG]);
}
test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret } = await enrollAdmin());
});
test.beforeEach(async ({ apiServer, page }) => {
  await apiServer.restart();
  await resetAuthState();
  await cleanUp();
  await signInPage(page, secret);
});
test.afterAll(cleanUp);

async function createClinic(page) {
  const call = async (method, url, data) => {
    const res = await page.request.fetch(url, { method, headers: HEADERS, data });
    expect(res.status(), `${method} ${url}: ${await res.text()}`).toBeLessThan(300);
    return res.json();
  };
  const { draft } = await call('POST', '/api/drafts', {
    displayName: NAME, legalName: 'QA Profile Pvt Ltd', specialties: ['dental'], primarySpecialty: 'dental', email: 'frontdesk@example.test',
    addressLine: '12, 80 Feet Road', addressLine2: 'Indiranagar', country: 'IN', phone: '+91 80 4123 4510', stateCode: 'KA', city: 'Bengaluru', postalCode: '560038',
  });
  await call('PUT', `/api/drafts/${draft.id}/steps/2`, { slug: SLUG, taxRegistered: false, invoicePrefix: 'QPU-' });
  await call('PUT', `/api/drafts/${draft.id}/steps/3`, { planCode: 'free' });
  await call('PUT', `/api/drafts/${draft.id}/steps/4`, {
    fullName: 'Dr QA Owner', email: 'qa-profile-ui-owner@example.test', mobile: '+91 98450 12345', practitionerType: 'dental',
  });
  return (await call('POST', `/api/drafts/${draft.id}/create`, {})).clinic.id;
}

const card = (page, title) => page.getByRole('region', { name: title, exact: true });
const dialog = (page, title) => page.getByRole('dialog', { name: title, exact: true });
const cardBoxes = (page) => page.locator('.profile-card').evaluateAll((cards) => cards.map((c) => {
  const r = c.getBoundingClientRect();
  return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
}));
const row = (section, label) => section.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');

test('the Overview shows everything set at creation, and each section can be edited', async ({ page }) => {
  const id = await createClinic(page);
  await page.goto(`/clinics/${id}`);
  await expect(page.getByRole('heading', { name: 'Clinic details', level: 2 })).toBeVisible();
  // The Overview is the clinic details, then the owner's invite: no onboarding, subscription, usage or support access cards.
  await expect(page.locator('.page h2').first()).toHaveText('Clinic details');
  for (const gone of ['Owner onboarding', 'Subscription', 'Usage this month', 'Support access']) {
    await expect(page.getByRole('heading', { name: gone, exact: true }), gone).toHaveCount(0);
  }
  // Support access is a button: it only asks, and the clinic's owner decides (chart 2). Opening it unasked is refused.
  await expect(page.getByRole('button', { name: 'Support access' })).toBeVisible();
  expect((await page.request.post(`/api/clinics/${id}/support-access/open`, { headers: HEADERS })).status()).toBe(403);

  const identity = card(page, 'Clinic identity');
  const contact = card(page, 'Address and contact');
  const region = card(page, 'Workspace, region and tax');
  const owner = card(page, 'Owner account');

  await test.step('the header sums up the clinic: name, status, where it is, and its key facts', async () => {
    const hero = page.getByRole('region', { name: 'Clinic summary' });
    await expect(hero.getByRole('heading', { level: 1 })).toHaveText(NAME);
    await expect(hero.locator('.clinic-mark'), 'initials when there is no logo').toHaveText('QP');
    await expect(hero.locator('.clinic-hero-meta')).toContainText(`${LOCAL}/clinic/${SLUG}`);
    await expect(hero.locator('.clinic-hero-meta')).toContainText('Bengaluru, India');
    await expect(hero.locator('.clinic-facts dt')).toHaveText(['Plan', 'Practitioner seats', 'Staff sign-in', 'Booking page', 'Setup', 'Last activity', 'Patients', 'Bookings, 30 days']);
    await expect(hero.locator('.clinic-facts dd').nth(0)).toContainText('Free');
    await expect(hero.locator('.clinic-facts dd').nth(1)).toContainText('1 of 4 in use');
    await expect(hero.getByRole('link', { name: `${LOCAL}/clinic/${SLUG}` })).toHaveAttribute('href', `${E2E.webUrl}/clinic/${SLUG}`);
    await expect(hero.getByRole('button', { name: 'Copy staff sign-in link' })).toBeVisible();
    await expect(hero.locator('.clinic-facts dd').nth(3)).toContainText('Not published yet');
    await expect(row(contact, 'Email').getByRole('link')).toHaveAttribute('href', 'mailto:frontdesk@example.test');
    await expect(row(contact, 'Phone').getByRole('link')).toHaveAttribute('href', 'tel:+918041234510');
  });

  await test.step("below the details, as on the ready page: the owner's invite, how it went out, and their steps", async () => {
    const invite = page.getByRole('region', { name: 'Owner invite', exact: true });
    const boxes = await page.locator('.profile-card, .onboarding').evaluateAll((els) => els.map((e) => e.className));
    expect(boxes.at(-1), 'after the clinic details').toContain('onboarding');
    await expect(invite).toContainText('Dr QA Owner · qa-profile-ui-owner@example.test');
    await expect(invite).toContainText(/Sent \d+ \w+ \d{4} · link expires \d+ \w+ \d{4}/);
    await expect(invite.locator('.ready-channels .badge')).toHaveText(['Email: Written to outbox (dev)', 'SMS: Written to outbox (dev)']);
    await expect(invite.locator('.onboarding-count')).toHaveText('0 of 5 steps done');
    await expect(invite.locator('.journey li b')).toHaveText([
      'Opens the invite (not yet)', 'Sets password and 2FA (not yet)', 'Clinic setup checklist (not yet)', 'Invites the team (not yet)',
      'Publishes the booking page (not yet)',
    ]);
    await expect(invite.locator('.journey li.current')).toHaveCount(1);
    const file = test.info().outputPath('owner-invite.png');
    await invite.scrollIntoViewIfNeeded();
    await invite.screenshot({ path: file, animations: 'disabled' });
    await test.info().attach('owner invite', { path: file, contentType: 'image/png' });

    // Once the owner has accepted, the first steps are ticked and the invite badges go.
    await q(`UPDATE clinic_users SET status = 'active', totp_enabled = true, activated_at = now() WHERE clinic_id = $1 AND role = 'owner'`, [id]);
    await q(`UPDATE clinic_invites SET accepted_at = now() WHERE clinic_user_id = (SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'owner')`, [id]);
    await page.reload();
    await expect(invite.locator('.onboarding-count')).toHaveText('2 of 5 steps done');
    await expect(invite.locator('.journey li.done')).toHaveCount(2);
    await expect(invite).toContainText(/Accepted \d+ \w+ \d{4}/);
    await expect(invite.locator('.journey-note')).toHaveText('1 of 4 done'); // services count as done: a price is optional
    await expect(invite.locator('.ready-channels')).toHaveCount(0);
    await q(`UPDATE clinic_users SET status = 'invited', totp_enabled = false, activated_at = NULL WHERE clinic_id = $1 AND role = 'owner'`, [id]);
    await q(`UPDATE clinic_invites SET accepted_at = NULL WHERE clinic_user_id = (SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'owner')`, [id]);
    await page.reload();
  });

  await test.step('every section shows what the wizard collected', async () => {
    await expect(row(identity, 'Display name')).toHaveText(NAME);
    await expect(row(identity, 'Registered business name')).toHaveText('QA Profile Pvt Ltd');
    await expect(row(identity, 'Registration no.')).toHaveText('Not given');
    await expect(row(identity, 'Specialties')).toHaveText('DentistryPrimary');
    await expect(row(identity, 'Logo')).toHaveText('Not uploaded');

    await expect(row(contact, 'Address')).toContainText('12, 80 Feet Road');
    await expect(row(contact, 'Address')).toContainText('Indiranagar');
    await expect(row(contact, 'Address')).toContainText('Bengaluru, Karnataka 560038');
    await expect(row(contact, 'Address')).toContainText('India');
    await expect(row(contact, 'Phone')).toHaveText('+91 80 4123 4510');
    await expect(row(contact, 'Email')).toHaveText('frontdesk@example.test');

    await expect(row(region, 'Workspace name')).toHaveText(`${LOCAL}/clinic/${SLUG} Locked`);
    await expect(row(region, 'Country')).toContainText('India');
    await expect(row(region, 'Currency')).toHaveText('INR (₹) Locked');
    await expect(region.locator('dt'), 'no data region or language rows').toHaveText(['Workspace name', 'Country', 'Currency', 'Time zone', 'Tax', 'Invoice prefix']);
    await expect(row(region, 'Time zone')).toContainText('Asia/Kolkata');
    await expect(row(region, 'Tax')).toHaveText('Not registered for GST');
    await expect(row(region, 'Invoice prefix')).toHaveText('QPU- (e.g. QPU-0001)');

    await expect(row(owner, 'Name')).toHaveText('Dr QA Owner');
    await expect(row(owner, 'Work email')).toHaveText('qa-profile-ui-owner@example.test');
    await expect(row(owner, 'Mobile')).toHaveText('+91 98450 12345');
    await expect(row(owner, 'Also a practitioner?')).toHaveText('Yes · Dentist');
    await expect(owner.locator('dt'), 'no billing contact row').toHaveText(['Name', 'Work email', 'Mobile', 'Also a practitioner?', 'Two-factor sign-in', 'Status', 'Invite']);
    const heights = await page.locator('.profile-card').evaluateAll((cards) => cards.map((c) => Math.round(c.getBoundingClientRect().height)));
    expect(heights, 'all four cards are the same height').toEqual(Array(4).fill(heights[0]));
    await page.screenshot({ path: test.info().outputPath('profile-view.png'), fullPage: true });
  });

  await test.step('identity: rename and add a specialty', async () => {
    const before = await cardBoxes(page);
    await identity.getByRole('button', { name: 'Edit clinic identity' }).click();
    const edit = dialog(page, 'Edit clinic identity');
    await expect(edit).toBeVisible();
    await expect(edit.locator('#displayName'), 'the first field has focus').toBeFocused();
    expect(await cardBoxes(page), 'the cards stay where they were while editing').toEqual(before);
    await edit.locator('#displayName').fill('QA Profile UI Clinic Plus');
    await edit.locator('#specialties').click();
    await edit.locator('#specialties-list').getByLabel('Physiotherapy', { exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(edit, 'Escape closes the open list first, not the dialog').toBeVisible();
    await expect(edit.locator('#primarySpecialty option:not([value=""])')).toHaveText(['Dentistry', 'Physiotherapy']);
    await page.screenshot({ path: test.info().outputPath('profile-edit-identity.png') });
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(edit).toHaveCount(0);
    await expect(identity.getByRole('status')).toHaveText('Saved: display name, specialties.');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('QA Profile UI Clinic Plus');
    await expect(row(identity, 'Specialties')).toHaveText('DentistryPrimaryPhysiotherapy');
    // Keep the name the clean-up looks for.
    await q('UPDATE clinics SET display_name = $2 WHERE id = $1', [id, NAME]);
    await page.reload();
  });

  await test.step('address: the country is locked; errors show on the field', async () => {
    await contact.getByRole('button', { name: 'Edit address and contact' }).click();
    const edit = dialog(page, 'Edit address and contact');
    await expect(edit.locator('#country')).toHaveText(/India/);
    await expect(edit.locator('#country')).toHaveClass(/locked-value/);
    await expect(edit.locator('#postalCode')).toHaveValue('560038');
    await expect(edit.locator('#phone')).toHaveValue('80 4123 4510');
    await edit.locator('#postalCode').fill('12');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(edit.locator('.field', { has: page.locator('#postalCode') })).toContainText("That doesn't look like a India PIN code");
    await edit.locator('#postalCode').fill('560001');
    await edit.locator('#addressLine').fill('1 MG Road');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(contact.getByRole('status')).toHaveText('Saved: address line 1, postal code.');
    await expect(row(contact, 'Address')).toContainText('1 MG Road');
    await expect(row(contact, 'Address')).toContainText('Bengaluru, Karnataka 560001');
  });

  await test.step('region and tax: register for GST', async () => {
    await region.getByRole('button', { name: 'Edit workspace, region and tax' }).click();
    const edit = dialog(page, 'Edit workspace, region and tax');
    await expect(edit.getByText(/locked after creation/)).toBeVisible();
    await expect(edit.locator('#timezone'), 'India has one time zone').toBeDisabled();
    await edit.getByLabel('Registered for GST').check();
    await edit.locator('#taxId').fill('29abcde1234f1z5');
    await expect(edit.getByText('Valid format')).toBeVisible();
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(region.getByRole('status')).toHaveText('Saved: tax registration, tax number.');
    await expect(row(region, 'Tax')).toHaveText('GST registered · 29ABCDE1234F1Z5');
  });

  await test.step('owner: a new email cancels the invite sent; Cancel discards edits', async () => {
    const editButton = owner.getByRole('button', { name: 'Edit owner account' });
    const edit = dialog(page, 'Edit owner account');
    await editButton.click();
    await edit.locator('#fullName').fill('Somebody Else');
    await edit.getByRole('button', { name: 'Cancel' }).click();
    await expect(edit).toHaveCount(0);
    await expect(editButton, 'focus goes back to the Edit button').toBeFocused();
    await expect(row(owner, 'Name')).toHaveText('Dr QA Owner');

    await editButton.click();
    await expect(edit.locator('#fullName'), 'a cancelled edit starts again from the saved values').toHaveValue('Dr QA Owner');
    await edit.locator('#fullName').fill('Somebody Else');
    await page.keyboard.press('Escape');
    await expect(edit, 'Escape closes without saving').toHaveCount(0);
    await editButton.click();
    await edit.getByRole('button', { name: 'Close' }).click();
    await expect(edit).toHaveCount(0);
    await expect(row(owner, 'Name')).toHaveText('Dr QA Owner');

    await editButton.click();
    await expect(edit.getByRole('button', { name: 'Country code' }), 'the mobile keeps its country code').toHaveText('+91');
    await edit.locator('#ownerEmail').fill('qa-profile-ui-new@example.test');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(owner.getByRole('status')).toContainText('Saved: email. The invite sent to the old email no longer works');
    await expect(row(owner, 'Work email')).toHaveText('qa-profile-ui-new@example.test');
    await expect(row(owner, 'Invite')).toHaveText('Not sent');
    await expect(page.getByRole('button', { name: 'Send owner invite' })).toBeVisible();
  });

  await test.step('changes are in the activity log', async () => {
    expect((await one("SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action = 'clinic.updated'", [id])).n).toBe(4);
    await page.getByRole('link', { name: 'Activity log' }).click();
    await expect(page.getByRole('cell', { name: 'Clinic details changed' })).toHaveCount(4);
    await expect(page.getByRole('cell', { name: 'Owner account: email', exact: true })).toBeVisible();
  });
});

test.describe('phone screen', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('the clinic details fit without sideways scrolling, also while editing', async ({ page }) => {
    const id = await createClinic(page);
    await page.goto(`/clinics/${id}`);
    await expect(page.getByRole('heading', { name: 'Clinic details' })).toBeVisible();
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(await overflow()).toBe(false);
    await page.screenshot({ path: test.info().outputPath('profile-phone.png'), fullPage: true });
    await card(page, 'Address and contact').getByRole('button', { name: 'Edit address and contact' }).click();
    const edit = dialog(page, 'Edit address and contact');
    await expect(edit).toBeVisible();
    expect(await overflow()).toBe(false);
    const box = await edit.boundingBox();
    expect(box.x, 'the dialog fills the screen width').toBe(0);
    expect(box.width).toBe(390);
    await expect(edit.getByRole('button', { name: 'Save changes' }), 'Save stays in view').toBeInViewport();
    await page.screenshot({ path: test.info().outputPath('profile-phone-edit.png') });
  });
});
