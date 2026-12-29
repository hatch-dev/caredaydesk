// A clinic with one person per role, for the HR tests: signed in through sessions made in the database.
import { expect } from './fixtures.js';
import { one, q, resetAuthState, sha256 } from './db.js';
import { enrollAdmin, signIn } from './flows.js';
import { clinicWithOwner, removeClinics } from './clinic.js';
import { AdminClient } from './client.js';
import { E2E } from './env.js';

const TZ = 'Asia/Kolkata';
export const day = (n = 0) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: TZ });
export const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ from: '09:00', to: '18:00' }]]));
const ROLES = { hr: 'hr', manager: 'manager', doctor: 'practitioner', reception: 'reception', nurse: 'nurse', lab: 'lab', pharmacy: 'pharmacy', finance: 'finance', staff: 'staff' };
export const PDF = { name: 'paper.pdf', type: 'application/pdf', bytes: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF') };

export async function hrClinic(key) {
  const slug = `qa-e2e-hr-${key}`;
  await resetAuthState();
  await removeClinics([slug]);
  const { secret } = await enrollAdmin();
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  const c = await clinicWithOwner(admin.ctx, { name: `QA HR ${key}`, slug, ownerEmail: `qa-hr-${key}-owner@example.test` });
  await q('UPDATE clinics SET opening_hours = $2 WHERE id = $1', [c.clinicId, WEEK]);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 30 WHERE clinic_id = $1', [c.clinicId]);
  const ids = { owner: c.ownerId };
  const tokens = {};
  for (const [name, role] of Object.entries(ROLES)) {
    ids[name] = (await one(
      `INSERT INTO clinic_users (clinic_id, name, email, role, status, is_practitioner, practitioner_type, activated_at) VALUES ($1, $2, $3, $4, 'active', $5, CASE WHEN $5 THEN 'dental' END, now() - interval '90 days') RETURNING id`,
      [c.clinicId, `QA ${name}`, `qa-hr-${key}-${name}@example.test`, role, role === 'practitioner'])).id;
  }
  for (const [name, id] of Object.entries(ids)) {
    tokens[name] = `qa-hr-${key}-${id}`;
    await q(`INSERT INTO clinic_sessions (token_hash, clinic_id, clinic_user_id, stage, expires_at) VALUES ($1, $2, $3, 'active', now() + interval '2 hours')`, [sha256(tokens[name]), c.clinicId, id]);
  }
  const call = async (who, method, path, body, file) => {
    const headers = { Cookie: `cdd_clinic=${tokens[who]}`, 'X-Requested-With': 'caredaydesk', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0' };
    let payload;
    if (file) {
      payload = new FormData();
      for (const [k, v] of Object.entries(body ?? {})) payload.append(k, String(v));
      payload.append('file', new Blob([file.bytes], { type: file.type }), file.name);
    } else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(`${E2E.apiUrl}/api/clinic/${slug}${path}`, { method, headers, body: payload });
    const json = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : null;
    return { status: res.status, json, fields: json?.error?.fields };
  };
  const ok = async (...args) => { const r = await call(...args); expect(r.status, `${args[1]} ${args[2]}: ${JSON.stringify(r.json)}`).toBeLessThan(300); return r.json; };
  /** A browser window with this person signed in, on their page of the clinic. */
  const page = async (browser, who, path = 'dashboard') => {
    const context = await browser.newContext({ baseURL: E2E.webUrl });
    await context.addCookies([{ name: 'cdd_clinic', value: tokens[who], url: E2E.webUrl }]);
    const p = await context.newPage();
    p.setDefaultTimeout(15_000);
    p.open = (to) => p.goto(`/clinic/${slug}/${to}`);
    await p.open(path);
    return p;
  };
  return {
    slug, clinicId: c.clinicId, ids, call, ok, page, get: (who, path) => ok(who, 'GET', path),
    status: async (...args) => (await call(...args)).status,
    /** Titles of the notifications someone has, newest first. */
    told: async (who) => (await q('SELECT title FROM clinic_notifications WHERE user_id = $1 ORDER BY created_at DESC, id DESC', [ids[who]])).map((r) => r.title),
    done: async () => { await admin.dispose(); await removeClinics([slug]); },
  };
}
