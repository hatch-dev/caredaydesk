// Documents on a patient's record (reports, scans, letters). Seeing and opening them follows clinical.view (own: a
// patient the person or the practitioner they assist has seen); adding and removing them needs clinical.write too;
// sharing one into the patient portal needs records.share (own: the same patients). Every open, share and removal is
// in the audit log. Files are checked, optionally virus-scanned and encrypted (lib/documentStore.js).
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { discardDocument, readDocument, scanDocument, sniffDocument, storeDocument } from '../lib/documentStore.js';
import { config } from '../config.js';
import { ownIds } from './desk.js';
import { notify } from './notifications.js';
import { recordShared } from './notifyEvents.js';
import { loadPatient } from './patients.js';

/** A lab order's report is the lab's working copy until the results are released. */
const RELEASED = `(d.lab_order_id IS NULL OR EXISTS (SELECT 1 FROM lab_orders o WHERE o.id = d.lab_order_id AND o.status = 'released'))`;

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const GB = 1024 ** 3;

/** What this person may do with this patient's documents. */
export async function documentAccess(clinic, user, patientId) {
  const p = user.permissions ?? {};
  const scoped = async (v) => {
    if (v === 'all') return true;
    if (v !== 'own') return false;
    return (await query(
      'SELECT EXISTS (SELECT 1 FROM appointments WHERE clinic_id = $1 AND patient_id = $2 AND practitioner_id = ANY($3)) AS t',
      [clinic.id, patientId, await ownIds(user)],
    )).rows[0].t;
  };
  const view = await scoped(p['clinical.view']);
  return { view, upload: view && p['clinical.write'] === true, share: view && (await scoped(p['records.share'])) };
}

const json = (d) => ({
  id: d.id, title: d.title, fileName: d.file_name, mime: d.mime, size: d.size_bytes, uploadedAt: d.created_at, uploadedBy: d.uploaded_by_name ?? null,
  fromPatient: !!d.from_patient, shared: !!d.shared_at, sharedAt: d.shared_at, scanned: d.scan === 'clean', visitId: d.visit_id ?? null, labOrderId: d.lab_order_id ?? null,
});

/**
 * The Documents card of the patient record, or null for someone who can't see clinical documents. With `visitId`:
 * only the attachments of that visit (V02).
 */
export async function listDocuments(clinic, user, patientId, { visitId = null } = {}) {
  const can = await documentAccess(clinic, user, patientId);
  if (!can.view) return null;
  const rows = (await query(
    `SELECT d.*, coalesce(u.display_name, u.name) AS uploaded_by_name FROM patient_documents d LEFT JOIN clinic_users u ON u.id = d.uploaded_by
      WHERE d.clinic_id = $1 AND d.patient_id = $2 AND d.removed_at IS NULL AND ${RELEASED} ${visitId ? 'AND d.visit_id = $3' : ''} ORDER BY d.created_at DESC LIMIT 200`,
    visitId ? [clinic.id, patientId, visitId] : [clinic.id, patientId],
  )).rows;
  return { items: rows.map(json), canUpload: can.upload, canShare: can.share, maxMb: config.documentMaxMb };
}

async function documentOf(clinic, user, patientId, documentId, need) {
  await loadPatient(clinic, user, patientId); // 404 unless this person may see the patient at all
  const can = await documentAccess(clinic, user, patientId);
  if (!can.view) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include this patient’s clinical documents.');
  if (need && !can[need]) {
    throw new HttpError(403, 'FORBIDDEN', need === 'share' ? 'Your role can’t share records with this patient.' : 'Your role can’t add or remove clinical documents.');
  }
  if (documentId === undefined) return { can };
  const d = isUuid(documentId)
    ? (await query(`SELECT d.* FROM patient_documents d WHERE d.id = $1 AND d.clinic_id = $2 AND d.patient_id = $3 AND d.removed_at IS NULL AND ${RELEASED}`, [documentId, clinic.id, patientId])).rows[0]
    : null;
  if (!d) throw new HttpError(404, 'NOT_FOUND', 'That document isn’t on this record.');
  return { can, d };
}

