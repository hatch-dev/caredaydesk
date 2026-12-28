// Staff & roles in the browser: the owner invites a practitioner (two steps) and a receptionist (one step), sets the
// practitioner's working hours and leave, edits a role and makes a custom one, changes a role, and deactivates someone.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage, watchOutbox } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { timeStep, totpAt } from '../support/totp.js';

// A 1×1 PNG, for the photo picked in the invite.
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const C = { name: 'QA Physio Care', slug: 'qa-ui-staff', ownerEmail: 'qa-ui-staff-owner@example.test', specialties: ['physiotherapy'], practitionerType: 'physiotherapy' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const HOURS = {
  mon: [{ from: '09:00', to: '13:00' }, { from: '16:00', to: '19:00' }], tue: [{ from: '09:00', to: '13:00' }, { from: '16:00', to: '19:00' }],
  wed: [{ from: '09:00', to: '13:00' }], thu: [{ from: '09:00', to: '13:00' }, { from: '16:00', to: '19:00' }],
  fri: [{ from: '09:00', to: '13:00' }, { from: '16:00', to: '19:00' }], sat: [{ from: '10:00', to: '14:00' }], sun: [],
};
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
  // These tests fill the practitioner seats, so the clinic keeps 2 whatever the Free plan includes.
  await q('UPDATE clinic_subscriptions SET practitioner_seats = 2 WHERE clinic_id = $1', [owner.clinicId]);
  await page.context().clearCookies();
  await signInOwner(page);
  const hours = await page.request.put(`/api/clinic/${C.slug}/hours`, { headers: HEADERS, data: { hours: HOURS } });
  expect(hours.ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

async function signInOwner(page) {
  const login = await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } });
  expect(login.ok()).toBe(true);
  const mfa = await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } });
  expect(mfa.ok()).toBe(true);
}

