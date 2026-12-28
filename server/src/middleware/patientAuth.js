// Patient portal sessions: one cookie for the whole platform (a patient may book with several clinics).
import { config, cookiePath } from '../config.js';
import { query } from '../db.js';
import { sha256 } from '../lib/crypto.js';
import { HttpError } from '../lib/http.js';

export const PATIENT_COOKIE = 'cdd_patient';
export const PATIENT_SESSION_DAYS = 30;

// Lax, not strict: patients arrive from links in SMS, WhatsApp and email and should stay signed in.
export const patientCookieOptions = () => ({ httpOnly: true, sameSite: 'lax', secure: config.isProd, path: cookiePath, maxAge: PATIENT_SESSION_DAYS * 86_400_000 });

/** The signed-in patient account, or null. Sets req.patient. */
export async function loadPatient(req, _res, next) {
  req.patient = null;
  const token = req.cookies?.[PATIENT_COOKIE];
  if (token) {
    const s = (
      await query(
        `SELECT s.id AS session_id, s.expires_at, a.* FROM patient_sessions s JOIN patient_accounts a ON a.id = s.account_id WHERE s.token_hash = $1`,
        [sha256(token)],
      )
    ).rows[0];
    if (s && new Date(s.expires_at) > new Date()) {
      req.patient = s;
      query('UPDATE patient_sessions SET last_seen_at = now() WHERE id = $1', [s.session_id]).catch(() => {});
    } else if (s) {
      await query('DELETE FROM patient_sessions WHERE id = $1', [s.session_id]);
    }
  }
  next();
}

/** Is the account's session still open? Asked while a live stream is open. */
export async function patientStillIn(req) {
  const token = req.cookies?.[PATIENT_COOKIE];
  return !!token && !!(await query('SELECT 1 FROM patient_sessions WHERE token_hash = $1 AND account_id = $2 AND expires_at > now()', [sha256(token), req.patient.id])).rowCount;
}

export function requirePatient(req, _res, next) {
  if (!req.patient) throw new HttpError(401, 'SIGNED_OUT', 'Sign in with your email and password to continue.');
  next();
}
