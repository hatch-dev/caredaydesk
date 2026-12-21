// The platform's backups, from the status files deploy/backup.sh and deploy/restore-test.sh write
// (admin System health, and the clinic's Audit & data page).
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

/** The last backup and restore test, from the files deploy/backup.sh and deploy/restore-test.sh write. */
export function backupStatus() {
  if (!config.backupStatusFile) return { configured: false, ok: config.isProd ? false : null };
  let s;
  try {
    s = JSON.parse(fs.readFileSync(config.backupStatusFile, 'utf8'));
  } catch {
    return { configured: true, ok: false, error: 'No backup has finished yet' };
  }
  let r = {};
  try {
    r = JSON.parse(fs.readFileSync(path.join(path.dirname(config.backupStatusFile), 'restore-test.json'), 'utf8'));
  } catch { /* not run yet */ }
  s = { ...s, restoreTestAt: r.restoreTestAt, restoreTestOk: r.restoreTestOk };
  const ageH = (at) => (at ? (Date.now() - new Date(at).getTime()) / 3_600_000 : Infinity);
  const fresh = s.ok === true && ageH(s.finishedAt) < 26;
  const restoreFresh = s.restoreTestOk === true && ageH(s.restoreTestAt) < 8 * 24;
  return {
    configured: true, ok: fresh && restoreFresh, lastAt: s.finishedAt ?? null, lastOk: s.ok === true, error: s.error || null,
    dbBytes: s.dbBytes ?? null, filesBytes: s.filesBytes ?? null, keepDays: s.keepDays ?? null, offsite: s.offsite ?? null,
    restoreTestAt: s.restoreTestAt ?? null, restoreTestOk: s.restoreTestOk ?? null,
  };
}
