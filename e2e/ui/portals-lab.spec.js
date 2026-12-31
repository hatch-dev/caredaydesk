// The Lab portal in the browser, and what ties it to the visit: tests ordered in the consultation, the nurse's hand-over
// and samples, results entered and released, the practitioner's review, the charge on the invoice, the patient's view.
import { test, expect } from '../support/fixtures.js';
import { q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, removeClinics } from '../support/clinic.js';
import { P, PATIENT_PASSWORD, makeBookable, patientLogin, removePatients } from '../support/portal.js';
import { HEADERS, fitsAt, menu, shot, signInAs, staffPages } from '../support/roles.js';

const C = { name: 'QA Lab Portal', slug: 'qa-ui-lab', ownerEmail: 'qa-ui-lab-owner@example.test' };
const MOBILE = '+91 98450 41101';
const at = (path) => `/api/clinic/${C.slug}${path}`;
const url = (path) => `/clinic/${C.slug}/${path}`;

test.use({ actionTimeout: 15_000 });
test.beforeAll(async ({ apiServer }) => { await apiServer.restart(); await resetAuthState(); });
test.afterAll(async () => { await removeClinics([C.slug]); await removePatients([MOBILE]); });

test('a lab test from the consultation to the patient portal', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const { secret } = await enrollAdmin();
  await signInPage(page, secret);
  const c = await clinicWithOwner(page.request, C);
  const svc = await makeBookable(c);
  await page.context().clearCookies();
  await signInAs(page, C.slug, { email: C.ownerEmail, password: OWNER_PASSWORD, secret: c.secret, id: c.ownerId });
  const { nurse, lab } = await staffPages(browser, page, { slug: C.slug, clinicId: c.clinicId }, ['nurse', 'lab']);
  const patient = (await (await page.request.post(at('/patients'), { headers: HEADERS, data: { firstName: 'Asha', lastName: 'Rao', dateOfBirth: '1988-02-03', gender: 'Female', mobile: '98450 41101', email: 'p9845041101@example.test' } })).json()).patient;
  const appt = (await (await page.request.post(at('/appointments'), { headers: HEADERS, data: { patientId: patient.id, serviceId: svc.plain.id, mode: 'walk_in' } })).json()).appointments[0];

  await test.step('the lab person lands on their own dashboard and sees only the lab', async () => {
    await lab.goto(url(''));
    // The first page of the run: the development server may still be compiling it.
    await expect(lab.getByRole('region', { name: 'Your overview' })).toContainText('To collect', { timeout: 30_000 });
    expect(await menu(lab)).toEqual(['Dashboard', 'Tasks', 'HR', 'Lab orders', 'Test list', 'Lab finance']);
    await shot(lab, 'lab-dashboard.png');
  });

  await test.step('the test list', async () => {
    await lab.getByRole('link', { name: 'Test list' }).click();
    await lab.getByRole('button', { name: 'Add test' }).click();
    const form = lab.getByRole('dialog', { name: 'Add a test' });
    await form.getByRole('button', { name: 'Save test' }).click();
    await expect(form).toContainText('Enter the test’s name');
    await form.getByLabel('Name', { exact: true }).fill('Complete blood count');
    await form.getByLabel(/^Price/).fill('350');
    await form.getByRole('button', { name: '+ Add a measurement' }).click();
    await form.locator('#c-0-name').fill('Haemoglobin');
    await form.locator('#c-0-unit').fill('g/dL');
    await form.locator('#c-0-low').fill('12');
    await form.locator('#c-0-high').fill('15');
    await shot(lab, 'lab-test-form.png');
    await form.getByRole('button', { name: 'Save test' }).click();
    await expect(lab.getByRole('status')).toContainText('Complete blood count is added.');
    await fitsAt(lab);
  });

  await test.step('the nurse records vitals and says the patient is ready', async () => {
    await nurse.request.post(at(`/visits/${appt.id}/check-in`), { headers: HEADERS, data: { identityConfirmed: true } });
    await nurse.goto(url(`visits/${appt.id}/2`));
    await nurse.getByLabel('BP').fill('118/76');
    await nurse.getByRole('button', { name: 'More vitals' }).click();
    await nurse.getByLabel('Oxygen').fill('97');
    await nurse.getByLabel('Note (optional)').fill('Feels dizzy');
    await shot(nurse, 'nurse-vitals.png');
    await nurse.getByRole('button', { name: 'Save and tell the practitioner' }).click();
    await expect(nurse.getByRole('status').first()).toContainText('is told the patient is ready');
    await fitsAt(nurse);
  });

  await test.step('Today shows the waiting number and "Ready"; the desk calls', async () => {
    await page.goto(url('today'));
    const row = page.locator('.queue-row', { hasText: 'Asha Rao' });
    await expect(row.getByTitle('Queue number')).toHaveText('No. 1');
    await expect(row).toContainText('Ready');
    await row.getByRole('button', { name: 'Call Asha Rao' }).click();
    await expect(page.getByRole('status').first()).toContainText('Number 1, Asha Rao: called.');
    await expect(row).toContainText(/called \d\d:\d\d/);
    await shot(page, 'today-queue.png');
  });

  let order;
  await test.step('the practitioner orders the test without losing the note being written', async () => {
    await page.goto(url(`visits/${appt.id}/2`));
    await expect(page.getByText(/Ready since .*Feels dizzy/)).toBeVisible();
    await expect(page.getByLabel('Oxygen')).toHaveValue('97');
    await page.getByLabel('Chief complaint').fill('Tired for weeks');
    await page.getByRole('button', { name: '+ Order tests' }).click();
    const form = page.getByRole('dialog', { name: 'Order tests for Asha Rao' });
    await form.getByLabel(/Complete blood count/).check();
    await form.getByLabel(/Note for the lab/).fill('Rule out anaemia');
    await form.getByLabel('Urgent').check();
    await form.getByRole('button', { name: 'Order 1 test' }).click();
    await expect(page.getByText('LAB-0001 is sent to the lab.')).toBeVisible();
    await expect(page.getByLabel('Chief complaint')).toHaveValue('Tired for weeks');
    await shot(page, 'visit-consultation.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'visit-phone.png');
    await page.setViewportSize({ width: 1280, height: 860 });
    await fitsAt(page);
  });

  await test.step('a referral to someone outside', async () => {
    await page.getByRole('button', { name: 'Refer', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'Refer Asha Rao' });
    await form.getByRole('button', { name: 'Send referral' }).click();
    await expect(form).toContainText('Write why you refer the patient');
    await form.getByLabel('Refer to').fill('Dr. Iyer');
    await form.getByLabel('Why').fill('Persistent anaemia, please assess');
    await form.getByRole('button', { name: 'Send referral' }).click();
    await expect(page.getByText(/Referral REF-0001 is saved/)).toBeVisible();
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('status').first()).toContainText('Draft saved');
  });

  await test.step('the lab accepts, the nurse collects, the lab enters and releases', async () => {
    await lab.goto(url('lab/orders'));
    await expect(lab.locator('tbody tr')).toContainText(['Urgent']);
    await shot(lab, 'lab-orders.png');
    await fitsAt(lab);
    await lab.getByRole('link', { name: 'LAB-0001' }).click();
    order = new URL(lab.url()).pathname.split('/').pop();
    await lab.getByRole('button', { name: 'Accept order' }).click();
    await expect(lab.getByRole('status')).toContainText('Accepted.');

    await nurse.goto(url('lab/orders'));
    await nurse.getByRole('link', { name: 'LAB-0001' }).click();
    await nurse.getByRole('button', { name: 'Mark as collected' }).click();
    await expect(nurse.getByRole('status')).toContainText('LAB-0001-1');

    await lab.reload();
    await lab.getByRole('button', { name: 'Reject sample LAB-0001-1' }).click();
    const ask = lab.getByRole('dialog', { name: 'Reject sample LAB-0001-1?' });
    await ask.getByRole('button', { name: 'Reject sample' }).click();
    await expect(ask).toContainText('Say what is wrong with the sample');
    await ask.getByRole('group', { name: 'Common answers' }).getByRole('button').first().click();
    await ask.getByRole('button', { name: 'Reject sample' }).click();
    await expect(lab.getByRole('status')).toContainText('collect a new one');
    await lab.getByRole('button', { name: 'Mark as collected' }).click();
    await expect(lab.getByRole('heading', { name: 'Enter results' })).toBeVisible();
    await lab.getByRole('button', { name: 'Send to be checked' }).click();
    await expect(lab.getByText('Enter the result', { exact: true })).toBeVisible();
    await lab.getByLabel('Haemoglobin').fill('9.5');
    await shot(lab, 'lab-results.png');
    await lab.getByRole('button', { name: 'Send to be checked' }).click();
    await expect(lab.getByText('Low', { exact: true })).toBeVisible();
    // The practitioner still has the visit open, with a note being written. The result comes by itself; the note stays.
    const card = page.getByRole('region', { name: 'Lab tests' });
    await expect(card).toContainText('LAB-0001');
    await expect(card).not.toContainText('9.5');
    const writing = page.locator('form textarea').first();
    await writing.fill('Tired for two weeks, still writing');
    await lab.getByRole('button', { name: 'Release results' }).click();
    await expect(lab.getByRole('status')).toContainText('Released.');
    await expect(card.getByText('9.5')).toBeVisible();
    await expect(card.getByText('Low', { exact: true })).toBeVisible();
    await expect(card.getByText('Normal: 12 – 15')).toBeVisible();
    await expect(writing).toHaveValue('Tired for two weeks, still writing');
    await card.scrollIntoViewIfNeeded();
    await shot(page, 'visit-result.png');
    await fitsAt(page);
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(url(`patients/${patient.id}?tab=care`));
    await expect(card.getByText('9.5')).toBeVisible();
    await shot(page, 'record-result.png');
    await card.getByRole('link', { name: 'Review' }).click();
    await expect(page.getByRole('heading', { name: 'Your review' })).toBeVisible();
    await fitsAt(lab);
  });

  await test.step('the practitioner reviews and shares; a correction keeps the old value', async () => {
    await page.goto(url('lab/orders'));
    await page.getByRole('button', { name: /^To review/ }).click();
    await fitsAt(page);
    await page.getByRole('link', { name: 'LAB-0001' }).click();
    await page.getByLabel(/^Note/).fill('Start iron');
    await page.getByRole('button', { name: 'Mark as reviewed' }).click();
    await expect(page.getByRole('status')).toContainText('Marked as reviewed.');
    await page.getByRole('button', { name: 'Share with the patient' }).click();
    await expect(page.getByRole('status')).toContainText('The patient can see it');
    await shot(page, 'lab-order-reviewed.png');
    // The order's details line up: every value starts at the same place, and dates stay on one line.
    const facts = page.getByRole('region', { name: 'Order', exact: true }).locator('.op-facts');
    for (const width of [1920, 390, 1280]) {
      await page.setViewportSize({ width, height: 860 });
      const lefts = await facts.locator('dd').evaluateAll((all) => all.map((d) => { const r = document.createRange(); r.selectNodeContents(d); return Math.round(r.getBoundingClientRect().left); }));
      expect(lefts.length).toBeGreaterThan(5);
      expect(new Set(lefts).size).toBe(1);
      await shot(page, `lab-order-${width}.png`);
    }

    await lab.reload();
    await lab.getByRole('button', { name: 'Correct', exact: true }).click();
    await lab.getByLabel('Haemoglobin').fill('9.8');
    await lab.getByRole('button', { name: 'Save correction' }).click();
    await expect(lab.getByText('Say why the result is corrected')).toBeVisible();
    await lab.getByLabel('Why is it corrected?').fill('Typed wrong');
    await lab.getByRole('button', { name: 'Save correction' }).click();
    await expect(lab.getByRole('status')).toContainText('The correction is saved.');
    await lab.getByText('Before the correction (version 1)').click();
    await expect(lab.getByText('Haemoglobin: 9.5 g/dL')).toBeVisible();
  });

  await test.step('the charge waits on the patient’s next invoice', async () => {
    await page.goto(url(`patients/${patient.id}/invoice`));
    await expect(page.getByRole('group', { name: 'Not billed yet' })).toContainText('Complete blood count');
    await shot(page, 'invoice-charges.png');
    await page.getByRole('button', { name: 'Issue invoice' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Invoice/);
    await expect(page.locator('main, .page').first()).toContainText('Complete blood count');
    await page.goto(url(`patients/${patient.id}?tab=care`));
    await expect(page.getByRole('region', { name: 'Lab tests' })).toContainText('Out of range');
    await expect(page.getByRole('region', { name: 'Referrals' })).toContainText('Dr. Iyer');
    await shot(page, 'record-care.png');
    await fitsAt(page);
  });

  await test.step('the patient sees the corrected result', async () => {
    const email = await patientLogin(MOBILE);
    await q('UPDATE patients SET account_id = (SELECT id FROM patient_accounts WHERE email = $1) WHERE id = $2 AND account_id IS NULL', [email, patient.id]);
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
    const own = await context.newPage();
    expect((await own.request.post(P('/auth/login'), { headers: HEADERS, data: { email, password: PATIENT_PASSWORD } })).ok()).toBe(true);
    await own.goto('/my/bills');
    await own.getByRole('link', { name: 'View Results: Complete blood count' }).click();
    await expect(own.getByText('9.8 g/dL')).toBeVisible();
    await expect(own.getByText('Low', { exact: true })).toBeVisible();
    await shot(own, 'patient-result.png');
    await fitsAt(own, [390]);
    await context.close();
  });

  await test.step('turned off in Setup, the lab leaves the menu and the visit', async () => {
    page.on('dialog', (d) => d.accept());
    await page.goto(url('setup/modules'));
    await shot(page, 'modules.png');
    await page.getByRole('button', { name: 'Turn off Lab and diagnostics' }).click();
    await expect(page.getByRole('button', { name: 'Turn on Lab and diagnostics' })).toBeVisible();
    expect(await menu(page)).not.toContain('Lab orders');
    await page.goto(url(`lab/orders/${order}`));
    await expect(page.getByRole('alert')).toContainText('turned off');
  });
  for (const x of [nurse, lab]) await x.context().close();
});
