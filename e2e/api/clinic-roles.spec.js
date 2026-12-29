// Roles & permissions through the API (A03.6, A03.8–A03.10): editing a role's permissions and resetting them, custom
// roles (create, invite with, delete), what a manager may and may not change, and role changes that need the owner's
// 2-step code. Permission changes apply at the person's next request.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';

freshApiServerPerFile();

const C = { name: 'QA Roles Clinic', slug: 'qa-e2e-roles', ownerEmail: 'qa-roles-owner@example.test' };
const PASSWORD = 'Roles-Desk-2026!';
const MOBILE = { mobile: '+91 98450 12345', mobileCountry: 'IN' };
let adminSecret;
let c;

const at = (path) => `/api/clinic/${C.slug}${path}`;

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await removeClinics([C.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  // Room for a few staff logins on top of the free plan's one.
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 5 WHERE clinic_id = $1', [c.clinicId]);
});
test.afterAll(() => removeClinics([C.slug]));

async function signInAs(client, email, password, userId, secret) {
  expect((await client.post(at('/auth/login'), { email, password })).status).toBe(200);
  const res = await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, userId) });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return client;
}
const signInOwner = (client) => signInAs(client, C.ownerEmail, OWNER_PASSWORD, c.ownerId, c.secret);

async function invite(client, body) {
  const res = await client.post(at('/staff'), { ...MOBILE, ...body });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.staff.id;
}

/** Invites someone with `role`, has them accept, and returns them signed in with their id and secret. */
async function teammate(owner, newClient, { name, email, role }) {
  const id = await invite(owner, { name, email, role });
  const { secret } = await acceptInvite(owner.ctx, id, PASSWORD);
  return { id, secret, client: await signInAs(await newClient(), email, PASSWORD, id, secret) };
}

test('the owner edits a role, the change applies at once and is logged; reset goes back to the defaults', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const anita = await teammate(owner, newClient, { name: 'Anita R', email: 'qa-roles-anita@example.test', role: 'reception' });
  expect((await anita.client.get(at('/auth/session'))).json.user).toMatchObject({ canManageSetup: false, permissions: expect.objectContaining({ 'billing.discount': 5 }) });

  const bad = await owner.put(at('/staff/roles/reception'), { settings: { 'billing.discount': 150, 'patients.view': 'some' } });
  expect(bad.status).toBe(422);
  expect(bad.error.fields).toEqual({ 'settings.billing.discount': 'Choose one of the options', 'settings.patients.view': 'Choose one of the options' });

  const saved = await owner.put(at('/staff/roles/reception'), { settings: { 'billing.discount': 15, 'billing.refunds': true, 'setup.manage': true }, require2fa: false });
  expect(saved.status).toBe(200);
  expect(saved.json.changed).toEqual([
    'Discount limit: 5% → 15%', 'Approve refunds: Not allowed → Allowed', 'Clinic setup, staff and roles: Not allowed → Allowed', '2-step sign-in: Optional',
  ]);
  expect(saved.json.role).toMatchObject({ require2fa: false, changed: ['billing.discount', 'billing.refunds', 'setup.manage'] });
  // Nothing changed: nothing saved or logged.
  expect((await owner.put(at('/staff/roles/reception'), { settings: { 'billing.discount': 15 } })).json.changed).toEqual([]);

  // Anita's next request has the new permissions: she now manages the clinic.
  const session = (await anita.client.get(at('/auth/session'))).json.user;
  expect(session).toMatchObject({ canManageSetup: true, canManageStaff: true, permissions: expect.objectContaining({ 'billing.discount': 15 }) });
  expect((await anita.client.get(at('/staff'))).status).toBe(200);
  const log = await one(`SELECT actor_id, target_type, meta FROM audit_log WHERE clinic_id = $1 AND action = 'role.updated'`, [c.clinicId]);
  expect(log).toMatchObject({ actor_id: c.ownerId, target_type: 'clinic_role', meta: { role: 'Reception', changed: expect.arrayContaining(['Discount limit: 5% → 15%']) } });

  const reset = await owner.post(at('/staff/roles/reception/reset'));
  expect(reset.json.changed).toHaveLength(4);
  expect(reset.json.role).toMatchObject({ require2fa: true, changed: [] });
  expect((await anita.client.get(at('/staff'))).status).toBe(403);

  // The owner role never changes; unknown roles are a 404.
  const ownerRole = await owner.put(at('/staff/roles/owner'), { settings: { 'billing.discount': 10 } });
  expect(ownerRole.status).toBe(403);
  expect(ownerRole.error.message).toBe('The owner role always has every permission.');
  expect((await owner.get(at('/staff/roles/c_nothere'))).status).toBe(404);
  expect((await owner.get(at('/staff/roles/Bad Key'))).status).toBe(404);
  // Owner and manager always need 2-step sign-in.
  expect((await owner.put(at('/staff/roles/manager'), { require2fa: false })).json.role.require2fa).toBe(true);
});