test('the owner invites a practitioner, sets their hours and leave, then invites reception', async ({ page }) => {
  const rows = page.locator('.staff-table tbody tr');

  await test.step('the staff list: just the owner, and the plan’s seats', async () => {
    await page.goto(`/clinic/${C.slug}`);
    await page.getByRole('link', { name: 'Staff & roles', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Staff & roles');
    await expect(page.locator('.page-head .sub')).toHaveText('1 active · 0 invited');
    await expect(page.locator('.staff-seats')).toHaveText('Practitioner seats 1 of 2 · Staff logins 0 of 1');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Dr QA Owner');
    await expect(rows.first()).toContainText('Physiotherapist');
    await expect(rows.first()).toContainText('Active');
  });

  await test.step('invite step 1: details and role, checked before step 2', async () => {
    await page.getByRole('link', { name: 'Invite staff' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Invite staff');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByText('Enter their full name')).toBeVisible();
    await expect(page.getByText('Choose a role', { exact: true }).last()).toBeVisible();
    await page.getByLabel('Full name').fill('Neha Kulkarni');
    await page.getByLabel('Work email').fill(C.ownerEmail);
    await page.getByRole('radio', { name: /Practitioner/ }).check();
    await expect(page.locator('.role-choice.on')).toContainText('1 of 2 practitioner seats free');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByText('Dr QA Owner already uses this email here.')).toBeVisible();
    await page.getByLabel('Work email').fill('qa-ui-neha@example.test');
    await page.getByLabel('Mobile').fill('98450 12345');
    await shot(page, 'staff-invite-step1.png');
    await page.getByRole('button', { name: 'Next' }).click();
  });

  await test.step('invite step 2: what patients see and the services they can be booked for', async () => {
    await expect(page.locator('.page-head .sub')).toHaveText('Neha Kulkarni · Practitioner');
    await expect(page.locator('.staff-steps li.current')).toContainText('Practitioner profile');
    await expect(page.getByLabel('Display name')).toHaveValue('Neha Kulkarni');
    await page.getByLabel('Display name').fill('Dr. Neha Kulkarni');
    await expect(page.getByRole('button', { name: 'Remove Physiotherapy' }), 'their specialty, from the clinic’s').toBeVisible();
    await page.getByRole('combobox', { name: /^Specialty/ }).fill('cardio');
    await expect(page.getByRole('listbox', { name: 'Choices' }), 'only the clinic’s specialties, nothing typed').toHaveCount(0);
    await page.getByRole('combobox', { name: /^Specialty/ }).fill('');
    // Qualifications and languages: picked from lists for the specialty, or typed.
    const quals = page.getByRole('combobox', { name: 'Qualifications' });
    await quals.click();
    const choices = page.getByRole('listbox', { name: 'Choices' });
    await expect(choices.getByRole('option').first(), 'the specialty’s own come first').toHaveText('BPT');
    await shot(page, 'staff-qualifications-list.png');
    await choices.getByRole('option', { name: 'BPT', exact: true }).click();
    await quals.fill('sports');
    await expect(choices.getByRole('option')).toHaveText(['MPT (Sports)', 'Add “sports”']);
    await quals.press('Enter');
    await quals.fill('Kinesio taping');
    await quals.press('Enter');
    await page.getByRole('button', { name: 'Remove Kinesio taping' }).click();
    await expect(page.locator('.multipick-chip').filter({ hasText: /BPT|MPT|Kinesio/ })).toHaveText(['BPT×', 'MPT (Sports)×']);
    const langs = page.getByRole('combobox', { name: 'Languages' });
    for (const language of ['English', 'Hindi', 'Marathi']) {
      await langs.fill(language.slice(0, 4));
      await page.getByRole('listbox', { name: 'Choices' }).getByRole('option', { name: language, exact: true }).click();
    }
    await expect(page.getByRole('checkbox', { name: /choose them by name/ }), 'patients can always choose by name').toHaveCount(0);
    const services = page.getByRole('group', { name: 'Services' }).getByRole('checkbox');
    await expect(services).toHaveCount(4);
    for (const box of await services.all()) await expect(box).toBeChecked();
    await page.getByRole('checkbox', { name: /Post-operative rehab/ }).uncheck();
    // A photo for patients can be added in the invite: only a JPG, PNG or WebP is taken.
    await page.getByLabel('Photo file').setInputFiles({ name: 'neha.txt', mimeType: 'text/plain', buffer: Buffer.from('not a photo') });
    await expect(page.getByText('Choose a JPG, PNG or WebP photo up to 2 MB.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Upload photo' })).toBeVisible();
    await page.getByLabel('Photo file').setInputFiles({ name: 'neha.png', mimeType: 'image/png', buffer: Buffer.from(PNG_1PX, 'base64') });
    await expect(page.getByRole('button', { name: 'Change photo' })).toBeVisible();
    await expect(page.getByText('Choose a JPG, PNG or WebP photo up to 2 MB.')).toHaveCount(0);
    await page.getByRole('button', { name: 'Send invite' }).click();
    await expect(page.getByText('Enter the registration number')).toBeVisible();
    await page.getByLabel('Registration no.').fill('MH-PT-2019-0412');
    await shot(page, 'staff-invite-step2.png');
    const outbox = watchOutbox();
    await page.getByRole('button', { name: 'Send invite' }).click();
    await expect.poll(() => outbox.to('qa-ui-neha@example.test').length).toBe(1);
  });

  await test.step('invite sent: by email and SMS, the link to copy, and what comes next', async () => {
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Invite sent');
    await expect(page.locator('.page-head .sub')).toHaveText('Neha Kulkarni · Practitioner');
    await expect(page.getByRole('heading', { name: /^Invite sent to qa-ui-neha@example\.test and \+91/ })).toBeVisible();
    await expect(page.locator('.invite-sent')).toContainText('The link works once');
    await expect(page.locator('.invite-sent')).toContainText('it was written to the dev outbox');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Copy invite link' }).click();
    await expect(page.getByRole('button', { name: 'Link copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/invite\/[\w-]{20,}$/);
    await expect(page.getByRole('link', { name: 'Working hours' }), 'the clinic’s hours until changed').toBeVisible();
    await expect(page.getByRole('link', { name: 'Invite another person' })).toBeVisible();
    await shot(page, 'staff-invite-sent.png');
    await page.getByRole('link', { name: 'Back to staff list' }).click();
    await rows.filter({ hasText: 'Neha Kulkarni' }).getByRole('link', { name: 'Neha Kulkarni' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Neha Kulkarni');
  });

  await test.step('their profile: what patients see, the invite, what the role can do', async () => {
    await expect(page.locator('.page-head img, .staff-head img').first(), 'the photo picked in the invite').toHaveAttribute('src', /\/uploads\/.+\.png$/);
    const profile = page.locator('.staff-card', { has: page.getByRole('heading', { name: 'Practitioner profile' }) });
    await expect(profile).toContainText('Dr. Neha Kulkarni · Physiotherapist · BPT, MPT (Sports)');
    await expect(profile).toContainText('MH-PT-2019-0412');
    await expect(profile).toContainText('Physio assessment, Physio session, Sports injury rehab');
    await expect(profile).toContainText('On · shown on the patient booking page');
    await expect(profile).toContainText('English, Hindi, Marathi');
    await expect(profile).toContainText('Clinic hours');
    await expect(page.locator('.staff-badges')).toContainText('Invited');
    await expect(page.getByText(/^Sent .+ by Dr QA Owner · works until/)).toBeVisible();
    await expect(page.locator('.access-list li')).toContainText(['View patients · All', 'Calendar · Own patients', 'Write notes and treatment plans']);
    await expect(page.locator('.access-groups'), 'only what the role allows').not.toContainText('Approve refunds');
    await shot(page, 'staff-detail-invited.png');
  });

  await test.step('working hours and leave: the week, a day off, the slots patients see', async () => {
    await page.getByRole('link', { name: 'Working hours and leave' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Working hours and leave');
    await expect(page.locator('.page-head .sub')).toHaveText('Dr. Neha Kulkarni · Physiotherapy · invite not accepted yet');
    await expect(page.getByText('Working the clinic’s opening hours.')).toBeVisible();
    await expect(page.locator('.slot-chips li').first()).toBeVisible();
    await page.getByLabel('Service').selectOption({ label: 'Physio session · 45 min' });
    // Slots start with the first session of the example day (09:00, or 10:00 on a Saturday).
    await expect(page.locator('.slot-chips li').first()).toHaveText(/^(09|10):00$/);

    await page.getByRole('group', { name: 'Saturday' }).getByLabel('Saturday', { exact: true }).uncheck();
    await expect(page.getByText('Unsaved changes to the weekly hours.')).toBeVisible();
    await page.getByRole('button', { name: 'Save hours' }).click();
    await expect(page.locator('.hours-foot')).toContainText('Saved: Monday, Tuesday, Wednesday and 4 more.');

    await page.getByRole('button', { name: 'Add leave or change a date' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add leave or change a date' });
    await dialog.getByLabel('From').fill('2020-01-01');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog.getByText('Start today or later')).toBeVisible();
    const [, , in10] = await page.evaluate(() => [0, 0, 10].map((d) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10)));
    const in12 = await page.evaluate(() => new Date(Date.now() + 12 * 86_400_000).toISOString().slice(0, 10));
    await dialog.getByLabel('From').fill(in10);
    await dialog.getByLabel('To').fill(in12);
    await dialog.getByLabel('Note').fill('Sports medicine conference');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.leave-table tbody tr')).toHaveCount(1);
    await expect(page.locator('.leave-table')).toContainText('Leave');
    await expect(page.locator('.leave-table')).toContainText('Not bookable');
    await expect(page.locator('.leave-table')).toContainText('Sports medicine conference');
    await shot(page, 'staff-hours.png');
  });

  await test.step('back on the profile: hours and the coming leave', async () => {
    await page.getByRole('link', { name: 'Neha Kulkarni' }).click();
    await expect(page.locator('.staff-card', { has: page.getByRole('heading', { name: 'Practitioner profile' }) })).toContainText(/Mon–Fri · on leave/);
    await shot(page, 'staff-detail-active.png');
  });

  await test.step('reception is invited in one step; the one staff login is then used', async () => {
    await page.getByRole('link', { name: 'Staff & roles' }).first().click();
    await page.getByRole('link', { name: 'Invite staff' }).click();
    await page.getByLabel('Full name').fill('Anita Rao');
    await page.getByLabel('Work email').fill('qa-ui-anita@example.test');
    await page.getByLabel('Mobile').fill('98450 12346');
    await page.getByRole('radio', { name: /Reception/ }).check();
    await expect(page.locator('.staff-steps li')).toHaveCount(1);
    await page.getByRole('button', { name: 'Send invite' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Invite sent');
    await expect(page.locator('.staff-card')).toContainText('Next: they set their password and 2-step sign-in. Their menu follows the Reception role.');
    await page.getByRole('link', { name: 'Back to staff list' }).click();
    await expect(page.locator('.page-head .sub')).toHaveText('1 active · 2 invited');
    await expect(page.locator('.staff-seats')).toHaveText('Practitioner seats 2 of 2 · Staff logins 1 of 1');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1).getByRole('button', { name: /Resend invite/ })).toBeVisible();
    await shot(page, 'staff-list.png');

    await page.getByLabel('Filter by role').selectOption({ label: 'Reception' });
    await expect(rows).toHaveCount(1);
    await page.getByLabel('Filter by role').selectOption({ label: 'All roles' });
    await page.getByLabel('Search by name or email').fill('neha');
    await expect(rows).toHaveCount(1);
    await page.getByLabel('Search by name or email').fill('nobody');
    await expect(page.getByText('Nobody matches these filters.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(rows).toHaveCount(3);
    await expect(page.getByLabel('Filter by status').locator('option:checked')).toHaveText('Active and invited (3)');

    // A click anywhere on a row opens the person.
    await rows.filter({ hasText: 'Neha Kulkarni' }).locator('td').nth(2).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Neha Kulkarni');
    await page.goBack();

    await rows.filter({ hasText: 'Anita Rao' }).getByRole('button', { name: 'Resend invite to Anita Rao' }).click();
    await expect(page.getByRole('status')).toContainText('Invite written to the dev outbox for qa-ui-anita@example.test');
  });

  await test.step('roles & permissions: the list, editing a role and resetting it', async () => {
    await page.getByRole('link', { name: 'Roles & permissions' }).click();
    const list = page.locator('.roles-list tbody tr');
    await expect(list).toHaveCount(8);
    await expect(list.locator('td:first-child .role-name')).toHaveText([/^Owner/, /^Clinic manager/, /^Practitioner/, /^Reception/, /^Nurse/, /^Lab/, /^Pharmacy/, /^Finance/]);
    await expect(list.nth(0)).toContainText('Can’t edit');
    await expect(list.nth(3).locator('td').nth(1)).toHaveText('1');
    await expect(list.nth(3).locator('td').nth(2)).toHaveText('Required');
    await shot(page, 'staff-roles.png');

    await list.nth(3).getByRole('link', { name: 'Edit Reception' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Reception');
    await expect(page.locator('.page-head .sub')).toHaveText('System role · 1 person');
    await expect(page.locator('.role-side a[aria-current="page"]')).toContainText('Reception');
    await expect(page.getByRole('button', { name: 'Reset to default' })).toHaveCount(0);
    await page.getByLabel('Discount limit').fill('15');
    await expect(page.locator('.staff-bar')).toContainText('1 unsaved change.');
    await page.getByRole('radiogroup', { name: 'Approve refunds' }).getByRole('radio', { name: 'Allowed', exact: true }).check();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.staff-bar')).toContainText('Saved: 2 changes.');
    await expect(page.locator('.perm-row', { hasText: 'Discount limit' }).locator('.tag.changed')).toBeVisible();
    await shot(page, 'staff-role-editor.png');
    await page.getByRole('button', { name: 'Reset to default' }).click();
    await page.getByRole('dialog', { name: 'Reset Reception to default?' }).getByRole('button', { name: 'Reset to default' }).click();
    await expect(page.locator('.staff-bar')).toContainText('Saved: 2 changes.');
    await expect(page.getByLabel('Discount limit')).toHaveValue('5');
    await expect(page.locator('.tag.changed')).toHaveCount(0);
  });

  await test.step('a custom role, copied from reception, then deleted', async () => {
    await page.getByRole('link', { name: 'Roles', exact: true }).click();
    await page.getByRole('link', { name: 'Create role' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Create role');
    await page.getByRole('button', { name: 'Create and set permissions' }).click();
    await expect(page.getByText('Enter a name for the role')).toBeVisible();
    await page.getByLabel('Role name').fill('Billing desk');
    await page.getByLabel('Copy permissions from').selectOption({ label: 'Reception' });
    await page.getByLabel('Description').fill('Invoices, payments and collections');
    await shot(page, 'staff-role-create.png');
    await page.getByRole('button', { name: 'Create and set permissions' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Billing desk');
    await expect(page.locator('.page-head .sub')).toHaveText('Custom role · 0 people');
    await expect(page.locator('.staff-bar')).toContainText('Billing desk was created with the permissions of Reception.');
    await expect(page.getByLabel('Role name')).toHaveValue('Billing desk');
    await page.getByRole('radiogroup', { name: 'Book, reschedule, cancel' }).getByRole('radio', { name: 'Not allowed' }).check();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.staff-bar')).toContainText('Saved: 1 change.');

    await page.getByRole('link', { name: 'Roles', exact: true }).click();
    const custom = page.locator('.roles-list tbody tr', { hasText: 'Billing desk' });
    await expect(custom).toContainText('Custom');
    await custom.getByRole('link', { name: 'Edit Billing desk' }).click();
    await page.getByRole('button', { name: 'Delete role' }).click();
    await page.getByRole('dialog', { name: 'Delete the Billing desk role?' }).getByRole('button', { name: 'Delete role' }).click();
    await expect(page.getByRole('status')).toContainText('The Billing desk role was deleted.');
    await expect(page.locator('.roles-list tbody tr')).toHaveCount(8);
  });

  await test.step('deactivating someone frees their seat', async () => {
    await page.getByRole('link', { name: 'Staff', exact: true }).click();
    await rows.filter({ hasText: 'Anita Rao' }).getByRole('link', { name: 'Anita Rao' }).click();
    await page.getByRole('button', { name: 'Cancel invite' }).click();
    const dialog = page.getByRole('dialog', { name: 'Cancel the invite to Anita Rao?' });
    await dialog.getByRole('button', { name: 'Cancel invite' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Staff & roles');
    await expect(page.getByRole('status')).toHaveText(/The invite to qa-ui-anita@example.test was cancelled\./);
    await expect(page.locator('.staff-seats')).toHaveText('Practitioner seats 2 of 2 · Staff logins 0 of 1');

    // Neha sets up her account; then she can be deactivated (an invite is cancelled instead).
    await rows.filter({ hasText: 'Neha Kulkarni' }).getByRole('link', { name: 'Neha Kulkarni' }).click();
    await expect(page.getByRole('button', { name: 'Cancel invite' })).toBeVisible();
    await acceptInvite(page.request, page.url().split('/').pop(), 'Physio-Neha-2026!');
    await page.reload();
    await expect(page.locator('.staff-badges')).toContainText('Active');
    await expect(page.locator('.staff-fact', { hasText: 'Joined' })).toContainText('invited by Dr QA Owner');

    // Change role: to reception (the staff login is free again), keeping her practitioner profile.
    await page.getByRole('link', { name: 'Change role' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Change role');
    await expect(page.locator('.page-head .sub')).toHaveText('Neha Kulkarni · currently Practitioner');
    await page.getByRole('combobox', { name: /^Role/ }).selectOption({ label: 'Reception' });
    await expect(page.getByLabel('Keep their practitioner profile and calendar')).toBeChecked();
    await expect(page.getByLabel('Your 2-step code')).toHaveCount(0);
    await page.getByRole('button', { name: 'Change role' }).click();
    await expect(page.getByText('Say why the role is changing')).toBeVisible();
    await page.getByLabel('Reason (saved in the audit log)').fill('Covering the front desk in January');
    await shot(page, 'staff-change-role.png');
    await page.getByRole('button', { name: 'Change role' }).click();
    await expect(page.getByRole('status')).toContainText('Neha Kulkarni is now Reception.');
    await expect(page.locator('.staff-badges')).toContainText('Reception');
    await expect(page.locator('.staff-badges')).toContainText('Also sees patients');

    await page.getByRole('link', { name: 'Deactivate' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Deactivate Neha Kulkarni');
    await page.getByRole('button', { name: 'Deactivate' }).click();
    await expect(page.locator('.field .error')).toHaveText('Choose a reason');
    await page.getByRole('combobox', { name: /^Reason/ }).selectOption({ label: 'Other' });
    await page.getByRole('button', { name: 'Deactivate' }).click();
    await expect(page.locator('.field .error')).toHaveText('Say why they are being deactivated');
    await page.getByRole('combobox', { name: /^Reason/ }).selectOption({ label: 'Left the clinic' });
    await page.getByRole('textbox', { name: /^Details/ }).fill('Moved to Pune');
    await shot(page, 'staff-deactivate.png');
    await page.getByRole('button', { name: 'Deactivate' }).click();
    await expect(page.getByRole('status')).toHaveText(/Neha Kulkarni was deactivated and signed out\./);
    await expect(page.locator('.staff-badges')).toContainText('Deactivated');
    await expect(page.getByText(/Deactivated on .+ · Left the clinic: Moved to Pune\./)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reactivate' })).toBeVisible();
    await shot(page, 'staff-detail-deactivated.png');
    await page.getByRole('link', { name: 'Staff & roles' }).first().click();
    await expect(rows).toHaveCount(1);
    await page.getByLabel('Filter by status').selectOption({ label: 'Deactivated (1)' });
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Neha Kulkarni');
  });
});

test('2-step sign-in: "Not now" when the role allows it, set up at the next sign-in once it is required', async ({ page }) => {
  const api = (method, path, data) => page.request.fetch(`/api/clinic/${C.slug}${path}`, { method, headers: HEADERS, data });
  expect((await api('PUT', '/staff/roles/reception', { require2fa: false })).ok()).toBe(true);
  const sent = await (await api('POST', '/staff', { name: 'Anita Rao', email: 'qa-ui-anita@example.test', role: 'reception', mobile: '+91 98450 12346', mobileCountry: 'IN' })).json();
  await page.context().clearCookies();
  // The mobile check (ST-06) has its own test in accept-invite.spec.js.
  await q('UPDATE clinic_invites SET mobile_verified_at = now() WHERE clinic_user_id = $1', [sent.staff.id]);

  await test.step('the invite: password, confidentiality, and "Not now" makes it one step', async () => {
    await page.goto(new URL(sent.invite.link).pathname);
    await expect(page.locator('.invite-lead')).toContainText("Hi Anita Rao, you've been added as reception.");
    await page.locator('#pw').fill('Front-Desk-2026!');
    await page.locator('#pw2').fill('Front-Desk-2026!');
    await page.getByRole('checkbox', { name: 'I agree to keep patient information confidential.' }).check();
    await expect(page.getByRole('list', { name: 'Setup progress' }).getByRole('listitem')).toHaveCount(3);
    await page.getByRole('radio', { name: /Not now/ }).check();
    await expect(page.getByRole('list', { name: 'Setup progress' }), 'one step: no stepper').toHaveCount(0);
    await expect(page.locator('.invite-submit-hint')).toHaveText(/Ready: you’ll sign in with your email and password\./);
    await shot(page, 'invite-not-now.png');
    await page.getByRole('button', { name: 'Create my account' }).click();
    await expect(page.getByText('You sign in with your email and password.', { exact: false })).toBeVisible();
  });

  await test.step('signing in with the password only', async () => {
    await page.goto(`/clinic/${C.slug}/sign-in`);
    await page.getByLabel('Work email').fill('qa-ui-anita@example.test');
    await page.getByLabel('Password', { exact: true }).fill('Front-Desk-2026!');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/dashboard$`));
    // Reception doesn't set the clinic up: their Dashboard has the desk's own figures, not the clinic-wide charts.
    await expect(page.locator('.clinic-nav a.active')).toHaveText('Dashboard');
    await expect(page.getByRole('link', { name: /^Walk-ins today:/ })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Bookings, last 14 days' })).toBeVisible();
    await expect(page.locator('.home-hero')).toHaveCount(0);
    await expect(page.locator('.sidebar-who')).toContainText('Reception');
  });

  await test.step('once reception requires it, the next sign-in sets up the authenticator first', async () => {
    await q(`UPDATE clinic_roles SET require_2fa = true WHERE key = 'reception' AND clinic_id = $1`, [owner.clinicId]);
    await page.context().clearCookies();
    await page.goto(`/clinic/${C.slug}/sign-in`);
    await page.getByLabel('Work email').fill('qa-ui-anita@example.test');
    await page.getByLabel('Password', { exact: true }).fill('Front-Desk-2026!');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(new RegExp(`/clinic/${C.slug}/sign-in/setup-2fa$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Set up your authenticator');
    await expect(page.locator('.clinic-auth-lead')).toContainText('Your role needs 2-step sign-in.');
    await page.goto(`/clinic/${C.slug}/staff`);
    await expect(page, 'nothing else opens before it is set up').toHaveURL(new RegExp(`/clinic/${C.slug}/sign-in/setup-2fa$`));
    const key = (await page.locator('.auth-secret').textContent()).replace(/\s/g, '');
    await page.getByLabel('Digit 1').fill(totpAt(key, timeStep()));
    await shot(page, 'sign-in-setup-2fa.png');
    await page.getByRole('button', { name: 'Turn on and sign in' }).click();
    await page.getByRole('checkbox', { name: "I've stored my backup codes safely" }).check();
    await page.getByRole('button', { name: 'Continue' }).click();
    // Reception doesn't set the clinic up: their home is their own Dashboard.
    await expect(page.locator('.clinic-nav a.active')).toHaveText('Dashboard');
    await expect(page.locator('.sidebar-who')).toContainText('Reception');
  });
});

test('staff without the staff permission don’t see Staff & roles', async ({ page }) => {
  await q(`UPDATE clinic_users SET role = 'reception' WHERE id = $1`, [owner.ownerId]);
  try {
    await page.goto(`/clinic/${C.slug}`);
    await expect(page.locator('.clinic-nav-section')).toHaveText(['Setup', 'Front desk', 'Tasks', 'Clinical', 'Billing', 'Review']);
    await expect(page.locator('.clinic-nav a')).toHaveText(['Dashboard', /My hours and leave/, 'Patients', 'Calendar', 'Appointments', 'Today', 'Patient questions', 'Messages', 'Leave', 'Tasks', 'Task calendar', 'Visit steps map', 'My visits', 'Invoices', 'Collections', 'Refund approvals', 'Patient feedback']);
    await page.goto(`/clinic/${C.slug}/staff`);
    await expect(page.getByText('Your role doesn’t include Staff & roles. Ask the owner or a manager.')).toBeVisible();
    await page.getByRole('link', { name: /Calendar/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Calendar');
    await page.getByRole('link', { name: /Visit steps map/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('In-clinic visit');
    await page.getByRole('link', { name: /Messages/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Messages');
    await expect(page.getByText('Only the owner or a manager can change these.')).toBeVisible();
    await page.getByRole('link', { name: /My visits/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My visits');
  } finally {
    await q(`UPDATE clinic_users SET role = 'owner' WHERE id = $1`, [owner.ownerId]);
  }
});

test.describe('phone screen', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('the staff list and the invite fit without sideways scrolling of the page', async ({ page }) => {
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    await page.goto(`/clinic/${C.slug}/staff`);
    await expect(page.locator('.staff-table')).toBeVisible();
    expect(await overflow()).toBe(false);
    await shot(page, 'staff-phone-list.png');
    await page.goto(`/clinic/${C.slug}/staff/invite`);
    await page.getByRole('radio', { name: /Practitioner/ }).check();
    expect(await overflow()).toBe(false);
    await shot(page, 'staff-phone-invite.png');
    await page.goto(`/clinic/${C.slug}/staff/${owner.ownerId}/hours`);
    await expect(page.getByRole('heading', { name: 'Weekly hours' })).toBeVisible();
    expect(await overflow()).toBe(false);
    await shot(page, 'staff-phone-hours.png');
  });
});
