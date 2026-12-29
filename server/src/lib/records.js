// Small helpers the lab, pharmacy, expense and referral services share.
import { query } from '../db.js';
import { HttpError } from './http.js';
import { PERSON_SETTINGS, granted, personSettings } from './clinicRoles.js';

export const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id ?? ''));
export const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const isDay = (s) => DATE.test(String(s ?? '')) && !Number.isNaN(Date.parse(s)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** Trimmed text, with an error under `field` when it is too long or (with `need`) missing. */
export function textOf(v, max, field, errors, need = null) {
  const s = String(v ?? '').replace(/\r\n/g, '\n').trim();
  if (s.length > max) errors[field] = `Use at most ${max} characters`;
  else if (need && !s) errors[field] = need;
  return s;
}
/** A number of at least `min`, with up to two decimals; '' and null give `empty`, or are refused with `empty: undefined`. */
export function numberOf(v, field, errors, opts = {}) {
  const { min = 0, max = 10_000_000, empty, msg = 'Enter a number' } = opts;
  if (v === '' || v == null) {
    if ('empty' in opts && empty === undefined) errors[field] = msg;
    return empty ?? null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) { errors[field] = msg; return null; }
  return r2(n);
}

/** The next running number of a kind of record: LAB-0001, RX-0002... */
export async function nextNo(t, clinic, kind, prefix) {
  const { rows: [r] } = await t.query(
    `INSERT INTO clinic_counters (clinic_id, kind, period, last) VALUES ($1, $2, 0, 1)
     ON CONFLICT (clinic_id, kind, period) DO UPDATE SET last = clinic_counters.last + 1 RETURNING last`,
    [clinic.id, kind],
  );
  return `${prefix}-${String(r.last).padStart(4, '0')}`;
}

export const perm = (user, key) => user?.permissions?.[key];
export const can = (user, key) => granted(perm(user, key));
export const deny = (what) => new HttpError(403, 'FORBIDDEN', `Your role doesn’t include ${what}.`);
export const missing = (what) => new HttpError(404, 'NOT_FOUND', `We couldn’t find that ${what}.`);

// ---------------------------------------------------------------- modules
/** The parts of the workspace a clinic can turn off (Clinic setup → Modules). On unless turned off. */
export const MODULES = [
  { key: 'lab', label: 'Lab and diagnostics', desc: 'Order tests, collect samples, enter and release results.' },
  { key: 'pharmacy', label: 'Pharmacy and stock', desc: 'Dispense prescriptions, keep stock by batch, order from suppliers.' },
  { key: 'expenses', label: 'Expenses and finance', desc: 'Record and approve expenses, and see them against collections.' },
  { key: 'hr', label: 'HR portal', desc: 'Employee records, leave, shifts, payroll, reviews, hiring and announcements.' },
];
/** Lab and pharmacy follow the visit, so they need clinical records to be on too. */
export const moduleOn = (clinic, key) => clinic.settings?.modules?.[key] !== false && (key === 'expenses' || key === 'hr' || clinic.settings?.clinicalRecords !== false);
export function requireModule(clinic, key) {
  if (!moduleOn(clinic, key)) throw new HttpError(404, 'MODULE_OFF', `${MODULES.find((m) => m.key === key).label} is turned off for this clinic.`);
}

/** Active staff whose role passes `test(settings)`: who to tell about something. Returns their ids. */
export async function staffWho(clinicId, test, db = { query }) {
  const { rows } = await db.query(
    `SELECT u.id, u.role, u.is_practitioner, ${PERSON_SETTINGS} FROM clinic_users u WHERE u.clinic_id = $1 AND u.status = 'active'`,
    [clinicId],
  );
  return rows.filter((u) => test(personSettings(u), u)).map((u) => u.id);
}
export const likeOf = (s) => `%${String(s).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
