// Clinic setup → Modules: the Lab, Pharmacy and Expenses parts of the workspace, on or off. Turning one off hides it
// and refuses its requests; what was recorded stays, and is there again when it is turned back on.
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { validationError } from '../lib/http.js';
import { MODULES } from '../lib/records.js';

export async function saveModules({ clinic, user, ip }, body) {
  const before = clinic.settings?.modules ?? {};
  const next = { ...before };
  for (const m of MODULES) {
    if (body?.[m.key] === undefined) continue;
    if (typeof body[m.key] !== 'boolean') throw validationError({ [m.key]: 'Choose on or off' });
    next[m.key] = body[m.key];
  }
  const changed = MODULES.filter((m) => (before[m.key] !== false) !== (next[m.key] !== false)).map((m) => `${m.label} ${next[m.key] === false ? 'off' : 'on'}`);
  if (changed.length) {
    await query(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{modules}', $2::jsonb), updated_at = now() WHERE id = $1`, [clinic.id, JSON.stringify(next)]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section: 'Modules', changed } });
  }
  return { changed };
}
