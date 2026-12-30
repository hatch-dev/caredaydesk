// Clinic app helpers: a clinic made through the create-clinic API, its owner signed up through the invite,
// and authenticator codes for clinic staff.
import { one, q, sha256 } from './db.js';
import { timeStep, totpAt } from './totp.js';

export const OWNER_PASSWORD = 'Smile-Clinic-2026';
const HEADERS = { 'X-Requested-With': 'caredaydesk' };

/** call(method, url, data) for a Playwright APIRequestContext (page.request or an AdminClient's ctx). */
export const caller = (request) => async (method, url, data) => {
  const res = await request.fetch(url, { method, headers: HEADERS, data, failOnStatusCode: false });
  const json = await res.json().catch(() => null);
  if (res.status() >= 300) throw new Error(`${method} ${url}: ${res.status()} ${JSON.stringify(json)}`);
  return json;
};

/**
 * Creates a clinic as the signed-in admin (request must hold an admin session), then signs its owner up through
 * the invite: password OWNER_PASSWORD and an authenticator. Returns ids and the owner's authenticator secret.
 */
export async function clinicWithOwner(request, { name, slug, ownerEmail, ownerName = 'Dr QA Owner', practitionerType = 'dental', specialties = ['dental'] }) {
  const call = caller(request);
  const { draft } = await call('POST', '/api/drafts', {
    displayName: name, specialties, primarySpecialty: specialties[0], email: 'frontdesk@example.test',
    addressLine: '12, 80 Feet Road', country: 'IN', phone: '+91 80 4123 4510', stateCode: 'KA', city: 'Bengaluru', postalCode: '560038',
  });
  await call('PUT', `/api/drafts/${draft.id}/steps/2`, { slug, taxRegistered: false, invoicePrefix: 'QA-' });
  await call('PUT', `/api/drafts/${draft.id}/steps/3`, { planCode: 'free' });
  await call('PUT', `/api/drafts/${draft.id}/steps/4`, { fullName: ownerName, email: ownerEmail, mobile: '+91 98450 12345', practitionerType });
  const { clinic } = await call('POST', `/api/drafts/${draft.id}/create`, {});

  const owner = await one(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'owner'`, [clinic.id]);
  const { secret, backupCodes } = await acceptInvite(request, owner.id, OWNER_PASSWORD);
  return { clinicId: clinic.id, ownerId: owner.id, secret, backupCodes };
}

/**
 * Accepts a clinic user's open invite as they would: swaps its token for a known one (only its hash is stored), opens
 * the link, sets `password` and an authenticator. Returns the authenticator secret and backup codes.
 */
export async function acceptInvite(request, userId, password) {
  const call = caller(request);
  const token = `qa-${userId}-${Date.now()}-invite-token`;
  await q('UPDATE clinic_invites SET token_hash = $2 WHERE clinic_user_id = $1 AND revoked_at IS NULL AND accepted_at IS NULL', [userId, sha256(token)]);
  const invite = await call('GET', `/api/invites/${token}`);
  // ST-06: the mobile is confirmed first (the code is shown outside production).
  if (invite.mobile && !invite.mobile.verified) {
    const { devCode } = await call('POST', `/api/invites/${token}/mobile-code`, {});
    await call('POST', `/api/invites/${token}/mobile-verify`, { code: devCode });
  }
  const secret = invite.mfa.secret.replace(/\s/g, '');
  const accepted = await call('POST', `/api/invites/${token}/accept`, { password, agree: true, twoStep: 'app', code: totpAt(secret, timeStep()) });
  return { secret, backupCodes: accepted.backupCodes, invite };
}

/** A 6-digit code the server accepts now for this clinic user (each 30-second step is accepted once per user). */
export async function freshClinicCode(secret, userId) {
  for (;;) {
    const { totp_last_counter: last } = await one('SELECT totp_last_counter FROM clinic_users WHERE id = $1', [userId]);
    const now = timeStep();
    const earliest = 30_000 - (Date.now() % 30_000) >= 10_000 ? now - 1 : now;
    const step = Math.max(earliest, last == null ? earliest : Number(last) + 1);
    if (step <= now + 1) return totpAt(secret, step);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

/** Removes the clinics (and everything in them) and their sign-in throttles. */
export async function removeClinics(slugs) {
  await q(`DELETE FROM login_throttle WHERE email LIKE 'clinic:%'`);
  await q(`DELETE FROM clinic_drafts WHERE data->'workspace'->>'slug' = ANY($1) OR clinic_id IN (SELECT id FROM clinics WHERE slug = ANY($1))`, [slugs]);
  // The accounts of the patients they registered, or the same email would count as taken in the next run.
  await q('DELETE FROM patient_accounts WHERE id IN (SELECT p.account_id FROM patients p JOIN clinics c ON c.id = p.clinic_id WHERE c.slug = ANY($1))', [slugs]);
  await q('DELETE FROM clinics WHERE slug = ANY($1)', [slugs]);
}

/** A staff mobile nobody else has, each time it is spread: two people of a clinic can’t share a number. */
let mobiles = 0;
export const STAFF_MOBILE = {
  get mobile() { return `+91 98459 ${String(++mobiles).padStart(5, '0')}`; },
  mobileCountry: 'IN',
};