test('custom roles: copied from another role, used for an invite, bookable ones need a profile, deleted when unused', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  expect((await owner.post(at('/staff/roles'), {})).error.fields).toMatchObject({ name: 'Enter a name for the role', copyFrom: 'Choose a role to copy' });
  expect((await owner.post(at('/staff/roles'), { name: 'Reception', copyFrom: 'reception' })).error.fields.name).toBe('A role with this name already exists. Choose another name.');
  expect((await owner.post(at('/staff/roles'), { name: 'Co-owner', copyFrom: 'owner' })).error.fields.copyFrom).toBe('Custom roles can’t include ownership. Copy another role.');

  const created = await owner.post(at('/staff/roles'), { name: 'Billing desk', description: 'Invoices, payments and collections', copyFrom: 'reception' });
  expect(created.status).toBe(201);
  const key = created.json.key;
  expect(key).toMatch(/^c_[0-9a-f]{10}$/);
  const detail = (await owner.get(at(`/staff/roles/${key}`))).json;
  expect(detail.role).toMatchObject({ name: 'Billing desk', custom: true, people: 0, bookable: false, defaults: null, changed: [] });
  expect(detail.role.settings).toEqual((await owner.get(at('/staff/roles/reception'))).json.role.settings);
  expect(detail.roles.map((r) => r.name)).toEqual(['Owner', 'Clinic manager', 'Practitioner', 'Reception', 'Nurse / assistant', 'Lab / diagnostics', 'Pharmacy and stock', 'Finance / accounts', 'HR', 'Other staff', 'Billing desk']);
  const renamed = await owner.put(at(`/staff/roles/${key}`), { name: 'Billing', settings: { 'appointments.manage': 'none' } });
  expect(renamed.json.changed).toEqual(['Book, reschedule, cancel: All → Not allowed', 'Name: Billing desk → Billing']);
  expect((await owner.post(at(`/staff/roles/${key}/reset`))).error.message).toBe('Custom roles have no default to go back to.');

  // The invite offers it; someone invited with it gets its permissions and label.
  const form = (await owner.get(at('/staff/invite-form'))).json;
  expect(form.roles.map((r) => r.key)).toEqual(['manager', 'practitioner', 'reception', 'nurse', 'lab', 'pharmacy', 'finance', 'hr', 'staff', key]);
  expect(form.roles.find((r) => r.key === key)).toMatchObject({ label: 'Billing', custom: true, allowed: true, bookable: false });
  const raviId = await invite(owner, { name: 'Ravi K', email: 'qa-roles-ravi@example.test', role: key });
  const ravi = (await owner.get(at(`/staff/${raviId}`))).json.staff;
  expect(ravi).toMatchObject({ role: key, roleLabel: 'Billing', customRole: true, isPractitioner: false });
  expect(ravi.access).not.toContain('Book, reschedule, cancel: All');

  // In use: can't be deleted.
  const inUse = await owner.del(at(`/staff/roles/${key}`));
  expect(inUse.status).toBe(409);
  expect(inUse.error.message).toBe('1 person has this role (deactivated people too). Give them another role first.');
  expect((await owner.del(at('/staff/roles/reception'))).error.message).toBe('System roles can’t be deleted. Change their permissions instead.');

  // A bookable custom role: its people need a practitioner profile and take a practitioner seat.
  const visiting = (await owner.post(at('/staff/roles'), { name: 'Visiting consultant', copyFrom: 'practitioner', bookable: true })).json.key;
  const bare = await owner.post(at('/staff'), { name: 'Dr Iyer', email: 'qa-roles-iyer@example.test', role: visiting, ...MOBILE });
  expect(bare.error.fields).toMatchObject({ displayName: 'Enter the name patients see' });

  // Unused: deleted, and logged.
  const spare = (await owner.post(at('/staff/roles'), { name: 'Spare', copyFrom: 'nurse' })).json.key;
  expect((await owner.del(at(`/staff/roles/${spare}`))).json).toEqual({ ok: true });
  expect((await owner.get(at(`/staff/roles/${spare}`))).status).toBe(404);
  expect(await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'role.deleted'`, [c.clinicId])).toMatchObject({ meta: { role: 'Spare' } });
});

test('a manager can manage staff but not managers, their own role, or more than they have', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const kavita = await teammate(owner, newClient, { name: 'Kavita S', email: 'qa-roles-kavita@example.test', role: 'manager' });
  const m = kavita.client;

  // Roles: their own (manager) and the owner's are read-only for them.
  const { roles } = (await m.get(at('/staff/roles'))).json;
  expect(roles.find((r) => r.key === 'manager').editProblem).toBe('You can’t change the role you have yourself. Ask the owner.');
  expect(roles.find((r) => r.key === 'reception').editProblem).toBeNull();
  expect((await m.put(at('/staff/roles/manager'), { settings: { 'billing.discount': 50 } })).status).toBe(403);

  // Up to what they have themselves: managers don't write clinical notes, so they can't give that.
  const over = await m.put(at('/staff/roles/reception'), { settings: { 'clinical.write': true, 'billing.discount': 20 } });
  expect(over.error?.fields, JSON.stringify(over.json)).toEqual({ 'settings.clinical.write': 'You can’t give more than your own role has (Not allowed).' });
  expect((await m.put(at('/staff/roles/reception'), { settings: { 'billing.discount': 20 } })).json.changed).toEqual(['Discount limit: 5% → 20%']);
  // Practitioners write notes, which a manager can't give but may leave; what they may see can be lowered.
  expect((await m.put(at('/staff/roles/practitioner'), { settings: { 'clinical.view': 'own', 'billing.discount': 0 } })).json.changed).toEqual(['Clinical notes and documents: All → Own patients', 'Discount limit: 10% → 0%']);
  const grant = await m.put(at('/staff/roles/nurse'), { settings: { 'setup.manage': true } });
  expect(grant.error.fields['settings.setup.manage']).toBe('Only the owner can let a role manage the clinic.');
  expect((await m.post(at('/staff/roles'), { name: 'Deputy', copyFrom: 'manager' })).error.fields.copyFrom).toBe('Only the owner can create roles that manage the clinic. Copy another role.');
  expect((await m.post(at('/staff/roles'), { name: 'Clinician', copyFrom: 'practitioner' })).error.fields.copyFrom).toBe('Practitioner can do more than your own role (Write notes and treatment plans). Copy another role.');

  // Inviting a manager is for the owner.
  const form = (await m.get(at('/staff/invite-form'))).json;
  expect(form.roles.find((r) => r.key === 'manager')).toMatchObject({ allowed: false, managesClinic: true });
  const check = await m.post(at('/staff/check'), { name: 'Second Manager', email: 'qa-roles-m2@example.test', role: 'manager', ...MOBILE });
  expect(check.error.fields.role).toBe('Only the owner can invite people whose role manages the clinic.');

  // People who manage the clinic (and the owner, and themselves) are changed by the owner only.
  const anitaId = await invite(m, { name: 'Anita R', email: 'qa-roles-anita@example.test', role: 'reception' });
  const anita = (await m.get(at(`/staff/${anitaId}`))).json;
  expect(anita.can).toMatchObject({ changeRole: true, deactivate: true, cancelInvite: true });
  const promote = await m.put(at(`/staff/${anitaId}/role`), { role: 'manager', reason: 'Promotion' });
  expect(promote.status).toBe(403);
  expect(promote.error.message).toBe('Only the owner can give a role that manages the clinic.');
  const ownerByKavita = (await owner.get(at(`/staff/${kavita.id}`))).json;
  expect(ownerByKavita.can.changeRole, 'the owner can change a manager').toBe(true);
  // A second manager, invited by the owner, is out of Kavita's reach.
  const raviId = await invite(owner, { name: 'Ravi M', email: 'qa-roles-ravi@example.test', role: 'manager' });
  const ravi = (await m.get(at(`/staff/${raviId}`))).json;
  expect(ravi.ownerOnly).toBe(true);
  expect(ravi.can).toMatchObject({ changeRole: false, deactivate: false });
  const demote = await m.put(at(`/staff/${raviId}/role`), { role: 'reception', reason: 'Not needed' });
  expect(demote.error.message).toBe('Only the owner can change the role of someone who manages the clinic.');
  expect((await m.post(at(`/staff/${raviId}/deactivate`), { reason: 'left' })).status).toBe(403);
});

test('giving or taking away a manager role needs the owner’s 2-step code; a practitioner can stay bookable', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const neha = await teammate(owner, newClient, { name: 'Neha K', email: 'qa-roles-neha@example.test', role: 'reception' });
  const to = (body) => owner.put(at(`/staff/${neha.id}/role`), body);

  expect((await to({ role: 'manager', reason: 'Runs the clinic from January' })).error.fields.code).toBe('Enter the 6-digit code from your authenticator app');
  expect((await to({ role: 'manager', reason: 'Runs the clinic from January', code: '000000' })).error.fields.code).toBe("That code didn't work. Codes change every 30 seconds.");
  expect((await to({ role: 'reception', reason: 'Same' })).error.fields.role).toBe('They already have this role (Reception).');
  expect((await to({ role: 'owner', reason: 'Hand over' })).error.fields.role).toBe('To hand over the clinic, the owner uses Transfer ownership on their own profile.');

  const ok = await to({ role: 'manager', reason: 'Runs the clinic from January', code: await freshClinicCode(c.secret, c.ownerId) });
  expect(ok.json).toEqual({ changed: ['Role: Clinic manager'] });
  expect((await neha.client.get(at('/auth/session'))).json.user).toMatchObject({ role: 'manager', roleLabel: 'Clinic manager', canManageStaff: true });
  expect(await one(`SELECT meta FROM audit_log WHERE target_id = $1 AND action = 'staff.role_changed'`, [neha.id])).toMatchObject({
    meta: { from: 'Reception', to: 'Clinic manager', reason: 'Runs the clinic from January', confirmedWith: '2-step code' },
  });
  // Taking it away needs the code too.
  expect((await to({ role: 'nurse', reason: 'Back to the ward' })).error.fields.code).toBe('Enter the 6-digit code from your authenticator app');

  // The owner is a practitioner; a manager who sees patients stays bookable when asked to.
  const dr = await invite(owner, {
    name: 'Dr Mehta', email: 'qa-roles-mehta@example.test', role: 'practitioner',
    practitioner: { displayName: 'Dr. Rahul Mehta', specialty: 'dental', registrationNo: 'KMC-58213', showOnline: false },
  });
  const kept = await owner.put(at(`/staff/${dr}/role`), { role: 'nurse', reason: 'Assisting while on light duty', keepProfile: true });
  expect(kept.json.changed).toEqual(['Role: Nurse / assistant']);
  expect((await owner.get(at(`/staff/${dr}`))).json.staff).toMatchObject({ role: 'nurse', isPractitioner: true });
  expect((await owner.get(at('/staff'))).json.seats.practitioners.used, 'still a practitioner seat').toBe(2);
});
