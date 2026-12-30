// Staff & roles in the clinic app, through the API: inviting staff (checks, plan seats, the email), what each role may
// do, changing roles, deactivating, password resets and sign-outs, and practitioners' working hours and leave.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn, watchOutbox } from '../support/flows.js';
import { OWNER_PASSWORD, STAFF_MOBILE as MOBILE, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { timeStep, totpAt, wrongCode } from '../support/totp.js';
import { AdminClient } from '../support/client.js';
import { ADMIN, E2E } from '../support/env.js';

freshApiServerPerFile();

// Free plan: 2 practitioner seats (the owner, a dentist, takes one) and 1 staff login besides practitioners.
const C = { name: 'QA Staff Clinic', slug: 'qa-e2e-staff', ownerEmail: 'qa-staff-owner@example.test' };
const OTHER = { name: 'QA Staff Other', slug: 'qa-e2e-staff-other', ownerEmail: 'qa-staff-other-owner@example.test' };
const STAFF_PASSWORD = 'Front-Desk-2026!';
let adminSecret;
let c;

const at = (path) => `/api/clinic/${C.slug}${path}`;
const HOURS = { mon: [{ from: '09:00', to: '13:00' }, { from: '17:00', to: '20:00' }], tue: [{ from: '09:00', to: '13:00' }], wed: [], thu: [{ from: '09:00', to: '13:00' }], fri: [{ from: '09:00', to: '13:00' }], sat: [], sun: [] };

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await removeClinics([C.slug, OTHER.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
    // These tests fill the practitioner seats, so the clinic keeps 2 whatever the Free plan includes.
    await q('UPDATE clinic_subscriptions SET practitioner_seats = 2 WHERE clinic_id = $1', [c.clinicId]);
    await clinicWithOwner(admin.ctx, OTHER);
  } finally {
    await admin.dispose();
  }
});
test.afterAll(() => removeClinics([C.slug, OTHER.slug]));

async function signInAs(client, email, password, userId, secret) {
  expect((await client.post(at('/auth/login'), { email, password })).status).toBe(200);
  const res = await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, userId) });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return client;
}
const signInOwner = (client) => signInAs(client, C.ownerEmail, OWNER_PASSWORD, c.ownerId, c.secret);


/** Invites through the API and returns the new person's id. */
async function invite(owner, body) {
  const res = await owner.post(at('/staff'), { ...MOBILE, ...body });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.staff.id;
}

const dentalServices = async () => (await q(`SELECT id, name FROM clinic_services WHERE clinic_id = $1 AND specialty = 'dental' ORDER BY created_at, name`, [c.clinicId]));
const practitionerBody = async (overrides = {}) => ({
  name: 'Neha Kulkarni', email: 'qa-staff-neha@example.test', role: 'practitioner', ...MOBILE,
  practitioner: {
    displayName: 'Dr. Neha Kulkarni', specialty: 'dental', qualifications: 'BDS, MDS', registrationNo: 'KA-DEN-2019-0412', languages: ['English', 'Kannada', 'english'],
    serviceIds: (await dentalServices()).slice(0, 2).map((s) => s.id), showOnline: true, choosableByName: true, ...overrides,
  },
});

test('the staff list starts with the owner; each role says what it may do', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const list = await owner.get(at('/staff'));
  expect(list.status).toBe(200);
  expect(list.json.staff).toHaveLength(1);
  expect(list.json.staff[0]).toMatchObject({ name: 'Dr QA Owner', role: 'owner', roleLabel: 'Owner', status: 'active', twoStep: true, isPractitioner: true, practitionerLabel: 'Dentist' });
  expect(list.json.seats).toEqual({ practitioners: { used: 1, total: 2 }, staffLogins: { used: 0, total: 1 } });
  expect(list.json.roles.map((r) => r.key)).toEqual(['owner', 'manager', 'practitioner', 'reception', 'nurse', 'lab', 'pharmacy', 'finance', 'hr', 'staff']);

  const { roles } = (await owner.get(at('/staff/roles'))).json;
  expect(roles.map((r) => [r.name, r.people, r.require2fa, r.custom])).toEqual([
    ['Owner', 1, true, false], ['Clinic manager', 0, true, false], ['Practitioner', 0, true, false], ['Reception', 0, true, false], ['Nurse / assistant', 0, true, false],
    ['Lab / diagnostics', 0, true, false], ['Pharmacy and stock', 0, true, false], ['Finance / accounts', 0, true, false], ['HR', 0, true, false], ['Other staff', 0, false, false],
  ]);
  expect(roles.find((r) => r.key === 'owner').editProblem).toBe('The owner role always has every permission.');
  expect(roles.find((r) => r.key === 'practitioner')).toMatchObject({ bookable: true, editProblem: null });
  const settings = async (key) => (await owner.get(at(`/staff/roles/${key}`))).json.role.settings;
  expect(await settings('owner')).toMatchObject({ 'audit.view': true, 'billing.discount': 100, 'clinical.restricted': 'all' });
  expect(await settings('manager')).toMatchObject({ 'setup.manage': true, 'audit.view': true, 'clinical.view': 'all', 'clinical.write': false, 'appointments.urgent': true });
  expect(await settings('reception')).toMatchObject({ 'appointments.manage': 'all', 'billing.invoices': 'full', 'setup.manage': false });
  expect(await settings('practitioner')).toMatchObject({ 'appointments.manage': 'own', 'clinical.view': 'all', 'clinical.restricted': 'author', 'billing.invoices': 'full', 'billing.discount': 10 });
  expect(await settings('nurse')).toMatchObject({ 'clinical.vitals': true, 'clinical.write': false, 'calendar.view': 'own' });

  // The owner's own session carries the permissions the menu follows.
  expect((await owner.get(at('/auth/session'))).json.user).toMatchObject({ canManageStaff: true, permissions: expect.objectContaining({ 'setup.manage': true }) });
});

