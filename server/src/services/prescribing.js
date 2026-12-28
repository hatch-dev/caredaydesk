// Less typing when prescribing: the medicines and diagnoses this practitioner has written before (with the dose they
// last used), and saved sets ("Fever, adult"), their own or shared with the clinic. For those who write notes.
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
export const RX_FIELDS = { medicine: 120, dose: 120, frequency: 120, duration: 120, instructions: 200 };

/** The rows of a prescription as sent: empty ones left out, each needs its medicine. */
export function checkPrescription(sent, errors, at = 'prescription') {
  const rows = (Array.isArray(sent) ? sent : []).map((r, i) => Object.fromEntries(Object.entries(RX_FIELDS).map(([k, max]) => {
    const s = String(r?.[k] ?? '').trim();
    if (s.length > max) errors[`${at}.${i}.${k}`] = `Use at most ${max} characters`;
    return [k, s];
  })));
  const used = (r) => Object.values(r).some(Boolean);
  rows.forEach((r, i) => { if (used(r) && !r.medicine) errors[`${at}.${i}.medicine`] = 'Enter the medicine'; });
  const filled = rows.filter(used);
  if (filled.length > 30) errors[at] = 'Up to 30 medicines';
  return filled;
}

function requireWriter(user) {
  if (user.permissions?.['clinical.write'] !== true) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include writing notes and treatment plans.');
}
const setJson = (user) => (s) => ({ id: s.id, name: s.name, items: s.items, shared: s.shared, mine: s.owner_id === user.id, by: s.by_name ?? null });

/** GET /prescribing: { medicines, diagnoses, sets }. */
export async function prescribingHelp(clinic, user) {
  requireWriter(user);
  // From the person's own signed and draft notes only, so a restricted note's diagnosis never shows up for someone else.
  const [past, sets] = await Promise.all([
    query('SELECT prescription, diagnoses FROM visits WHERE clinic_id = $1 AND author_id = $2 ORDER BY updated_at DESC LIMIT 400', [clinic.id, user.id]),
    query(
      `SELECT s.*, coalesce(u.display_name, u.name) AS by_name FROM clinic_rx_sets s JOIN clinic_users u ON u.id = s.owner_id
        WHERE s.clinic_id = $1 AND (s.owner_id = $2 OR s.shared) ORDER BY s.owner_id <> $2, lower(s.name) LIMIT 100`,
      [clinic.id, user.id],
    ),
  ]);
  const medicines = new Map();
  const diagnoses = new Map();
  for (const v of past.rows) {
    for (const r of v.prescription ?? []) {
      const key = r.medicine?.toLowerCase();
      if (!key) continue;
      const m = medicines.get(key) ?? { ...r, n: 0 };
      m.n += 1;
      medicines.set(key, m);
    }
    for (const d of v.diagnoses ?? []) {
      const x = diagnoses.get(d.toLowerCase()) ?? { text: d, n: 0 };
      x.n += 1;
      diagnoses.set(d.toLowerCase(), x);
    }
  }
  const most = (m) => [...m.values()].sort((a, b) => b.n - a.n).slice(0, 150);
  return {
    medicines: most(medicines).map(({ n, ...r }) => r), diagnoses: most(diagnoses).map((d) => d.text), sets: sets.rows.map(setJson(user)),
  };
}

/** POST /prescribing/sets { name, items, shared }: saves a set, or replaces the person's own set of that name. */
export async function saveRxSet({ clinic, user, ip }, body = {}) {
  requireWriter(user);
  const errors = {};
  const name = String(body.name ?? '').trim();
  if (!name) errors.name = 'Give the set a name';
  else if (name.length > 60) errors.name = 'Use at most 60 characters';
  const items = checkPrescription(body.items, errors, 'items');
  if (!items.length) errors.items ??= 'Add at least one medicine first';
  if (Object.keys(errors).length) throw validationError(errors);
  const s = (await query(
    `INSERT INTO clinic_rx_sets (clinic_id, owner_id, name, items, shared) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (clinic_id, owner_id, lower(name)) DO UPDATE SET name = excluded.name, items = excluded.items, shared = excluded.shared, updated_at = now() RETURNING *`,
    [clinic.id, user.id, name, JSON.stringify(items), body.shared === true],
  )).rows[0];
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'visit.rx_set_saved', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { name, medicines: items.length, shared: s.shared } });
  return { set: setJson(user)(s) };
}

/** DELETE /prescribing/sets/:id: the owner's own set. */
export async function removeRxSet({ clinic, user, ip }, id) {
  requireWriter(user);
  const s = isUuid(id) && (await query('DELETE FROM clinic_rx_sets WHERE id = $1 AND clinic_id = $2 AND owner_id = $3 RETURNING name', [id, clinic.id, user.id])).rows[0];
  if (!s) throw new HttpError(404, 'NOT_FOUND', 'That set isn’t one of yours.');
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'visit.rx_set_removed', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { name: s.name } });
  return { ok: true };
}
