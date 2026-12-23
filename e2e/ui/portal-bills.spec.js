// Patient portal Bills & records (P09) in a phone-sized browser: sign in, the balance for the family, pay it online
// through the test checkout, the receipt, then review and accept a proposed treatment plan and open a signed form.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable, removePatients } from '../support/portal.js';

const C = { name: 'QA Bills Smile', slug: 'qa-e2e-bills-ui', ownerEmail: 'qa-bills-ui-owner@example.test' };
const MOBILE = '+91 98450 72003';
let c;
let plan;

freshApiServerPerFile();
test.use({ viewport: { width: 390, height: 844 } });
const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

// eslint-disable-next-line no-unused-vars
test.beforeAll(async ({ apiServer }) => {
  await resetAuthState();
  const { secret } = await enrollAdmin();
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  await makeBookable(c);
  const acc = await one('INSERT INTO patient_accounts (mobile) VALUES ($1) RETURNING id', [MOBILE]);
  const person = async (name, relation) => {
    const p = await one('INSERT INTO patients (account_id, name, relation) VALUES ($1, $2, $3) RETURNING id', [acc.id, name, relation]);
    await q('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2)', [c.clinicId, p.id]);
    return p.id;
  };
  const me = await person('Priya Sharma', 'self');
  const aarav = await person('Aarav Sharma', 'child');
  const bill = async (patientId, number, item, qty, total, paid, daysAgo) => {
    const inv = await one(
      `INSERT INTO invoices (clinic_id, patient_id, number, status, payment_state, subtotal, total, paid, issued_at)
       VALUES ($1, $2, $3, 'issued', $4, $5, $5, $6, now() - make_interval(days => $7)) RETURNING id`,
      [c.clinicId, patientId, number, paid >= total ? 'paid' : paid > 0 ? 'partially_paid' : 'unpaid', total, paid, daysAgo],
    );
    await q('INSERT INTO invoice_items (invoice_id, name, qty, price, amount) VALUES ($1, $2, $3, $4, $5)', [inv.id, item, qty, total / qty, total]);
    if (paid > 0) {
      const r = await one('INSERT INTO receipts (clinic_id, invoice_id, number, total, balance) VALUES ($1, $2, $3, $4, $5) RETURNING id', [c.clinicId, inv.id, `RCP-${number}`, paid, total - paid]);
      await q(`INSERT INTO invoice_payments (clinic_id, invoice_id, receipt_id, method, amount) VALUES ($1, $2, $3, 'cash', $4)`, [c.clinicId, inv.id, r.id, paid]);
    }
  };
  await bill(aarav, 'INV-1042', 'Physio', 3, 2400, 600, 5);
  await bill(me, 'INV-1057', 'Filling', 1, 900, 0, 2);
  await bill(me, 'INV-0988', 'Consultation', 1, 500, 500, 30);
  plan = await one(
    `INSERT INTO treatment_plans (clinic_id, patient_id, title, status, stages)
     VALUES ($1, $2, 'Lower molar care', 'proposed', '[{"no": 1, "title": "Stage 1", "target": ""}, {"no": 2, "title": "Crown", "target": "In 3 weeks"}]') RETURNING id`,
    [c.clinicId, aarav],
  );
  await q(`INSERT INTO treatment_plan_items (plan_id, stage, name, area, price, sort) VALUES ($1, 1, 'Root canal', '36', 4500, 0), ($1, 2, 'Crown', '36', 9500, 0)`, [plan.id]);
  await q(
    `INSERT INTO patient_form_responses (clinic_id, patient_id, form_key, title, version, kind, body, answers, signed_name)
     VALUES ($1, $2, 'consent', 'Dental procedure consent', '1.0', 'consent', 'I agree to the procedure.', $3, 'Priya Sharma')`,
    [c.clinicId, me, JSON.stringify([{ label: 'Any allergies?', type: 'yesno', answer: 'no' }])],
  );
});
test.afterAll(async () => {
  await removeClinics([C.slug]);
  await removePatients([MOBILE]);
});

