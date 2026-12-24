export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code;
    // Only when the server named fields: screens show the message itself when there are none.
    const fields = body?.error?.fields;
    this.fields = fields && Object.keys(fields).length ? fields : undefined;
    this.data = body?.error || {};
  }
}

/** The path the app is served under: "" at the root of a domain, or e.g. "/caredaydesk" (set by BASE_PATH at build time). */
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');

let unauthorizedHandler = () => {};
export const onUnauthorized = (fn) => {
  unauthorizedHandler = fn;
};

export let lastActivityAt = Date.now();

/** fetch wrapper: JSON in/out, CSRF header, ApiError on failure, global handling of expired sessions. */
export async function api(path, { method = 'GET', body, form, headers: extra, background = false } = {}) {
  // A page refreshing itself is not someone using it: neither side counts it against signing out when idle.
  const headers = { 'X-Requested-With': 'caredaydesk', ...(background && { 'X-Background': '1' }), ...extra };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (!background) lastActivityAt = Date.now();
  let res;
  try {
    res = await fetch(`${BASE}/api${path}`, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, { error: { code: 'NETWORK', message: "Can't reach the server. Check your connection and try again." } });
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = new ApiError(res.status, data);
    // The clinic app (/clinic/...) handles its own sign-outs: see clinic/session.jsx.
    if (res.status === 401 && !path.startsWith('/auth/') && !path.startsWith('/invites/') && !path.startsWith('/clinic/') && !path.startsWith('/portal/')) unauthorizedHandler(err);
    throw err;
  }
  return data;
}