const titleFrom = (name) => String(name ?? '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

/** POST /patients/:id/documents (multipart: file, title?, share?, visitId?: attach it to one of the patient's visits). */
export async function uploadDocument(ctx, patientId, file, body = {}) {
  const { clinic, user } = ctx;
  const { can } = await documentOf(clinic, user, patientId, undefined, 'upload');
  const share = body.share === 'true' || body.share === true;
  if (share && !can.share) throw new HttpError(403, 'FORBIDDEN', 'Your role can’t share records with this patient.');
  let visitId = null;
  if (body.visitId) {
    const visit = isUuid(body.visitId) && (await query('SELECT id FROM visits WHERE id = $1 AND clinic_id = $2 AND patient_id = $3', [body.visitId, clinic.id, patientId])).rows[0];
    if (!visit) throw validationError({ visitId: 'That visit isn’t on this record' });
    visitId = visit.id;
  }
  return saveDocument(ctx, patientId, file, { title: body.title, visitId, share });
}

/** Stores a file a staff member adds to the patient's record. The caller has checked who may (here, or lab.js). */
export async function saveDocument({ clinic, user, ip }, patientId, file, { title: name = '', visitId = null, labOrderId = null, share = false } = {}) {
  return keepDocument({ clinic, ip, by: { actorType: 'clinic_user', actorId: user.id } }, patientId, file, name, async (t, title, doc) => {
    const d = (await t.query(
      `UPDATE patient_documents SET uploaded_by = $2, visit_id = $3, lab_order_id = $5, shared_at = CASE WHEN $4 THEN now() END, shared_by = CASE WHEN $4 THEN $2::uuid END WHERE id = $1 RETURNING *`,
      [doc.id, user.id, visitId, share, labOrderId],
    )).rows[0];
    if (share) await audit({ actorType: 'clinic_user', actorId: user.id, action: 'document.shared', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title, document: d.id } }, t);
    if (share) await recordShared(t, clinic, patientId, 'document', d.id, title);
    return { document: json({ ...d, uploaded_by_name: user.display_name || user.name }) };
  }, visitId ? { visit: visitId } : {});
}

/**
 * Checks a file, scans it for viruses, encrypts and stores it, and adds it to the record within the clinic's storage
 * limit. `finish(t, title, row)` runs in the same transaction and gives the answer; if anything fails the file is discarded.
 */
