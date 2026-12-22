// Who an "own only" permission covers: the person and the practitioners they assist (a nurse or assistant). A nurse
// with no one ticked assists every practitioner, as the invite and their profile say ("Leave all unticked if they
// assist everyone"); a practitioner's own is just themselves.
import { query } from '../db.js';

/** The practitioner ids (and the person's own id) an "own" scope lets this person see. */
export async function ownIds(user, db = { query }) {
  const r = (await db.query('SELECT clinic_id, role, is_practitioner, assists FROM clinic_users WHERE id = $1', [user.id])).rows[0];
  if (!r) return [user.id];
  const assists = r.assists ?? [];
  if (r.role === 'nurse' && !r.is_practitioner && !assists.length) {
    const all = (await db.query('SELECT id FROM clinic_users WHERE clinic_id = $1 AND is_practitioner', [r.clinic_id])).rows.map((x) => x.id);
    return [user.id, ...all];
  }
  return [user.id, ...assists];
}