test('inviting: the details are checked, the email must be free, and each role needs a seat on the plan', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const check = (body) => owner.post(at('/staff/check'), body);

  expect((await check({})).error.fields).toMatchObject({ name: 'Enter their full name', email: 'Enter their work email', mobile: 'Enter their mobile number', role: 'Choose a role' });
  expect((await check({ name: 'A', email: 'x@example.test', role: 'owner' })).error.fields).toMatchObject({ name: 'Enter their full name', role: 'The owner can’t be invited: a clinic has one owner.' });
  expect((await check({ name: 'Anita R', email: 'x@example.test', role: 'c_missing', ...MOBILE })).error.fields.role).toBe('Choose a role');
  const taken = async (email) => (await check({ name: 'Anita R', email, role: 'reception' })).error?.fields?.email;
  expect(await taken(C.ownerEmail.toUpperCase())).toBe('Dr QA Owner already uses this email here.');
  expect(await taken(OTHER.ownerEmail)).toBe('This email already belongs to another clinic workspace. Use a different email.');
  expect(await taken(ADMIN.email)).toBe('This email belongs to a CareDayDesk admin. Use a different email.');
  expect((await check({ name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception', mobile: '98450' })).error.fields.mobile).toBe('Include the country code, starting with +');
  expect((await check({ name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception', mobile: '+91 98450 1234', mobileCountry: 'IN' })).error.fields.mobile).toMatch(/digits|valid/);
  // One mobile per person: the owner's is taken, however it is typed.
  for (const mobile of ['+91 98450 12345', '+919845012345']) {
    expect((await check({ ...{ name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception', mobileCountry: 'IN' }, mobile })).error.fields).toEqual({ mobile: 'Dr QA Owner already uses this mobile here.' });
  }
  expect((await owner.post(at('/staff'), { name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception', mobile: '+91 98450 12345', mobileCountry: 'IN' })).status).toBe(422);
  expect((await check({ name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception', mobile: '+91 98450 12346', mobileCountry: 'IN' })).status).toBe(200);

  const outbox = watchOutbox();
  const res = await owner.post(at('/staff'), { name: 'Anita R', email: 'QA-Staff-Anita@example.test', role: 'reception', mobile: '+91 98450 12346', mobileCountry: 'IN' });
  expect(res.status).toBe(201);
  expect(res.json.staff).toMatchObject({ name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception', status: 'invited', mobile: '+91 98450 12346' });
  expect(res.json.invite).toMatchObject({ status: 'logged', email: 'logged' });
  expect(res.json.invite).toMatchObject({ sms: 'logged' });
  expect(res.json.invite.link, 'people who manage staff can copy the link').toMatch(/\/invite\/[\w-]{20,}$/);
  const mail = outbox.to('qa-staff-anita@example.test');
  expect(mail).toHaveLength(1);
  expect(mail[0]).toContain('Join QA Staff Clinic on CareDayDesk');
  expect(mail[0]).toContain('Dr QA Owner added you to QA Staff Clinic on CareDayDesk as reception.');
  expect(mail[0]).toContain('/invite/');
  expect(mail[0], 'the set-up link is the only link: no sign-in page to click by mistake').not.toMatch(/Sign-in page|\/clinic\/qa-e2e-[\w-]+/);

  // The one staff login on the free plan is now taken; practitioner seats are separate.
  const full = await check({ name: 'Kavya N', email: 'qa-staff-kavya@example.test', role: 'nurse', ...MOBILE });
  expect(full.error.fields.role).toBe('Your plan includes 1 staff login (besides practitioners) and it is in use. Deactivate someone, or ask CareDayDesk to change the plan.');
  expect((await owner.post(at('/staff'), { name: 'Kavya N', email: 'qa-staff-kavya@example.test', role: 'nurse', ...MOBILE })).status).toBe(422);

  // Practitioners need a profile: what patients see, and services of their specialty.
  const bare = await owner.post(at('/staff'), { name: 'Neha Kulkarni', email: 'qa-staff-neha@example.test', role: 'practitioner', ...MOBILE });
  expect(bare.error.fields).toMatchObject({ displayName: 'Enter the name patients see', specialties: 'Choose a specialty', registrationNo: 'Enter the registration number' });
  const noServices = await owner.post(at('/staff'), await practitionerBody({ serviceIds: [] }));
  expect(noServices.error.fields.serviceIds).toBe('Tick the services patients can book them for, or take them off the booking page.');
  const otherSpecialty = await owner.post(at('/staff'), await practitionerBody({ specialty: 'cardiology' }));
  expect(otherSpecialty.error.fields.specialties).toBe('Choose the clinic’s specialties');

  const nehaId = await invite(owner, await practitionerBody());
  const neha = (await owner.get(at(`/staff/${nehaId}`))).json;
  expect(neha.staff.practitioner).toMatchObject({
    displayName: 'Dr. Neha Kulkarni', specialty: 'dental', qualifications: 'BDS, MDS', registrationNo: 'KA-DEN-2019-0412',
    languages: ['English', 'Kannada'], showOnline: true, choosableByName: true, hoursSet: false,
  });
  expect(neha.staff.practitioner.services).toEqual((await dentalServices()).slice(0, 2).map((s) => s.name));
  expect(neha.staff.invitedBy).toBe('Dr QA Owner');
  expect(neha.can).toMatchObject({ resendInvite: true, cancelInvite: true, deactivate: true, passwordReset: false });

  // Both practitioner seats are used now.
  const third = await check({ name: 'Rohan P', email: 'qa-staff-rohan@example.test', role: 'practitioner', ...MOBILE });
  expect(third.error.fields.role).toBe('All 2 practitioner seats on your plan are in use. Deactivate a practitioner, or ask CareDayDesk to add seats.');
  expect((await owner.get(at('/staff'))).json.seats).toEqual({ practitioners: { used: 2, total: 2 }, staffLogins: { used: 1, total: 1 } });

  // The same email can't be invited twice.
  expect((await check({ name: 'Anita Again', email: 'qa-staff-anita@example.test', role: 'manager' })).error.fields.email).toBe('Anita R already uses this email here.');
  // The admin side's activity log shows who was invited.
  const logged = await one(`SELECT actor_type, meta FROM audit_log WHERE clinic_id = $1 AND action = 'staff.invited' AND target_id = $2`, [c.clinicId, nehaId]);
  expect(logged).toMatchObject({ actor_type: 'clinic_user', meta: { name: 'Neha Kulkarni', role: 'Practitioner' } });
});

test('an invited receptionist sets up their account, signs in, and gets reception permissions only', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const anitaId = await invite(owner, { name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception' });
  const { secret, invite: link } = await acceptInvite(owner.ctx, anitaId, STAFF_PASSWORD);
  expect(link.user).toMatchObject({ role: 'reception', roleLabel: 'Reception' });

  const anita = await signInAs(await newClient(), 'qa-staff-anita@example.test', STAFF_PASSWORD, anitaId, secret);
  const session = (await anita.get(at('/auth/session'))).json.user;
  expect(session).toMatchObject({ role: 'reception', roleLabel: 'Reception', canManageStaff: false, canManageSetup: false });
  expect(session.permissions).toMatchObject({ 'patients.view': 'all', 'appointments.manage': 'all', 'billing.invoices': 'full', 'setup.manage': false, 'audit.view': false });
  const denied = await anita.get(at('/staff'));
  expect(denied.status).toBe(403);
  expect(denied.error.message).toBe('Your role doesn’t include Staff & roles. Ask the owner or a manager.');
  expect((await anita.get(at('/alerts'))).json.alerts, 'reception has nothing to set up').toEqual([]);

  const row = (await owner.get(at('/staff'))).json.staff.find((s) => s.id === anitaId);
  expect(row).toMatchObject({ status: 'active', twoStep: true });
  expect(row.lastLoginAt).toBeTruthy();
  const detail = (await owner.get(at(`/staff/${anitaId}`))).json;
  expect(detail.staff).toMatchObject({ signedInDevices: 1, access: expect.arrayContaining(['Invoices and payments: Create and collect', 'View patients: All', 'Discount limit: up to 5%']) });
  expect(detail.can).toMatchObject({ passwordReset: true, signOut: true, changeRole: true, resendInvite: false });

  // From the profile: a reset link to them (not a sign-out), then sign them out everywhere.
  const outbox = watchOutbox();
  const reset = await owner.post(at(`/staff/${anitaId}/password-reset`));
  expect(reset.json).toMatchObject({ email: 'qa-staff-anita@example.test' });
  expect(outbox.to('qa-staff-anita@example.test')[0]).toContain('Dr QA Owner sent you a link to choose a new password');
  expect((await anita.get(at('/home'))).status, 'a reset link alone signs nobody out').toBe(200);
  expect((await owner.post(at(`/staff/${anitaId}/sign-out`))).json).toEqual({ sessions: 1 });
  expect((await anita.get(at('/home'))).status).toBe(401);
});

test('roles change, people are deactivated and reactivated, invites cancelled; the owner and yourself are protected', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const self = await owner.put(at(`/staff/${c.ownerId}/role`), { role: 'manager' });
  expect(self.status).toBe(409);
  expect(self.error.message).toBe("The owner's role can't be changed here.");
  expect((await owner.post(at(`/staff/${c.ownerId}/deactivate`), { reason: 'left' })).status).toBe(409);

  const anitaId = await invite(owner, { name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception' });
  const nehaId = await invite(owner, await practitionerBody());

  // Reception → practitioner needs a practitioner seat: both are taken.
  const noReason = await owner.put(at(`/staff/${anitaId}/role`), { role: 'practitioner', specialty: 'dental' });
  expect(noReason.error.fields.reason).toBe('Say why the role is changing');
  const noSeat = await owner.put(at(`/staff/${anitaId}/role`), { role: 'practitioner', specialty: 'dental', reason: 'Qualified as a hygienist' });
  expect(noSeat.status).toBe(422);
  expect(noSeat.error.fields.role).toMatch(/^All 2 practitioner seats/);

  // Deactivating frees the seat, revokes the invite, and is logged.
  expect((await owner.post(at(`/staff/${nehaId}/deactivate`), { reason: 'leave' })).json).toEqual({ changed: ['Deactivated'] });
  const neha = (await owner.get(at(`/staff/${nehaId}`))).json;
  expect(neha.staff.status).toBe('disabled');
  expect(neha.can).toMatchObject({ reactivate: true, deactivate: false, changeRole: false });
  expect(await one('SELECT count(*)::int AS n FROM clinic_invites WHERE clinic_user_id = $1 AND revoked_at IS NULL', [nehaId])).toEqual({ n: 0 });

  const changed = await owner.put(at(`/staff/${anitaId}/role`), { role: 'practitioner', specialty: 'dental', reason: 'Qualified as a hygienist' });
  expect(changed.json).toEqual({ changed: ['Role: Practitioner'] });
  const anita = (await owner.get(at(`/staff/${anitaId}`))).json.staff;
  expect(anita).toMatchObject({ role: 'practitioner', isPractitioner: true, practitionerLabel: 'Dentist' });
  expect(anita.practitioner.services, 'a new practitioner starts with all services of their specialty').toEqual((await dentalServices()).map((s) => s.name));
  expect((await owner.get(at('/staff'))).json.seats).toEqual({ practitioners: { used: 2, total: 2 }, staffLogins: { used: 0, total: 1 } });

  // Neha can't come back while both seats are in use.
  const back = await owner.post(at(`/staff/${nehaId}/reactivate`));
  expect(back.status).toBe(422);
  expect(back.error.message).toMatch(/^All 2 practitioner seats/);
  // Back to reception without her practitioner profile: her seat becomes a staff login again.
  const backToDesk = await owner.put(at(`/staff/${anitaId}/role`), { role: 'reception', reason: 'Front desk short-staffed', keepProfile: false });
  expect(backToDesk.json).toEqual({ changed: ['Role: Reception'] });
  expect(await one(`SELECT meta FROM audit_log WHERE target_id = $1 AND action = 'staff.role_changed' ORDER BY created_at DESC LIMIT 1`, [anitaId])).toMatchObject({
    meta: { from: 'Practitioner', to: 'Reception', reason: 'Front desk short-staffed', practitionerProfile: 'removed' },
  });
  const reactivated = await owner.post(at(`/staff/${nehaId}/reactivate`));
  expect(reactivated.json, 'never set a password, so back to invited').toEqual({ changed: ['Reactivated'], status: 'invited' });
  expect((await owner.post(at(`/staff/${nehaId}/invite`))).json.invite).toMatchObject({ status: 'logged' });

  // An invite never accepted can be cancelled: the person is removed.
  expect((await owner.del(at(`/staff/${nehaId}/invite`))).json).toEqual({ ok: true });
  expect((await owner.get(at(`/staff/${nehaId}`))).status).toBe(404);
  expect((await owner.get(at('/staff'))).json.staff.map((s) => s.name)).toEqual(['Dr QA Owner', 'Anita R']);
  expect((await owner.get(at('/staff/not-a-uuid'))).status).toBe(404);
});

test('a deactivated person is signed out at once and cannot sign in', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const anitaId = await invite(owner, { name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception' });
  const { secret } = await acceptInvite(owner.ctx, anitaId, STAFF_PASSWORD);
  const anita = await signInAs(await newClient(), 'qa-staff-anita@example.test', STAFF_PASSWORD, anitaId, secret);
  await owner.post(at(`/staff/${anitaId}/deactivate`), { reason: 'left' });
  expect((await anita.get(at('/home'))).status).toBe(401);
  const login = await (await newClient()).post(at('/auth/login'), { email: 'qa-staff-anita@example.test', password: STAFF_PASSWORD });
  expect(login.status).toBe(401);
  // Reactivated, they sign in as before (they had set up their account).
  expect((await owner.post(at(`/staff/${anitaId}/reactivate`))).json.status).toBe('active');
  await signInAs(await newClient(), 'qa-staff-anita@example.test', STAFF_PASSWORD, anitaId, secret);
});

test('2-step sign-in: optional for some roles, set up at sign-in when the role needs it; the invite link can be copied', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const sent = await owner.post(at('/staff'), { name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception', ...MOBILE });
  const anitaId = sent.json.staff.id;
  const token = sent.json.invite.link.split('/invite/')[1];
  const copied = await owner.get(at(`/staff/${anitaId}/invite-link`));
  expect(copied.json.link, 'the copied link is the one sent').toBe(sent.json.invite.link);

  // Reception needs 2-step sign-in by default: "Not now" is refused, and so is not agreeing to confidentiality.
  const guest = await newClient();
  expect((await guest.get(`/api/invites/${token}`)).json).toMatchObject({ twoStepRequired: true, user: { roleLabel: 'Reception' } });
  // ST-06: first the mobile is confirmed with a code by SMS.
  expect((await guest.get(`/api/invites/${token}`)).json.mobile).toEqual({ masked: expect.stringMatching(/•\d{3}$/), verified: false });
  expect((await guest.post(`/api/invites/${token}/accept`, { password: STAFF_PASSWORD, agree: true, twoStep: 'later' })).error.fields).toEqual({ mobileCode: 'Confirm your mobile number first' });
  const sms = await guest.post(`/api/invites/${token}/mobile-code`);
  expect(sms.json.devCode).toMatch(/^\d{6}$/);
  expect((await guest.post(`/api/invites/${token}/mobile-code`)).error.code).toBe('TOO_SOON');
  const badSms = sms.json.devCode === '000000' ? '111111' : '000000';
  expect((await guest.post(`/api/invites/${token}/mobile-verify`, { code: badSms })).error.fields.mobileCode).toMatch(/didn't match/);
  expect((await guest.post(`/api/invites/${token}/mobile-verify`, { code: sms.json.devCode })).json).toEqual({ verified: true });
  expect(await one(`SELECT template, status FROM message_log WHERE template = 'clinic.invite_code' ORDER BY created_at DESC LIMIT 1`)).toEqual({ template: 'clinic.invite_code', status: 'logged' });
  const later = await guest.post(`/api/invites/${token}/accept`, { password: STAFF_PASSWORD, agree: true, twoStep: 'later' });
  expect(later.error.fields).toEqual({ twoStep: 'Your role needs 2-step sign-in. Set it up with your authenticator app.' });
  const noAgree = await guest.post(`/api/invites/${token}/accept`, { password: STAFF_PASSWORD, twoStep: 'later' });
  expect(noAgree.error.fields.agree).toBe('Agree to keep patient information confidential');

  // Made optional for reception, Anita joins with her password only.
  expect((await owner.put(at('/staff/roles/reception'), { require2fa: false })).json.changed).toContain('2-step sign-in: Optional');
  expect((await guest.get(`/api/invites/${token}`)).json.twoStepRequired).toBe(false);
  const joined = await guest.post(`/api/invites/${token}/accept`, { password: STAFF_PASSWORD, agree: true, twoStep: 'later' });
  expect(joined.json).toMatchObject({ backupCodes: [], twoStep: false });
  expect(await one('SELECT status, totp_enabled, confidentiality_agreed_at IS NOT NULL AS agreed, mobile_verified_at IS NOT NULL AS mobile FROM clinic_users WHERE id = $1', [anitaId])).toEqual({ status: 'active', totp_enabled: false, agreed: true, mobile: true });
  expect((await owner.get(at(`/staff/${anitaId}/invite-link`))).error.message, 'nothing to copy once they joined').toBe('They have already joined.');
  expect(await one('SELECT count(*)::int AS n FROM clinic_invites WHERE clinic_user_id = $1 AND token_enc IS NOT NULL', [anitaId]), 'the stored link is gone').toEqual({ n: 0 });

  const easy = await newClient();
  expect((await easy.post(at('/auth/login'), { email: 'qa-staff-anita@example.test', password: STAFF_PASSWORD })).json).toMatchObject({ next: 'done' });
  expect((await easy.get(at('/home'))).status).toBe(200);

  // Required again: her next sign-in stops to set up the authenticator, then she is in, with backup codes.
  await owner.put(at('/staff/roles/reception'), { require2fa: true });
  const strict = await newClient();
  expect((await strict.post(at('/auth/login'), { email: 'qa-staff-anita@example.test', password: STAFF_PASSWORD })).json).toMatchObject({ next: 'mfa_setup' });
  expect((await strict.get(at('/auth/session'))).json).toMatchObject({ stage: 'mfa_setup' });
  expect((await strict.get(at('/home'))).status, 'not in before 2-step is on').toBe(401);
  const { mfa } = (await strict.get(at('/auth/mfa-setup'))).json;
  const secret = mfa.secret.replace(/\s/g, '');
  expect((await strict.get(at('/auth/mfa-setup'))).json.mfa.secret, 'the same QR code on reload').toBe(mfa.secret);
  expect((await strict.post(at('/auth/mfa-setup'), { code: wrongCode(secret) })).error.fields.code).toBe("That code didn't work. Codes change every 30 seconds.");
  const on = await strict.post(at('/auth/mfa-setup'), { code: totpAt(secret, timeStep()) });
  expect(on.json.backupCodes).toHaveLength(10);
  expect((await strict.get(at('/home'))).status).toBe(200);
  expect((await owner.get(at(`/staff/${anitaId}`))).json.staff).toMatchObject({ twoStep: true });
  // From now on she signs in with a code, like everyone else.
  await signInAs(await newClient(), 'qa-staff-anita@example.test', STAFF_PASSWORD, anitaId, secret);
});

test('deactivating needs a reason; a security concern also clears the password and 2-step sign-in', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const anitaId = await invite(owner, { name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception' });
  const { secret } = await acceptInvite(owner.ctx, anitaId, STAFF_PASSWORD);

  expect((await owner.post(at(`/staff/${anitaId}/deactivate`), {})).error.fields.reason).toBe('Choose a reason');
  expect((await owner.post(at(`/staff/${anitaId}/deactivate`), { reason: 'other' })).error.fields.note).toBe('Say why they are being deactivated');
  expect((await owner.get(at(`/staff/${anitaId}`))).json.staff.status, 'nothing happens until the reason is given').toBe('active');

  const done = await owner.post(at(`/staff/${anitaId}/deactivate`), { reason: 'security', note: 'Phone stolen' });
  expect(done.json).toEqual({ changed: ['Deactivated', 'Password and 2-step sign-in cleared'] });
  const detail = (await owner.get(at(`/staff/${anitaId}`))).json;
  expect(detail.staff).toMatchObject({ status: 'disabled', deactivationReason: 'Security concern: Phone stolen' });
  expect(detail.deactivationReasons.map((r) => r.key)).toEqual(['left', 'leave', 'role', 'security', 'other']);
  expect(await one('SELECT password_hash IS NULL AS no_password, totp_enabled FROM clinic_users WHERE id = $1', [anitaId])).toEqual({ no_password: true, totp_enabled: false });
  expect(await one(`SELECT meta FROM audit_log WHERE target_id = $1 AND action = 'staff.deactivated' ORDER BY created_at DESC LIMIT 1`, [anitaId])).toMatchObject({
    meta: { reason: 'Security concern: Phone stolen', reset: 'password and 2-step sign-in' },
  });

  // Back, they need a new invite: the old password and authenticator are gone.
  expect((await owner.post(at(`/staff/${anitaId}/reactivate`))).json).toEqual({ changed: ['Reactivated'], status: 'invited' });
  expect((await owner.get(at(`/staff/${anitaId}`))).json.staff.deactivationReason).toBeNull();
  expect((await owner.get(at(`/staff/${anitaId}/invite-link`))).error.message).toBe('There is no open invite to copy. Resend it to make a new link.');
  expect((await (await newClient()).post(at('/auth/login'), { email: 'qa-staff-anita@example.test', password: STAFF_PASSWORD })).status).toBe(401);
  const resent = (await owner.post(at(`/staff/${anitaId}/invite`))).json.invite;
  expect((await owner.get(at(`/staff/${anitaId}/invite-link`))).json.link).toBe(resent.link);
  const again = await acceptInvite(owner.ctx, anitaId, STAFF_PASSWORD);
  expect(again.secret, 'a new authenticator').not.toBe(secret);
  await signInAs(await newClient(), 'qa-staff-anita@example.test', STAFF_PASSWORD, anitaId, again.secret);
});

test('working hours and leave: inside clinic hours, no overlaps, nothing in the past', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  expect((await owner.get(at(`/staff/${c.ownerId}/hours`))).json.hours).toBeNull();
  await owner.req('PUT', at('/hours'), { body: { hours: HOURS } });
  const nehaId = await invite(owner, await practitionerBody());

  const page = (await owner.get(at(`/staff/${nehaId}/hours`))).json;
  expect(page.practitioner).toMatchObject({ displayName: 'Dr. Neha Kulkarni', practitionerLabel: 'Dentist', schedule: null, status: 'invited' });
  expect(page.services.map((s) => s.name)).toEqual((await dentalServices()).slice(0, 2).map((s) => s.name));
  expect(page.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);

  const outside = await owner.put(at(`/staff/${nehaId}/hours`), { schedule: { ...HOURS, tue: [{ from: '14:00', to: '16:00' }] } });
  expect(outside.error.fields.tue).toBe('Tuesday: 14:00–16:00 is outside clinic hours (09:00–13:00)');
  expect((await owner.put(at(`/staff/${nehaId}/hours`), { schedule: HOURS })).json.changed, 'the first save sets every day').toHaveLength(7);
  expect((await owner.put(at(`/staff/${nehaId}/hours`), { schedule: { ...HOURS, fri: [] } })).json.changed).toEqual(['Friday']);
  await owner.put(at(`/staff/${nehaId}/hours`), { schedule: HOURS });
  expect((await owner.get(at(`/staff/${nehaId}`))).json.staff.practitioner).toMatchObject({ hoursSet: true, workDays: 'Mon, Tue, Thu, Fri' });

  // Dates are worked out in the clinic's time zone; use a Monday a few weeks ahead.
  const ahead = new Date(`${page.today}T00:00:00Z`);
  ahead.setUTCDate(ahead.getUTCDate() + 14 + ((8 - ahead.getUTCDay()) % 7));
  const monday = ahead.toISOString().slice(0, 10);
  const plus = (n) => new Date(Date.parse(`${monday}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const leave = (body) => owner.post(at(`/staff/${nehaId}/leave`), body);

  expect((await leave({ kind: 'leave', startDate: '2020-01-01', endDate: '2020-01-02' })).error.fields.endDate).toBe('These dates are in the past');
  expect((await leave({ kind: 'leave', startDate: plus(2), endDate: plus(1) })).error.fields.endDate).toBe('The last date is before the first');
  expect((await leave({ kind: 'leave', startDate: '2026-02-30', endDate: plus(1) })).error.fields.startDate).toBe('Enter the first date');
  const added = await leave({ kind: 'leave', startDate: monday, endDate: plus(2), note: 'Conference' });
  expect(added.status).toBe(201);
  expect(added.json.leave).toEqual([{ id: added.json.id, startDate: monday, endDate: plus(2), kind: 'leave', sessions: [], note: 'Conference' }]);
  expect((await leave({ kind: 'leave', startDate: plus(2), endDate: plus(4) })).error.fields.startDate).toMatch(/^Overlaps .+ \(leave\)\. Change that one instead\.$/);

  // Changed hours: inside the clinic's hours on the open days (the Saturday and Sunday are closed: skipped).
  const thursday = plus(3);
  const late = await leave({ kind: 'hours', startDate: thursday, endDate: thursday, sessions: [{ from: '10:00', to: '14:00' }] });
  expect(late.error.fields.sessions).toMatch(/^10:00–14:00 is outside clinic hours on Thu .+ \(09:00–13:00\)$/);
  expect((await leave({ kind: 'hours', startDate: plus(5), endDate: plus(6), sessions: [{ from: '10:00', to: '12:00' }] })).error.fields.sessions).toBe('The clinic is closed on these dates');
  expect((await leave({ kind: 'hours', startDate: thursday, endDate: thursday, sessions: [] })).error.fields.sessions).toBe('Add the hours they work on these dates, or choose leave');
  const hours = await leave({ kind: 'hours', startDate: thursday, endDate: thursday, sessions: [{ from: '10:00', to: '12:00' }] });
  expect(hours.status).toBe(201);
  expect(hours.json.leave.map((l) => l.kind)).toEqual(['leave', 'hours']);

  // Change the leave to one day, then remove it.
  const changed = await owner.put(at(`/staff/${nehaId}/leave/${added.json.id}`), { kind: 'leave', startDate: monday, endDate: monday });
  expect(changed.json.leave[0]).toMatchObject({ startDate: monday, endDate: monday });
  expect((await owner.req('DELETE', at(`/staff/${nehaId}/leave/${added.json.id}`))).json.leave.map((l) => l.kind)).toEqual(['hours']);
  expect((await owner.req('DELETE', at(`/staff/${nehaId}/leave/${added.json.id}`))).status).toBe(404);
  expect((await owner.get(at(`/staff/${nehaId}`))).json.staff.practitioner.leave).toHaveLength(1);
});

test('practitioner profile and photo: changes are listed, only real images are taken', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const services = await dentalServices();
  const save = (body) => owner.put(at(`/staff/${c.ownerId}/profile`), body);
  const current = (await owner.get(at(`/staff/${c.ownerId}`))).json.staff.practitioner;
  expect(current).toMatchObject({ displayName: 'Dr QA Owner', specialty: 'dental', registrationNo: '' });
  expect(current.services, 'the owner starts with every service of their specialty').toEqual(services.map((s) => s.name));

  const body = { displayName: 'Dr. QA Owner', specialty: 'dental', qualifications: 'BDS', registrationNo: 'KA-1', languages: ['English'], serviceIds: [services[0].id], showOnline: true, choosableByName: false };
  expect((await save(body)).json.changed).toEqual(['Display name', 'Qualifications', 'Registration no.', 'Languages', 'Services', 'Choose by name']);
  expect((await save(body)).json.changed).toEqual([]);
  expect((await save({ ...body, showOnline: false, serviceIds: [] })).json.changed).toEqual(['Services', 'Booking page']);

  const upload = (name, mimeType, buffer) => owner.ctx.fetch(at(`/staff/${c.ownerId}/photo`), {
    method: 'POST', headers: { 'X-Requested-With': 'caredaydesk' }, multipart: { photo: { name, mimeType, buffer } }, failOnStatusCode: false,
  });
  const fake = await upload('photo.png', 'image/png', Buffer.from('not really a png'));
  expect(fake.status()).toBe(400);
  expect((await fake.json()).error.message).toBe('The photo must be a JPG, PNG or WebP file.');
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const ok = await upload('photo.png', 'image/png', png);
  expect(ok.status()).toBe(200);
  const { photoUrl } = await ok.json();
  expect(photoUrl).toMatch(/^\/uploads\/photos\/[0-9a-f-]+\.png$/);
  expect((await owner.get(at('/staff'))).json.staff[0].photoUrl).toBe(photoUrl);
  expect((await owner.req('DELETE', at(`/staff/${c.ownerId}/photo`))).json).toEqual({ photoUrl: null });
});

test('alerts: setup steps for the owner, and expired staff invites', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  const keys = async () => (await owner.get(at('/alerts'))).json.alerts.map((a) => a.key);
  expect(await keys()).toEqual(['setup:profile_hours', 'setup:rooms', 'setup:schedules', 'setup:staff_invited', 'setup:booking_published']);
  const anitaId = await invite(owner, { name: 'Anita R', email: 'qa-staff-anita@example.test', role: 'reception' });
  expect(await keys()).not.toContain('setup:staff_invited');
  await q(`UPDATE clinic_invites SET expires_at = now() - interval '1 minute' WHERE clinic_user_id = $1`, [anitaId]);
  const alerts = (await owner.get(at('/alerts'))).json.alerts;
  expect(alerts.at(-1)).toEqual({ key: `invite:${anitaId}`, title: 'Invite to Anita R expired', detail: 'Resend it so they can set up their account.', path: `staff/${anitaId}` });
  expect((await owner.get(at('/staff'))).json.staff[1].invite).toMatchObject({ expired: true });
});

test('a practitioner can have more than one specialty: services of each, a title for each, offered in the service editor', async ({ newClient }) => {
  const owner = await signInOwner(await newClient());
  await q(`UPDATE clinics SET specialties = ARRAY['dental', 'physiotherapy'] WHERE id = $1`, [c.clinicId]);
  const [physio] = await q(`INSERT INTO clinic_services (clinic_id, specialty, name, duration_min) VALUES ($1, 'physiotherapy', 'QA physio session', 45) RETURNING id`, [c.clinicId]);
  const save = (body) => owner.put(at(`/staff/${c.ownerId}/profile`), body);
  const services = await dentalServices();
  const body = { displayName: 'Dr. QA Owner', specialties: ['dental', 'physiotherapy'], registrationNo: 'KA-1', serviceIds: [services[0].id, physio.id], showOnline: true };
  try {
    expect((await save({ ...body, specialties: ['dental', 'cardiology'] })).error.fields).toEqual({ specialties: 'Choose the clinic’s specialties' });
    expect((await save({ ...body, specialties: [] })).error.fields).toMatchObject({ specialties: 'Choose a specialty' });
    expect((await save({ ...body, specialties: ['dental'] })).error.fields, 'services must be of their specialties').toEqual({
      serviceIds: 'Choose services of their specialty. Reload the page if the list changed.',
    });
    expect((await save(body)).json.changed).toContain('Specialty');
    const staff = (await owner.get(at(`/staff/${c.ownerId}`))).json.staff;
    expect(staff).toMatchObject({ specialty: 'dental', specialties: ['dental', 'physiotherapy'], practitionerLabel: 'Dentist, Physiotherapist' });
    expect(staff.practitioner).toMatchObject({ specialtyLabel: 'Dentistry, Physiotherapy' });
    expect(staff.practitioner.services).toEqual([services[0].name, 'QA physio session']);
    const form = (await owner.get(at(`/services/${physio.id}`))).json;
    expect(form.practitioners.find((p) => p.id === c.ownerId).specialties).toEqual(['dental', 'physiotherapy']);
    expect((await owner.put(at(`/services/${physio.id}`), { ...form.service, price: 500, practitionerIds: [c.ownerId] })).status, 'offered by a practitioner of both').toBe(200);

    expect((await save({ ...body, specialties: ['physiotherapy', 'dental'] })).json.changed, 'the main specialty (first) changes their title').toEqual(['Specialty']);
    expect((await owner.get(at(`/staff/${c.ownerId}`))).json.staff.practitionerLabel).toBe('Physiotherapist, Dentist');
  } finally {
    await save({ ...body, specialties: ['dental'], serviceIds: services.map((s) => s.id) });
    await q('DELETE FROM clinic_services WHERE id = $1', [physio.id]);
    await q(`UPDATE clinics SET specialties = ARRAY['dental'] WHERE id = $1`, [c.clinicId]);
  }
});
