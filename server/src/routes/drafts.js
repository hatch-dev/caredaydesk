// Create-clinic wizard API (S05–S12). Every step saves into a draft; creation is a separate, all-or-nothing call.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { SERVER_ROOT } from '../config.js';
import { query } from '../db.js';
import { HttpError, clientIp, conflict, notFound } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import {
  STEP_KEYS, createClinicFromDraft, defaultModules, getPlan, reviewChecks, slugAvailability, validateStep,
} from '../services/clinicSetup.js';
import { draftSummary, isUuid } from '../services/overview.js';

const router = Router();
export const UPLOADS_DIR = path.join(SERVER_ROOT, 'uploads');

// Modules aren't chosen in the wizard: they follow the plan and specialties, shown here as the clinic will get them.
const serialize = async (row) => {
  const { modules: _stored, ...data } = row.data;
  const plan = data.plan && data.details ? await getPlan(data.plan.planCode) : null;
  if (plan) data.modules = defaultModules(data.details, plan);
  return { ...draftSummary(row), maxStepCompleted: row.max_step_completed, data, clinicId: row.clinic_id };
};

async function loadDraft(id) {
  if (!isUuid(id)) throw notFound('This draft');
  const row = (await query('SELECT * FROM clinic_drafts WHERE id = $1', [id])).rows[0];
  if (!row) throw notFound('This draft');
  return row;
}

const editable = (row) => {
  if (row.status === 'completed') throw conflict('This clinic was already created.', { clinicId: row.clinic_id });
};

router.get('/workspace-availability', async (req, res) => {
  const slug = String(req.query.slug ?? '').trim().toLowerCase();
  res.json(await slugAvailability(slug, { city: req.query.city ? String(req.query.city) : undefined }));
});

// Step 1 creates the draft.
router.post('/drafts', async (req, res) => {
  const details = await validateStep(1, req.body, {});
  const row = (
    await query(`INSERT INTO clinic_drafts (created_by, data, max_step_completed) VALUES ($1, $2, 1) RETURNING *`, [
      req.admin.id, { details },
    ])
  ).rows[0];
  await audit({ actorId: req.admin.id, action: 'clinic_draft.started', targetType: 'clinic_draft', targetId: row.id, meta: { name: details.displayName }, ip: clientIp(req) });
  res.status(201).json({ draft: await serialize(row) });
});

router.get('/drafts/:id', async (req, res) => {
  res.json({ draft: await serialize(await loadDraft(req.params.id)) });
});

router.put('/drafts/:id/steps/:step', async (req, res) => {
  const step = Number(req.params.step);
  if (!STEP_KEYS[step]) throw notFound('That step');
  const row = await loadDraft(req.params.id);
  editable(row);
  if (step > row.max_step_completed + 1) throw conflict(`Finish step ${row.max_step_completed + 1} first.`);
  const key = STEP_KEYS[step];
  let value = await validateStep(step, req.body, row.data);
  if (step === 1) value = { ...value, logoPath: row.data.details?.logoPath ?? null };
  const updated = (
    await query(
      `UPDATE clinic_drafts
          SET data = jsonb_set(data, $2, $3::jsonb, true),
              max_step_completed = GREATEST(max_step_completed, $4),
              status = 'draft'
        WHERE id = $1 RETURNING *`,
      [row.id, `{${key}}`, JSON.stringify(value), step],
    )
  ).rows[0];
  res.json({ draft: await serialize(updated) });
});

router.delete('/drafts/:id', async (req, res) => {
  const row = await loadDraft(req.params.id);
  editable(row);
  await query('DELETE FROM clinic_drafts WHERE id = $1', [row.id]);
  await audit({ actorId: req.admin.id, action: 'clinic_draft.discarded', targetType: 'clinic_draft', targetId: row.id, ip: clientIp(req) });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- logo (PNG or SVG, up to 2 MB)
export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

export function sniffLogo(buf) {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  const head = buf.subarray(0, 2048).toString('utf8').trimStart().toLowerCase();
  if ((head.startsWith('<?xml') || head.startsWith('<svg') || head.startsWith('<!--')) && head.includes('<svg')) return 'svg';
  return null;
}

router.post('/drafts/:id/logo', upload.single('logo'), async (req, res) => {
  const row = await loadDraft(req.params.id);
  editable(row);
  if (!req.file) throw new HttpError(400, 'NO_FILE', 'Choose a PNG or SVG file.');
  const ext = sniffLogo(req.file.buffer);
  if (!ext) throw new HttpError(400, 'BAD_FILE_TYPE', 'The logo must be a PNG or SVG file.');
  const rel = `logos/${crypto.randomUUID()}.${ext}`;
  fs.mkdirSync(path.join(UPLOADS_DIR, 'logos'), { recursive: true });
  fs.writeFileSync(path.join(UPLOADS_DIR, rel), req.file.buffer);
  const previous = row.data.details?.logoPath;
  const updated = (
    await query(`UPDATE clinic_drafts SET data = jsonb_set(data, '{details,logoPath}', to_jsonb($2::text), true) WHERE id = $1 RETURNING *`, [row.id, rel])
  ).rows[0];
  if (previous) fs.rm(path.join(UPLOADS_DIR, previous), { force: true }, () => {});
  res.json({ draft: await serialize(updated) });
});

router.delete('/drafts/:id/logo', async (req, res) => {
  const row = await loadDraft(req.params.id);
  editable(row);
  const previous = row.data.details?.logoPath;
  const updated = (await query(`UPDATE clinic_drafts SET data = data #- '{details,logoPath}' WHERE id = $1 RETURNING *`, [row.id])).rows[0];
  if (previous) fs.rm(path.join(UPLOADS_DIR, previous), { force: true }, () => {});
  res.json({ draft: await serialize(updated) });
});

// ---------------------------------------------------------------- S11 review & S12 create
router.get('/drafts/:id/checks', async (req, res) => {
  const row = await loadDraft(req.params.id);
  const checks = await reviewChecks(row);
  res.json({ checks, canCreate: !checks.some((c) => c.level === 'error') });
});

// No confirmation boxes any more (terms, pilot): the review checks are all that stand before creation.
router.post('/drafts/:id/create', async (req, res) => {
  const row = await loadDraft(req.params.id);
  editable(row);
  const checks = await reviewChecks(row);
  if (checks.some((c) => c.level === 'error')) {
    throw new HttpError(422, 'CHECKS_FAILED', 'Fix the failed checks before creating the workspace.', { checks });
  }
  const result = await createClinicFromDraft(row.id, req.admin, { ip: clientIp(req) });
  res.status(201).json(result);
});

export default router;
