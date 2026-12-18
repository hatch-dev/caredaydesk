// My visits and Treatment plans in the browser: the practitioner's day with the last visit and plan, day navigation,
// opening a visit; the plans list with its filters, search and Open going to the plan step.
import { test, expect } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';

const C = { name: 'QA Clinical UI Dental', slug: 'qa-ui-clinical', ownerEmail: 'qa-ui-clinical-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let owner;
let svc;

const todayIn = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async ({ page }) => {
  await removeClinics([C.slug]);
  await signInPage(page, adminSecret);
  owner = await clinicWithOwner(page.request, C);
  svc = await makeBookable(owner);
  await q(`UPDATE clinics SET timezone = 'Asia/Kolkata' WHERE id = $1`, [owner.clinicId]);
  await page.context().clearCookies();
  expect((await page.request.post(at('/auth/login'), { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(at('/auth/mfa'), { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
});
test.afterAll(() => removeClinics([C.slug]));

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

async function patient(name, alerts = []) {
  const p = await one(`INSERT INTO patients (clinic_id, name, date_of_birth) VALUES ($1, $2, '1990-04-12') RETURNING id`, [owner.clinicId, name]);
  await q('INSERT INTO clinic_patients (clinic_id, patient_id, alerts) VALUES ($1, $2, $3)', [owner.clinicId, p.id, JSON.stringify(alerts)]);
  return p.id;
}
async function appt(patientId, date, time, status, visit = null) {
  const a = await one(
    `INSERT INTO appointments (clinic_id, patient_id, service_id, practitioner_id, starts_at, ends_at, busy_until, status, source)
     VALUES ($1, $2, $3, $4, ($5 || ' ' || $6)::timestamp AT TIME ZONE 'Asia/Kolkata', ($5 || ' ' || $6)::timestamp AT TIME ZONE 'Asia/Kolkata' + interval '30 minutes',
             ($5 || ' ' || $6)::timestamp AT TIME ZONE 'Asia/Kolkata' + interval '30 minutes', $7, 'desk') RETURNING id`,
    [owner.clinicId, patientId, svc.plain.id, owner.ownerId, date, time, status],
  );
  if (visit) await q(`INSERT INTO visits (clinic_id, appointment_id, patient_id, diagnoses, signed_at) VALUES ($1, $2, $3, $4, now())`, [owner.clinicId, a.id, patientId, JSON.stringify(visit)]);
  return a.id;
}

test('my day with history and plans, then the plans list', async ({ page }) => {
  const today = todayIn('Asia/Kolkata');
  const priya = await patient('Priya Sharma', [{ id: 'a1', kind: 'allergy', text: 'Penicillin' }]);
  const ravi = await patient('Ravi Kumar');
  const past = await appt(priya, addDays(today, -10), '10:00', 'completed', ['Pulpitis, 46']);
  await appt(ravi, today, '09:30', 'arrived');
  await appt(priya, today, '15:00', 'confirmed');
  const plan = await one(`INSERT INTO treatment_plans (clinic_id, patient_id, title, status, created_by) VALUES ($1, $2, 'Lower molar care', 'accepted', $3) RETURNING id`, [owner.clinicId, priya, owner.ownerId]);
  await q(`INSERT INTO treatment_plan_items (plan_id, name, price, status, sort) VALUES ($1, 'Root canal', 4500, 'done', 0), ($1, 'Crown', 9500, 'planned', 1)`, [plan.id]);
  const braces = await one(`INSERT INTO treatment_plans (clinic_id, patient_id, title, status, created_by) VALUES ($1, $2, 'Braces', 'proposed', $3) RETURNING id`, [owner.clinicId, ravi, owner.ownerId]);
  await q(`INSERT INTO treatment_plan_items (plan_id, name, price) VALUES ($1, 'Fitting', 30000)`, [braces.id]);

  await page.goto(`/clinic/${C.slug}`);
  await page.locator('.clinic-nav').getByRole('link', { name: 'My visits' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('My visits');
  await expect(page.locator('.page-head .sub')).toHaveText('2 patients · 2 to see · 1 waiting · 0 done');
  const rows = page.locator('table.my-visits tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('09:30–10:00');
  await expect(rows.nth(0)).toContainText('Ravi Kumar');
  await expect(rows.nth(0)).toContainText('First visit');
  await expect(rows.nth(1)).toContainText('Allergy: Penicillin');
  await expect(rows.nth(1)).toContainText('Pulpitis, 46');
  await expect(rows.nth(1)).toContainText('Lower molar care · 1 of 2 done');
  await expect(rows.nth(1)).toContainText('Next: Crown');
  await expect(rows.nth(1).getByRole('link', { name: /Open visit/ })).toHaveCount(0); // not checked in yet
  await shot(page, 'my-visits.png');

  // The day of the earlier visit, then back to today.
  for (let i = 0; i < 10; i++) await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0).getByRole('link', { name: 'Open visit: Priya Sharma' })).toHaveText('View');
  await page.getByRole('button', { name: 'Today' }).click();
  await expect(rows).toHaveCount(2);
  await rows.nth(0).getByRole('link', { name: 'Open visit: Ravi Kumar' }).click();
  await expect(page).toHaveURL(/\/visits\/[0-9a-f-]+$/);

  // Treatment plans: open ones by default, the patient-waiting filter, search, and Open at the plan step.
  await page.locator('.clinic-nav').getByRole('link', { name: 'Treatment plans' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Treatment plans');
  await expect(page.locator('.page-head .sub')).toHaveText('2 open · 1 waiting for the patient');
  const planRows = page.locator('table tbody tr');
  await expect(planRows).toHaveCount(2);
  const molar = planRows.filter({ hasText: 'Lower molar care' });
  await expect(molar).toContainText('1 of 2');
  await expect(molar).toContainText('₹14,000');
  await expect(molar).toContainText('₹4,500 done');
  await expect(molar).toContainText('Accepted');
  await shot(page, 'treatment-plans.png');
  await page.getByRole('button', { name: 'Waiting for patient (1)' }).click();
  await expect(planRows).toHaveCount(1);
  await expect(planRows.first()).toContainText('Braces');
  await page.getByRole('button', { name: 'Open (2)' }).click();
  await page.getByRole('searchbox', { name: 'Search plans' }).fill('priya');
  await expect(planRows).toHaveCount(1);
  await planRows.first().getByRole('link', { name: 'Open plan: Priya Sharma' }).click();
  await expect(page).toHaveURL(new RegExp(`/visits/${past}/3$`));
});
