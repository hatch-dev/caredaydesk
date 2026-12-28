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
  shared: !!d.shared_at, sharedAt: d.shared_at, scanned: d.scan === 'clean', visitId: d.visit_id ?? null, labOrderId: d.lab_order_id ?? null,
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

/** Checks, scans, encrypts and stores a file on the patient's record. The caller has checked who may (here, or lab.js). */
export async function saveDocument({ clinic, user, ip }, patientId, file, { title: name = '', visitId = null, labOrderId = null, share = false } = {}) {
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
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'document.blocked', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title } });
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
        throw new HttpError(409, 'STORAGE_FULL', `The clinic’s ${lim.storage_gb} GB of document storage is full. Remove documents you no longer need, or ask CareDayDesk for a bigger plan.`);
      }
      const d = (await t.query(
        `INSERT INTO patient_documents (clinic_id, patient_id, title, file_name, mime, size_bytes, sha256, storage_key, iv, auth_tag, scan, uploaded_by, shared_at, shared_by, visit_id, lab_order_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, CASE WHEN $13 THEN now() END, CASE WHEN $13 THEN $12::uuid END, $14, $15) RETURNING *`,
        [clinic.id, patientId, title, fileName, type.mime, file.buffer.length, stored.sha256, stored.storageKey, stored.iv, stored.authTag, scan, user.id, share, visitId, labOrderId],
      )).rows[0];
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'document.uploaded', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title, document: d.id, size: d.size_bytes, scan, ...(visitId ? { visit: visitId } : {}) } }, t);
      if (share) await audit({ actorType: 'clinic_user', actorId: user.id, action: 'document.shared', clinicId: clinic.id, targetType: 'patient', targetId: patientId, ip, meta: { title, document: d.id } }, t);
      return { document: json({ ...d, uploaded_by_name: user.display_name || user.name }) };
    });
  } catch (err) {
    discardDocument(stored.storageKey);
    throw err;
  }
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
