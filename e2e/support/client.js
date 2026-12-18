// One "browser" talking to the API: a Playwright APIRequestContext with its own cookie jar,
// plus the X-Requested-With header the CSRF guard expects (like client/src/api.js sends).
import { request } from '@playwright/test';

export const SESSION_COOKIE = 'cdd_admin';

export class AdminClient {
  constructor(ctx) {
    this.ctx = ctx;
  }

  /** @param {{ cookie?: string }} [opts] start with this session cookie value (e.g. to replay an old one) */
  static async create(baseURL, { cookie } = {}) {
    const host = new URL(baseURL).hostname;
    const storageState = cookie
      ? {
          cookies: [{ name: SESSION_COOKIE, value: cookie, domain: host, path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Strict' }],
          origins: [],
        }
      : undefined;
    return new AdminClient(await request.newContext({ baseURL, storageState }));
  }

  /**
   * @param {object} [opts]
   * @param {any} [opts.body] JSON body
   * @param {string} [opts.raw] raw body text, sent as application/json
   * @param {boolean} [opts.csrf] send the X-Requested-With header (default true)
   * @param {object} [opts.headers] extra request headers
   */
  async req(method, path, { body, raw, csrf = true, headers: extra = {} } = {}) {
    const headers = { ...(csrf ? { 'X-Requested-With': 'caredaydesk' } : {}), ...extra };
    const options = { method, headers, failOnStatusCode: false };
    if (raw !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.data = raw;
    } else if (body !== undefined) {
      options.data = body;
    }
    const started = performance.now();
    const res = await this.ctx.fetch(path, options);
    const ms = performance.now() - started;
    const json = await res.json().catch(() => null);
    const setCookie = res
      .headersArray()
      .filter((h) => h.name.toLowerCase() === 'set-cookie' && h.value.startsWith(`${SESSION_COOKIE}=`))
      .map((h) => h.value)[0];
    return { status: res.status(), json, error: json?.error, headers: res.headers(), setCookie, ms };
  }

  get(path, opts) {
    return this.req('GET', path, opts);
  }

  post(path, body = {}, opts = {}) {
    return this.req('POST', path, { ...opts, body });
  }

  put(path, body = {}, opts = {}) {
    return this.req('PUT', path, { ...opts, body });
  }

  del(path, opts = {}) {
    return this.req('DELETE', path, opts);
  }

  /** Current value of the session cookie in this client's jar, or null. */
  async cookie() {
    const { cookies } = await this.ctx.storageState();
    return cookies.find((c) => c.name === SESSION_COOKIE)?.value ?? null;
  }

  dispose() {
    return this.ctx.dispose();
  }
}
