// The Documents card on the patient record (R05): add a document, open it, share it with the patient, stop sharing,
// remove it; and the visit's "Share a visit summary with the patient" for someone with records.share.
import { test, expect } from '../support/fixtures.js';
import { one, resetAuthState } from '../support/db.js';
import { enrollAdmin, signInPage } from '../support/flows.js';
import { OWNER_PASSWORD, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { makeBookable } from '../support/portal.js';
import { startScanner, stopScanner } from '../support/scanner.js';

const C = { name: 'QA Docs UI Dental', slug: 'qa-ui-docs', ownerEmail: 'qa-ui-docs-owner@example.test' };
const HEADERS = { 'X-Requested-With': 'caredaydesk' };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
let adminSecret;
let svc;
let patientId;

test.beforeAll(async ({ apiServer }) => {
  await apiServer.restart();
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
  await startScanner();
});
test.beforeEach(async ({ page }) => {
  await removeClinics([C.slug]);
  await signInPage(page, adminSecret);
  const owner = await clinicWithOwner(page.request, C);
  svc = await makeBookable(owner);
  await page.context().clearCookies();
  expect((await page.request.post(`/api/clinic/${C.slug}/auth/login`, { headers: HEADERS, data: { email: C.ownerEmail, password: OWNER_PASSWORD } })).ok()).toBe(true);
  expect((await page.request.post(`/api/clinic/${C.slug}/auth/mfa`, { headers: HEADERS, data: { code: await freshClinicCode(owner.secret, owner.ownerId) } })).ok()).toBe(true);
  const p = await page.request.post(`/api/clinic/${C.slug}/patients`, {
    headers: HEADERS, data: { firstName: 'Priya', lastName: 'Sharma', dateOfBirth: '1990-04-12', gender: 'Female', mobile: '98450 75001', email: 'p9845075001@example.test' },
  });
  expect(p.ok(), await p.text()).toBe(true);
  patientId = (await p.json()).patient.id;
});
test.afterAll(async () => {
  await stopScanner();
  await removeClinics([C.slug]);
});

const shot = (page, name) => page.screenshot({ path: test.info().outputPath(name), fullPage: true, animations: 'disabled' });

test('add, open, share and remove a document on the patient record', async ({ page }) => {
  await page.goto(`/clinic/${C.slug}/patients/${patientId}?tab=documents`);
  const card = page.locator('section', { has: page.getByRole('heading', { name: 'Documents', exact: true }) });
  await expect(card).toContainText('No documents yet.');

  // A file that isn't a PDF or image is refused, with the reason.
  await card.locator('input[type=file]').setInputFiles({ name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('plain text, not a PDF') });
  await expect(card.getByLabel('Title')).toHaveValue('notes');
  await card.getByRole('button', { name: 'Upload' }).click();
  await expect(card.getByRole('alert')).toHaveText('Upload a PDF, JPG, PNG or WebP file.');
  await card.getByRole('button', { name: 'Cancel' }).click();

  await card.locator('input[type=file]').setInputFiles({ name: 'blood_report.pdf', mimeType: 'application/pdf', buffer: PDF });
  await card.getByLabel('Title').fill('Blood report, March');
  await card.getByLabel('Share with the patient').check();
  await shot(page, 'documents-new.png');
  await card.getByRole('button', { name: 'Upload' }).click();
  const row = card.getByRole('listitem').filter({ hasText: 'Blood report, March' });
  await expect(row).toContainText('Shared');
  await expect(card).not.toContainText('No documents yet.');
  await shot(page, 'documents-card.png');

  // Opening it: a new tab with the file.
  const [tab] = await Promise.all([page.context().waitForEvent('page'), row.getByRole('link', { name: 'Blood report, March' }).click()]);
  await tab.close();
  await expect.poll(async () => (await one(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'document.viewed' AND target_id = $1`, [patientId])).n).toBe(1);

  await row.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(row.getByRole('button', { name: 'Share' })).toBeVisible();
  await expect(row).not.toContainText('Shared');

  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'Remove Blood report, March' }).click();
  await expect(card).toContainText('No documents yet.');
});

test('the visit offers sharing a summary, not for a restricted note', async ({ page }) => {
  const walk = await page.request.post(`/api/clinic/${C.slug}/appointments`, { headers: HEADERS, data: { patientId, serviceId: svc.plain.id, mode: 'walk_in' } });
  expect(walk.ok(), await walk.text()).toBe(true);
  const id = (await walk.json()).appointments[0].id;
  await page.goto(`/clinic/${C.slug}/visits/${id}`);
  await expect(page.locator('.visit-steps li.open')).toContainText('Consultation');
  const share = page.getByLabel('Share a visit summary with the patient');
  await expect(share).toBeEnabled();
  await page.getByLabel('Restricted note').check();
  await expect(share).toBeDisabled();
  await expect(page.getByText('A restricted note isn’t shared')).toBeVisible();
});
