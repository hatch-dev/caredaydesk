// What the clinic keeps on a patient's record and chooses to share, through the API: documents (checked by their
// bytes, virus-scanned, encrypted on disk, opened only by those who see clinical records, every open logged), sharing
// them and visit summaries into the patient portal (records.share; never the clinical notes or a restricted note),
// and System health reporting backups, the virus scanner and message channels as they are.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, makeBookable, removePatients, signInPatient } from '../support/portal.js';
import { EICAR, scanner, startScanner, stopScanner } from '../support/scanner.js';

freshApiServerPerFile();

const C = { name: 'QA Docs Dental', slug: 'qa-e2e-docs', ownerEmail: 'qa-docs-owner@example.test' };
const at = (p) => `/api/clinic/${C.slug}${p}`;
const MOBILES = ['+91 98450 74001', '+91 98450 74002'];
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
let adminSecret;
let c;
let svc;

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
  await startScanner();
});
test.beforeEach(async () => {
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
});
test.afterAll(async () => {
  await stopScanner();
  await removeClinics([C.slug]);
  await removePatients(MOBILES);
});

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}
async function staff(newClient, ownerClient, role, email, mobile) {
  const res = await ownerClient.post(at('/staff'), { name: `QA ${role}`, email, role, mobile, mobileCountry: 'IN' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Docs-Desk-2026');
  expect((await client.post(at('/auth/login'), { email, password: 'Docs-Desk-2026' })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) })).status).toBe(200);
  return client;
}
/** A patient of the clinic who has a portal account (signed in on `portal`). */
async function portalPatient(newClient, mobile, name) {
  const portal = await newClient();
  await signInPatient(portal, mobile.replace('+91 ', ''));
  const acc = await one('SELECT id FROM patient_accounts WHERE mobile = $1', [mobile]);
  const p = await one(`INSERT INTO patients (account_id, name, relation) VALUES ($1, $2, 'self') RETURNING id`, [acc.id, name]);
  await q('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2)', [c.clinicId, p.id]);
  return { portal, patientId: p.id };
}
const upload = (client, patientId, { name = 'blood_report.pdf', mimeType = 'application/pdf', buffer = PDF, title, share } = {}) =>
  client.ctx.fetch(at(`/patients/${patientId}/documents`), {
    method: 'POST', failOnStatusCode: false, headers: { 'X-Requested-With': 'caredaydesk' },
    multipart: { ...(title != null ? { title } : {}), ...(share ? { share: 'true' } : {}), file: { name, mimeType, buffer } },
  }).then(async (r) => ({ status: r.status(), json: await r.json().catch(() => null) }));
const open = async (client, url) => {
  const r = await client.ctx.get(url, { failOnStatusCode: false });
  return { status: r.status(), headers: r.headers(), body: await r.body() };
};
const records = async (portal) => (await portal.get(P('/bills'))).json.records;