test('see the family’s bills, pay the balance online, open the receipt, accept a plan', async ({ page }) => {
  await page.goto('/my/bills');
  await page.getByLabel('Mobile number').fill('98450 72003');
  await page.getByRole('button', { name: 'Send code' }).click();
  const code = (await page.getByText(/Development: the code is \d{6}/).textContent()).match(/\d{6}/)[0];
  await page.locator('.otp input').first().fill(code);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Bills & records' })).toBeVisible();
  const balance = page.getByRole('region', { name: `Balance due at ${C.name}` });
  await expect(balance).toContainText('₹2,700');
  await expect(balance).toContainText('2 bills · oldest from');
  await expect(page.getByText('INV-1042 ·')).toBeVisible();
  await expect(page.getByText('Physio ×3 · Aarav Sharma')).toBeVisible();
  await expect(page.getByText('₹1,800 due')).toBeVisible();
  await expect(page.getByText('Treatment plan: Lower molar care')).toBeVisible();
  await expect(page.getByText('Dental procedure consent')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Bills & records' })).toHaveAttribute('aria-current', 'page');
  await shot(page, 'p09-bills.png');

  // One person only.
  await page.getByRole('group', { name: 'Showing for' }).getByRole('button', { name: 'Aarav Sharma' }).click();
  await expect(balance).toContainText('₹1,800');
  await expect(page.getByText('INV-1057 ·')).toHaveCount(0);
  await page.getByRole('group', { name: 'Showing for' }).getByRole('button', { name: 'Everyone' }).click();
  await expect(balance).toContainText('₹2,700');

  // Pay through the test checkout and come back to the bills.
  await balance.getByRole('button', { name: 'Pay ₹2,700 online' }).click();
  await expect(page.getByText(`${C.name} · bill payment`)).toBeVisible();
  await page.getByRole('button', { name: 'Pay successfully' }).click();
  await expect(page).toHaveURL(/\/my\/bills$/);
  await expect(page.getByText('Payment received. Your receipt is with the bill below.')).toBeVisible();
  await expect(page.getByRole('region', { name: /^Balance due/ })).toHaveCount(0);
  await expect(page.getByText(/₹[\d,]+ due/)).toHaveCount(0);

  // The receipt for the filling, paid online.
  const filling = page.locator('.pt-row', { hasText: 'INV-1057' });
  await expect(filling.getByText('Paid')).toBeVisible();
  await filling.getByRole('link', { name: 'Receipt' }).click();
  await expect(page.getByRole('heading', { name: /^Receipt RCP-/ })).toBeVisible();
  await expect(page.getByText('INV-1057 · ₹900')).toBeVisible();
  await expect(page.getByText('Paid in full')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download PDF' })).toBeVisible();
  await shot(page, 'p09-receipt.png');
  await page.getByRole('link', { name: 'Back', exact: true }).click();

  // Review the plan and accept it.
  await page.getByRole('link', { name: 'Review & accept' }).click();
  await expect(page.getByRole('heading', { name: 'Lower molar care' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Stage 2' })).toContainText('Crown');
  await expect(page.getByText('₹14,000').last()).toBeVisible();
  await shot(page, 'p09-plan.png');
  await page.getByRole('button', { name: 'Accept plan' }).click();
  await expect(page).toHaveURL(/\/my\/bills$/);
  await expect(page.getByText(`You accepted “Lower molar care”. ${C.name} will book the next steps with you.`)).toBeVisible();
  await expect(page.getByText('Treatment plan: Lower molar care')).toHaveCount(0);
  expect(await one('SELECT status, accepted_how FROM treatment_plans WHERE id = $1', [plan.id])).toEqual({ status: 'accepted', accepted_how: 'portal' });

  // The signed form.
  await page.getByRole('link', { name: 'View Dental procedure consent' }).click();
  await expect(page.getByText('I agree to the procedure.')).toBeVisible();
  await expect(page.getByText(/^Signed by Priya Sharma on /)).toBeVisible();
});
