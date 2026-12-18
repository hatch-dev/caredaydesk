import { pool } from '../db.js';

/** Append to the platform audit log. Pass a transaction client as db to log inside a transaction. */
export async function audit(
  { actorType = 'admin', actorId = null, action, clinicId = null, targetType = null, targetId = null, meta = {}, ip = null },
  db = pool,
) {
  await db.query(
    `INSERT INTO audit_log (actor_type, actor_id, action, clinic_id, target_type, target_id, meta, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [actorType, actorId, action, clinicId, targetType, targetId == null ? null : String(targetId), meta, ip],
  );
}