test('documents: checked, scanned, encrypted, opened by clinicians only, shared and unshared, removed', async ({ newClient }) => {
  const doc = await owner(newClient);
  const { portal, patientId } = await portalPatient(newClient, MOBILES[0], 'Priya Sharma');
  const other = (await portalPatient(newClient, MOBILES[1], 'Rahul Verma')).portal;

  // Only real PDFs and images, by their bytes (a renamed text file is refused), within the size limit, virus-free.
  expect((await upload(doc, patientId, { name: 'notes.pdf', buffer: Buffer.from('just some text pretending') })).json.error.fields).toEqual({ file: 'Upload a PDF, JPG, PNG or WebP file' });
  expect((await upload(doc, patientId, { buffer: Buffer.concat([PDF, Buffer.alloc(2 * 1024 * 1024)]) })).status).toBe(413);
  const infected = await upload(doc, patientId, { buffer: Buffer.concat([PDF, Buffer.from(EICAR)]) });
  expect(infected.json.error.code).toBe('FILE_INFECTED');
  expect(await one(`SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action = 'document.blocked'`, [c.clinicId])).toEqual({ n: 1 });
  expect(await one('SELECT count(*)::int AS n FROM patient_documents WHERE clinic_id = $1', [c.clinicId])).toEqual({ n: 0 });

  // The upload: titled from the file name unless given, encrypted on disk, scanned.
  const before = scanner.scans;
  const up = await upload(doc, patientId);
  expect(up.status, JSON.stringify(up.json)).toBe(201);
  expect(up.json.document).toMatchObject({ title: 'blood report', fileName: 'blood report.pdf', mime: 'application/pdf', size: PDF.length, shared: false, scanned: true });
  expect(scanner.scans).toBe(before + 1);
  const row = await one('SELECT storage_key, sha256 FROM patient_documents WHERE id = $1', [up.json.document.id]);
  const onDisk = fs.readFileSync(path.join(E2E.documentsDir, row.storage_key));
  expect(onDisk.includes(Buffer.from('%PDF'))).toBe(false);
  expect(onDisk.includes(Buffer.from('Catalog'))).toBe(false);
  const scan = (await upload(doc, patientId, { name: 'xray.png', mimeType: 'image/png', buffer: PNG, title: 'X-ray, lower right' })).json.document;
  expect(scan).toMatchObject({ title: 'X-ray, lower right', mime: 'image/png' });

  // On the record, newest first, for the owner (who may add and share).
  let rec = (await doc.get(at(`/patients/${patientId}`))).json;
  expect(rec.documents).toMatchObject({ canUpload: true, canShare: true, maxMb: 2 });
  expect(rec.documents.items.map((d) => d.title)).toEqual(['X-ray, lower right', 'blood report']);

  // Opening it: the original bytes, never cached or type-guessed, and logged.
  const file = await open(doc, at(`/patients/${patientId}/documents/${up.json.document.id}`));
  expect(file.status).toBe(200);
  expect(file.body.equals(PDF)).toBe(true);
  expect(file.headers).toMatchObject({ 'content-type': 'application/pdf', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' });
  expect(file.headers['content-disposition']).toContain('inline; filename="blood report.pdf"');
  expect((await open(doc, at(`/patients/${patientId}/documents/${up.json.document.id}?download=1`))).headers['content-disposition']).toMatch(/^attachment;/);
  const png = await open(doc, at(`/patients/${patientId}/documents/${scan.id}`));
  expect(png.headers['content-security-policy']).toContain("default-src 'none'");
  expect(await one(`SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action = 'document.viewed'`, [c.clinicId])).toEqual({ n: 3 });

  // Reception sees the patient but not their clinical documents, and can't add, open or share one.
  const desk = await staff(newClient, doc, 'reception', 'qa-docs-desk@example.test', '+91 98450 74101');
  expect((await desk.get(at(`/patients/${patientId}`))).json.documents).toBeNull();
  expect((await open(desk, at(`/patients/${patientId}/documents/${up.json.document.id}`))).status).toBe(403);
  expect((await upload(desk, patientId)).status).toBe(403);
  expect((await desk.post(at(`/patients/${patientId}/documents/${up.json.document.id}/share`), { shared: true })).status).toBe(403);

  // Not in the portal until shared; then only for this patient's account.
  expect(await records(portal)).toEqual([]);
  expect((await open(portal, P(`/records/documents/${up.json.document.id}`))).status).toBe(404);
  expect((await doc.post(at(`/patients/${patientId}/documents/${up.json.document.id}/share`), { shared: true })).json.document.shared).toBe(true);
  expect((await records(portal)).map((r) => [r.type, r.title, r.clinic])).toEqual([['document', 'blood report', C.name]]);
  const mine = await open(portal, P(`/records/documents/${up.json.document.id}`));
  expect(mine.status).toBe(200);
  expect(mine.body.equals(PDF)).toBe(true);
  expect(await one(`SELECT meta->>'by' AS by FROM audit_log WHERE actor_type = 'patient' AND action = 'document.viewed' AND clinic_id = $1`, [c.clinicId])).toEqual({ by: 'patient' });
  expect(await records(other)).toEqual([]);
  expect((await open(other, P(`/records/documents/${up.json.document.id}`))).status).toBe(404);
  expect((await open(portal, P(`/records/documents/${scan.id}`))).status).toBe(404); // the other document isn't shared

  // Shared on upload, in one go; unsharing takes it out of the portal.
  const letter = (await upload(doc, patientId, { name: 'referral.pdf', title: 'Referral letter', share: true })).json.document;
  expect(letter.shared).toBe(true);
  expect((await records(portal)).map((r) => r.title).sort()).toEqual(['Referral letter', 'blood report']);
  expect((await doc.post(at(`/patients/${patientId}/documents/${letter.id}/share`), { shared: false })).json.document.shared).toBe(false);
  expect((await records(portal)).map((r) => r.title)).toEqual(['blood report']);

  // Removing: off the record and out of the portal; the encrypted file is kept for the record.
  expect((await doc.del(at(`/patients/${patientId}/documents/${up.json.document.id}`))).status).toBe(200);
  rec = (await doc.get(at(`/patients/${patientId}`))).json;
  expect(rec.documents.items.map((d) => d.title)).toEqual(['Referral letter', 'X-ray, lower right']);
  expect(await records(portal)).toEqual([]);
  expect((await open(doc, at(`/patients/${patientId}/documents/${up.json.document.id}`))).status).toBe(404);
  expect(fs.existsSync(path.join(E2E.documentsDir, row.storage_key))).toBe(true);
  const actions = (await q(`SELECT action FROM audit_log WHERE clinic_id = $1 AND action LIKE 'document.%' AND action <> 'document.viewed' ORDER BY created_at, id`, [c.clinicId])).map((r) => r.action);
  expect(actions.sort()).toEqual(['document.blocked', 'document.removed', 'document.shared', 'document.shared', 'document.unshared', 'document.uploaded', 'document.uploaded', 'document.uploaded'].sort());

  // The clinic's storage limit counts documents; a full plan refuses more.
  await q('UPDATE clinic_subscriptions SET storage_gb = 0 WHERE clinic_id = $1', [c.clinicId]);
  expect((await upload(doc, patientId)).json.error.code).toBe('STORAGE_FULL');
  await q('UPDATE clinic_subscriptions SET storage_gb = 5 WHERE clinic_id = $1', [c.clinicId]);

  // With the scanner down, nothing is stored unchecked.
  await stopScanner();
  try {
    expect((await upload(doc, patientId)).json.error.code).toBe('SCAN_UNAVAILABLE');
  } finally {
    await startScanner();
  }
});

test('visit summaries: shared by records.share once signed, never the notes or a restricted note', async ({ newClient }) => {
  const doc = await owner(newClient);
  const { portal, patientId } = await portalPatient(newClient, MOBILES[0], 'Priya Sharma');
  const walk = await doc.post(at('/appointments'), { patientId, serviceId: svc.withDeposit.id, mode: 'walk_in' });
  expect(walk.status, JSON.stringify(walk.json)).toBe(201);
  const id = walk.json.appointments[0].id;
  const V = (p = '') => at(`/visits/${id}${p}`);
  expect((await doc.get(V())).json.can.share).toBe(true);

  const notes = {
    complaint: 'Pain lower right', history: 'Private history', notes: 'Internal: anxious, discuss fees', diagnoses: ['Dental caries, 46'],
    prescription: [{ medicine: 'Amoxicillin', dose: '500 mg', frequency: '3 times a day', duration: '5 days' }], shareSummary: true,
  };
  expect((await doc.post(V('/notes'), notes)).status).toBe(200);
  // Shared, but not signed yet: nothing in the portal.
  expect(await records(portal)).toEqual([]);
  const visitId = (await one('SELECT id FROM visits WHERE appointment_id = $1', [id])).id;
  expect((await portal.get(P(`/records/visits/${visitId}`))).status).toBe(404);

  const sign = await doc.post(V('/sign'), { items: [{ serviceId: svc.withDeposit.id, done: true, area: '46' }], note: 'Went well', consentOnFile: true });
  expect(sign.status, JSON.stringify(sign.json)).toBe(200);
  const list = await records(portal);
  expect(list.map((r) => [r.type, r.title])).toEqual([['visit', `Visit summary: ${svc.withDeposit.name}`]]);
  const summary = await portal.get(P(`/records/visits/${visitId}`));
  expect(summary.status).toBe(200);
  expect(summary.json.summary).toMatchObject({
    service: svc.withDeposit.name, practitioner: 'Dr. QA Owner', clinic: C.name, patient: 'Priya Sharma', diagnoses: ['Dental caries, 46'],
    prescription: [{ medicine: 'Amoxicillin', dose: '500 mg', frequency: '3 times a day', duration: '5 days' }],
  });
  expect(summary.json.summary.procedures).toHaveLength(1);
  const text = JSON.stringify(summary.json);
  for (const secret of ['Internal', 'Private history', 'Pain lower right', 'Went well']) expect(text).not.toContain(secret);

  // Stopped (after signing, by someone with records.share): gone from the portal, and logged.
  expect((await doc.post(V('/share'), { shared: false })).json.shareSummary).toBe(false);
  expect(await records(portal)).toEqual([]);
  expect((await doc.post(V('/share'), { shared: true })).json.shareSummary).toBe(true);
  expect((await records(portal))).toHaveLength(1);
  const logged = (await q(`SELECT action FROM audit_log WHERE clinic_id = $1 AND action LIKE 'visit.summary_%' ORDER BY created_at, id`, [c.clinicId])).map((r) => r.action);
  expect(logged).toEqual(['visit.summary_shared', 'visit.summary_unshared', 'visit.summary_shared']);

  // Reception has no records.share: can't share or stop sharing.
  const desk = await staff(newClient, doc, 'reception', 'qa-docs-desk2@example.test', '+91 98450 74102');
  expect((await desk.post(V('/share'), { shared: false })).status).toBe(403);

  // A restricted note is never shared, whatever the tick box says.
  const walk2 = await doc.post(at('/appointments'), { patientId, serviceId: svc.plain.id, mode: 'walk_in' });
  const id2 = walk2.json.appointments[0].id;
  await doc.get(at(`/visits/${id2}`));
  expect((await doc.post(at(`/visits/${id2}/notes`), { ...notes, restricted: true })).status).toBe(200);
  expect(await one('SELECT share_summary FROM visits WHERE appointment_id = $1', [id2])).toEqual({ share_summary: false });
  expect((await doc.post(at(`/visits/${id2}/share`), { shared: true })).json.error.code).toBe('RESTRICTED');
});

test('System health: backups, restore test, virus scanner and message channels as they are', async () => {
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    const dir = path.dirname(E2E.backupStatusFile);
    fs.rmSync(dir, { recursive: true, force: true });
    let h = (await admin.get('/api/system-health')).json;
    expect(h.sms).toEqual({ mode: 'dev-log', ok: null });
    expect(h.whatsapp).toEqual({ mode: 'dev-log', ok: null });
    expect(h.virusScan).toEqual({ mode: 'ClamAV', ok: true });
    expect(h.backups).toMatchObject({ configured: true, ok: false, error: 'No backup has finished yet' });
    expect(typeof h.documents.count).toBe('number');

    fs.mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString();
    fs.writeFileSync(E2E.backupStatusFile, JSON.stringify({ ok: true, finishedAt: now, dbBytes: 1000, filesBytes: 500, keepDays: 14, offsite: null }));
    h = (await admin.get('/api/system-health')).json;
    expect(h.backups).toMatchObject({ configured: true, ok: false, lastOk: true, lastAt: now, dbBytes: 1000, restoreTestAt: null });

    fs.writeFileSync(path.join(dir, 'restore-test.json'), JSON.stringify({ restoreTestOk: true, restoreTestAt: now }));
    expect((await admin.get('/api/system-health')).json.backups).toMatchObject({ ok: true, restoreTestOk: true });

    // A backup two days old is no longer up to date.
    fs.writeFileSync(E2E.backupStatusFile, JSON.stringify({ ok: true, finishedAt: new Date(Date.now() - 48 * 3_600_000).toISOString() }));
    expect((await admin.get('/api/system-health')).json.backups.ok).toBe(false);

    await stopScanner();
    try {
      expect((await admin.get('/api/system-health')).json.virusScan).toEqual({ mode: 'ClamAV not answering', ok: false });
    } finally {
      await startScanner();
    }
  } finally {
    await admin.dispose();
  }
});