async function keepDocument({ clinic, ip, by }, patientId, file, name, finish, meta = {}) {
  if (!file?.buffer?.length) throw validationError({ file: 'Choose a file' });
  const type = sniffDocument(file.buffer);
  if (!type) throw validationError({ file: 'Upload a PDF, JPG, PNG or WebP file' });
  const title = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || titleFrom(file.originalname) || 'Document';
  const fileName = `${titleFrom(file.originalname) || 'document'}.${type.ext}`;
  let scan;
  try {
    scan = await scanDocument(file.buffer);
  } catch (err) {
    if (err.code === 'FILE_INFECTED') {
      await audit({ ...by, action: 'document.blocked', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title } });
    }
    throw err;
  }
  const stored = storeDocument(file.buffer);
  try {
    return await tx(async (t) => {
      // One upload at a time per clinic, so two at once can't both squeeze under the storage limit.
      await t.query(`SELECT pg_advisory_xact_lock(hashtext('documents:' || $1))`, [clinic.id]);
      const lim = (await t.query(
        `SELECT s.storage_gb, (SELECT coalesce(sum(size_bytes), 0) FROM patient_documents WHERE clinic_id = $1 AND removed_at IS NULL)::bigint AS used
           FROM clinic_subscriptions s WHERE s.clinic_id = $1`,
        [clinic.id],
      )).rows[0];
      if (lim && Number(lim.used) + file.buffer.length > lim.storage_gb * GB) {
        throw new HttpError(409, 'STORAGE_FULL', by.actorType === 'patient'
          ? 'The clinic can’t take files right now. Bring it to your visit, or ask the clinic.'
          : `The clinic’s ${lim.storage_gb} GB of document storage is full. Remove documents you no longer need, or ask CareDayDesk for a bigger plan.`);
      }
      const d = (await t.query(
        `INSERT INTO patient_documents (clinic_id, patient_id, title, file_name, mime, size_bytes, sha256, storage_key, iv, auth_tag, scan)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
        [clinic.id, patientId, title, fileName, type.mime, file.buffer.length, stored.sha256, stored.storageKey, stored.iv, stored.authTag, scan],
      )).rows[0];
      await audit({ ...by, action: 'document.uploaded', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title, document: d.id, size: d.size_bytes, scan, ...meta } }, t);
      return finish(t, title, d);
    });
  } catch (err) {
    discardDocument(stored.storageKey);
    throw err;
  }
}

const FROM_PATIENT_PER_DAY = 10;
/**
 * POST /portal/records/documents (multipart: file, title?, clinic, patientId): a report the patient sends. It goes on
 * the record of the person it is about, marked as theirs, and stays visible to them; the practitioner they see next
 * (or saw last) is told.
 */
export async function sendFromPatient(account, file, body = {}, ip = null) {
  const c = isUuid(body.patientId) && (await query(
    `SELECT c.*, p.name AS patient FROM patients p JOIN clinic_patients cp ON cp.patient_id = p.id JOIN clinics c ON c.id = cp.clinic_id
      WHERE p.id = $1 AND p.account_id = $2 AND p.removed_at IS NULL AND c.slug = $3 AND c.status = 'active'`,
    [body.patientId, account.id, String(body.clinic ?? '')],
  )).rows[0];
  if (!c) throw validationError({ clinic: 'Choose the clinic to send it to' });
  const today = (await query(
    `SELECT count(*)::int AS n FROM patient_documents d JOIN patients p ON p.id = d.patient_id WHERE p.account_id = $1 AND d.from_patient AND d.created_at > now() - interval '1 day'`, [account.id],
  )).rows[0].n;
  if (today >= FROM_PATIENT_PER_DAY) throw new HttpError(429, 'TOO_MANY', `You can send ${FROM_PATIENT_PER_DAY} files a day. Bring the rest to your visit.`);
  return keepDocument({ clinic: c, ip, by: { actorType: 'patient', actorId: account.id } }, body.patientId, file, body.title, async (t, title, d) => {
    await t.query('UPDATE patient_documents SET from_patient = true, shared_at = now() WHERE id = $1', [d.id]);
    const who = (await t.query(
      `SELECT practitioner_id FROM appointments WHERE clinic_id = $1 AND patient_id = $2 AND status IN ('confirmed', 'arrived', 'in_treatment', 'completed')
        ORDER BY (status = 'confirmed' AND starts_at > now()) DESC, abs(extract(epoch FROM starts_at - now())) LIMIT 1`,
      [c.id, body.patientId],
    )).rows[0];
    if (who) await notify(t, c.id, [who.practitioner_id], { kind: 'document', title: `${c.patient} sent a document`, body: title, path: `patients/${body.patientId}?tab=documents` });
    return { document: { id: d.id, title } };
  }, { by: 'patient' });
}

/** GET /patients/:id/documents/:documentId: the decrypted file, logged. */
export async function openDocument({ clinic, user, ip }, patientId, documentId) {
  const { d } = await documentOf(clinic, user, patientId, documentId);
  const buf = readDocument(d);
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'document.viewed', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title: d.title, document: d.id } });
  return { d, buf };
}

/** POST /patients/:id/documents/:documentId/share { shared }: show it in, or take it out of, the patient portal. */
export async function shareDocument({ clinic, user, ip }, patientId, documentId, body = {}) {
  const { d } = await documentOf(clinic, user, patientId, documentId, 'share');
  const shared = body.shared === true;
  if (shared !== !!d.shared_at) {
    const r = (await query(
      `UPDATE patient_documents SET shared_at = CASE WHEN $2 THEN now() END, shared_by = CASE WHEN $2 THEN $3::uuid END WHERE id = $1 RETURNING *`,
      [d.id, shared, user.id],
    )).rows[0];
    Object.assign(d, r);
    if (shared) await recordShared(null, clinic, patientId, 'document', d.id, d.title);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: shared ? 'document.shared' : 'document.unshared', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title: d.title, document: d.id } });
  }
  return { document: json(d) };
}

/** DELETE /patients/:id/documents/:documentId: off the record and out of the portal; the encrypted file is kept. */
export async function removeDocument({ clinic, user, ip }, patientId, documentId) {
  const { d } = await documentOf(clinic, user, patientId, documentId, 'upload');
  if (d.lab_order_id) throw new HttpError(409, 'LAB_REPORT', 'This report belongs to a released lab result, so it stays on the record.');
  await query('UPDATE patient_documents SET removed_at = now(), removed_by = $2, shared_at = NULL, shared_by = NULL WHERE id = $1', [d.id, user.id]);
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'document.removed', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title: d.title, document: d.id } });
  return { ok: true };
}
