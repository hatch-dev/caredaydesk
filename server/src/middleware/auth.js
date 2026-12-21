import { config, cookiePath } from '../config.js';
import { query } from '../db.js';
import { sha256 } from '../lib/crypto.js';
import { HttpError } from '../lib/http.js';

export const SESSION_COOKIE = 'cdd_admin';

export const sessionCookieOptions = () => ({
  httpOnly: true,
  sameSite: 'strict',
  secure: config.isProd,
  path: cookiePath,
  // No maxAge: a browser-session cookie. "Keep me signed in" is not offered on the admin panel.
});

/** Loads the admin session from the cookie. Returns null, { expired: true } or the session row. */
export async function loadSession(req) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  const { rows } = await query(
    `SELECT s.*, a.email, a.name, a.role, a.is_active, a.totp_enabled
       FROM admin_sessions s JOIN admins a ON a.id = s.admin_id
      WHERE s.token_hash = $1`,
    [sha256(token)],
  );
  const s = rows[0];
  if (!s) return null;
  const now = Date.now();
  const idleExpired = s.stage === 'active' && now - new Date(s.last_seen_at).getTime() > config.sessionIdleMinutes * 60_000;
  if (!s.is_active || new Date(s.expires_at).getTime() < now || idleExpired) {
    await query('DELETE FROM admin_sessions WHERE id = $1', [s.id]);
    return { expired: true };
  }
  return s;
}

export const publicAdmin = (s) => ({ id: s.admin_id ?? s.id, email: s.email, name: s.name, role: s.role });

function requireStage(stage) {
  return async (req, _res, next) => {
    const s = await loadSession(req);
    if (!s || s.expired) {
      throw new HttpError(
        401,
        s?.expired ? 'SESSION_EXPIRED' : 'UNAUTHENTICATED',
        s?.expired ? 'Your session ended after 15 minutes idle. Sign in again.' : 'Sign in to continue.',
      );
    }
    if (s.stage !== stage) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    req.session = s;
    req.admin = publicAdmin(s);
    if (stage === 'active') await query('UPDATE admin_sessions SET last_seen_at = now() WHERE id = $1', [s.id]);
    next();
  };
}

export const requireAdmin = requireStage('active');
export const requirePendingMfa = requireStage('mfa_pending');

/** Blocks cross-site form posts: every state-changing API call must carry this custom header. */
export function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-requested-with') !== 'caredaydesk') {
    throw new HttpError(403, 'CSRF', 'Request blocked. Reload the page and try again.');
  }
  next();
}
