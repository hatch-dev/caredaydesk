// Photos and files on a staff task: proof of the work, added by the person who does it while the task is theirs to do.
// Checked, scanned and encrypted like patient documents. Seen by whoever may see the task.
import { query, tx } from '../db.js';
import { discardDocument, readDocument, scanDocument, sniffDocument, storeDocument } from '../lib/documentStore.js';
import { conflict, validationError } from '../lib/http.js';
import { deny, isUuid, missing } from '../lib/records.js';
import { load, log } from './tasks.js';

const MOST = 5;
const mayAdd = (t, user) => t.assigned_to === user.id && ['open', 'in_progress'].includes(t.status);

export async function filesOf(t, user) {
  const { rows } = await query(
    `SELECT f.id, f.file_name, f.mime, f.size_bytes, f.uploaded_by, f.created_at, coalesce(u.display_name, u.name) AS who FROM clinic_task_files f LEFT JOIN clinic_users u ON u.id = f.uploaded_by
      WHERE f.task_id = $1 AND f.removed_at IS NULL ORDER BY f.created_at, f.id`, [t.id],
  );
  return rows.map((f) => ({ id: f.id, name: f.file_name, image: f.mime.startsWith('image/'), size: f.size_bytes, by: f.who ?? 'Former staff', at: f.created_at, mine: f.uploaded_by === user.id, canRemove: f.uploaded_by === user.id && mayAdd(t, user) }));
}
/** Has the person who has the task now added proof? */
export const hasProof = async (db, t) => (await db.query('SELECT 1 FROM clinic_task_files WHERE task_id = $1 AND uploaded_by = $2 AND removed_at IS NULL LIMIT 1', [t.id, t.assigned_to])).rowCount > 0;

function checkAdd(t, user) {
  if (t.assigned_to !== user.id) throw deny('adding files to this task');
  if (!mayAdd(t, user)) throw conflict('Files can be added only until the task is done.');
}
/** POST /tasks/:id/files */
export async function addFile(ctx, id, file) {
  const { clinic, user } = ctx;
  checkAdd(await load({ query }, clinic, user, id), user);
  if (!file?.buffer?.length) throw validationError({ file: 'Choose a file' });
  const type = sniffDocument(file.buffer);
  if (!type) throw validationError({ file: 'Upload a PDF, JPG, PNG or WebP file' });
  const scan = await scanDocument(file.buffer);
  const base = String(file.originalname ?? '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 100) || 'photo';
  const stored = storeDocument(file.buffer);
  try {
    return await tx(async (db) => {
      const t = await load(db, clinic, user, id, true);
      checkAdd(t, user);
      if ((await db.query('SELECT count(*)::int AS n FROM clinic_task_files WHERE task_id = $1 AND removed_at IS NULL', [t.id])).rows[0].n >= MOST) throw validationError({ file: `At most ${MOST} files. Remove one first.` });
      const f = (await db.query(
        `INSERT INTO clinic_task_files (clinic_id, task_id, purpose, file_name, mime, size_bytes, sha256, storage_key, iv, auth_tag, scan, uploaded_by) VALUES ($1, $2, 'result', $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, file_name`,
        [clinic.id, t.id, `${base}.${type.ext}`, type.mime, file.buffer.length, stored.sha256, stored.storageKey, stored.iv, stored.authTag, scan, user.id],
      )).rows[0];
      await log(db, ctx, 'file_added', t, { note: f.file_name });
      return { id: f.id, name: f.file_name };
    });
  } catch (err) {
    discardDocument(stored.storageKey);
    throw err;
  }
}
async function fileOf(db, { clinic, user }, id, fileId, lock = false) {
  const t = await load(db, clinic, user, id, lock);
  const f = isUuid(fileId) && (await db.query('SELECT * FROM clinic_task_files WHERE id = $1 AND task_id = $2 AND removed_at IS NULL', [fileId, t.id])).rows[0];
  if (!f) throw missing('file');
  return { t, f };
}
/** GET /tasks/:id/files/:fileId; written in the audit log: a photo may show a patient. */
export async function openFile(ctx, id, fileId) {
  const { t, f } = await fileOf({ query }, ctx, id, fileId);
  const buf = readDocument(f);
  await log(undefined, ctx, 'file_opened', t, { note: f.file_name });
  return { f, buf };
}
/** DELETE /tasks/:id/files/:fileId: your own, until the task is done. */
export async function removeFile(ctx, id, fileId) {
  return tx(async (db) => {
    const { t, f } = await fileOf(db, ctx, id, fileId, true);
    checkAdd(t, ctx.user);
    if (f.uploaded_by !== ctx.user.id) throw deny('removing this file');
    await db.query('UPDATE clinic_task_files SET removed_at = now() WHERE id = $1', [f.id]);
    await log(db, ctx, 'file_removed', t, { note: f.file_name });
    return { ok: true };
  });
}
