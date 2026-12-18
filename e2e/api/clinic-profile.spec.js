// S13: what was set when the clinic was created can be changed later, section by section, with the wizard's rules.
// Workspace name, country, currency and data region stay locked.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';

freshApiServerPerFile();

const SLUG = 'qa-e2e-profile';
const NAME = 'QA Profile Clinic';
let secret;

async function cleanUp() {
  await q("DELETE FROM clinic_drafts WHERE data->'workspace'->>'slug' = $1", [SLUG]);
  await q('DELETE FROM clinics WHERE slug = $1', [SLUG]);
}
test.beforeAll(async () => {
  await resetAuthState();
  ({ secret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await resetAuthState();
  await cleanUp();
});
test.afterAll(cleanUp);

async function createClinic(admin) {
  const ok = (res) => {
    expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
    return res.json;
  };
  const { draft } = ok(await admin.post('/api/drafts', {
    displayName: NAME, specialties: ['dental'], primarySpecialty: 'dental', email: 'frontdesk@example.test',
    addressLine: '12, 80 Feet Road', country: 'IN', phone: '+91 80 4123 4510', stateCode: 'KA', city: 'Bengaluru', postalCode: '560038',
  }));
  ok(await admin.req('PUT', `/api/drafts/${draft.id}/steps/2`, { body: { slug: SLUG, taxRegistered: false, invoicePrefix: 'QPC-' } }));
  ok(await admin.req('PUT', `/api/drafts/${draft.id}/steps/3`, { body: { planCode: 'free' } }));
  ok(await admin.req('PUT', `/api/drafts/${draft.id}/steps/4`, {
    body: { fullName: 'QA Profile Owner', email: 'qa-profile-owner@example.test', mobile: '+91 98450 12345', practitionerType: 'dental' },
  }));
  return ok(await admin.post(`/api/drafts/${draft.id}/create`, {})).clinic.id;
}

const auditCount = (id) => one("SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action = 'clinic.updated'", [id]).then((r) => r.n);

test('every section set at creation can be changed with the same rules; locked fields stay locked', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const id = await createClinic(admin);
  const put = (section, body) => admin.req('PUT', `/api/clinics/${id}/profile/${section}`, { body });
  const detail = async () => (await admin.get(`/api/clinics/${id}`)).json;

  await test.step('the clinic page has everything from creation', async () => {
    const d = await detail();
    expect(d.clinic).toMatchObject({
      name: NAME, specialties: ['dental'], primarySpecialty: 'dental', phone: '+91 80 4123 4510', email: 'frontdesk@example.test',
      address: { line: '12, 80 Feet Road', city: 'Bengaluru', state: 'Karnataka', stateCode: 'KA', postalCode: '560038', country: 'IN' },
      country: 'IN', currency: 'INR', timezone: 'Asia/Kolkata', taxRegistered: false, invoicePrefix: 'QPC-', slug: SLUG,
    });
    expect(d.users.find((u) => u.role === 'owner')).toMatchObject({ practitionerType: 'Dentist', practitionerKey: 'dental', mobile: '+91 98450 12345' });
  });

  await test.step('identity: same rules as step 1, and the owner keeps a specialty the clinic offers', async () => {
    expect((await put('identity', { displayName: NAME, specialties: ['physiotherapy'], primarySpecialty: 'physiotherapy' })).error.fields).toEqual({
      specialties: "The owner is set up as a Dentist: keep Dentistry or change the owner's practitioner type first",
    });
    expect((await put('identity', { displayName: NAME, specialties: ['dental'], primarySpecialty: 'physiotherapy' })).error.fields).toEqual({
      primarySpecialty: 'Choose one of the specialties offered',
    });
    expect((await put('identity', { displayName: ' ', specialties: [], primarySpecialty: '' })).error.fields).toMatchObject({
      displayName: 'Enter the clinic name', specialties: 'Choose at least one specialty',
    });

    const before = await auditCount(id);
    const res = await put('identity', {
      displayName: 'QA Profile Clinic Two', legalName: 'QA Profile Pvt Ltd', registrationNo: 'KA/1',
      specialties: ['dental', 'physiotherapy'], primarySpecialty: 'physiotherapy',
      slug: 'qa-hijack', // not part of this section: ignored
    });
    expect(res.status).toBe(200);
    expect(res.json.changed).toEqual(['display name', 'registered business name', 'registration no.', 'specialties', 'primary specialty']);
    const c = await one('SELECT * FROM clinics WHERE id = $1', [id]);
    expect(c).toMatchObject({ display_name: 'QA Profile Clinic Two', legal_name: 'QA Profile Pvt Ltd', slug: SLUG, primary_specialty: 'physiotherapy' });
    expect(c.specialties, 'primary first').toEqual(['physiotherapy', 'dental']);
    // The Free plan has one specialty module: it follows the new primary specialty.
    const modules = (await q('SELECT module_key FROM clinic_modules WHERE clinic_id = $1', [id])).map((m) => m.module_key);
    expect(modules).toContain('physiotherapy');
    expect(modules).not.toContain('dental');
    // The new specialty gets its starter services and forms; the old ones stay.
    expect((await one("SELECT count(*)::int AS n FROM clinic_services WHERE clinic_id = $1 AND specialty = 'physiotherapy'", [id])).n).toBeGreaterThan(0);
    expect((await one("SELECT count(*)::int AS n FROM clinic_services WHERE clinic_id = $1 AND specialty = 'dental'", [id])).n).toBeGreaterThan(0);
    expect(await one("SELECT key FROM clinic_forms WHERE clinic_id = $1 AND key = 'physio_treatment_consent'", [id])).toBeTruthy();
    const entry = await one("SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'clinic.updated' ORDER BY created_at DESC LIMIT 1", [id]);
    expect(entry.meta).toEqual({ section: 'Clinic identity', changed: 'display name, registered business name, registration no., specialties, primary specialty' });
    expect(await auditCount(id)).toBe(before + 1);

    // Saving the same values changes and logs nothing.
    const again = await put('identity', { displayName: 'QA Profile Clinic Two', legalName: 'QA Profile Pvt Ltd', registrationNo: 'KA/1', specialties: ['physiotherapy', 'dental'], primarySpecialty: 'physiotherapy' });
    expect(again.json.changed).toEqual([]);
    expect(await auditCount(id)).toBe(before + 1);
  });

  await test.step('address and contact: the address stays in the clinic country and follows its rules', async () => {
    const base = { addressLine: '1 Marine Drive', city: 'Mumbai', stateCode: 'MH', postalCode: '400001', phone: '+91 22 4000 1000', email: 'hello@example.test' };
    expect((await put('contact', { ...base, postalCode: '12' })).error.fields.postalCode).toMatch(/^That doesn't look like a India PIN code/);
    expect((await put('contact', { ...base, stateCode: 'XX' })).error.fields.stateCode).toBe('Choose the state or union territory');
    expect((await put('contact', { ...base, phone: '22 4000 1000' })).error.fields.phone).toBe('Include the country code, starting with +');
    expect((await put('contact', { ...base, phone: '+91 22 4000 10000' })).error.fields.phone, "checked against the clinic's country")
      .toBe("That isn't a valid phone number in India, e.g. 81234 56789");
    expect((await put('contact', { ...base, phone: '+1 212 555 0100' })).error.fields.phone).toBe('Enter a phone number in India: it starts with +91');
    const res = await put('contact', { ...base, country: 'US' });
    expect(res.json.changed).toEqual(['address line 1', 'city', 'state', 'postal code', 'phone', 'email']);
    const c = await one('SELECT * FROM clinics WHERE id = $1', [id]);
    expect(c).toMatchObject({ address_line: '1 Marine Drive', city: 'Mumbai', state: 'Maharashtra', postal_code: '400001', country: 'IN', address_country: 'IN', email: 'hello@example.test' });
    expect((await detail()).clinic.address.stateCode).toBe('MH');
  });

  await test.step('region and tax: time zone from the country, tax number in its format', async () => {
    expect((await put('region', { timezone: 'Europe/London', taxRegistered: false })).error.fields.timezone).toBe('Choose a time zone in India');
    expect((await put('region', { taxRegistered: true, taxId: '' })).error.fields.taxId).toBe('Enter the GSTIN');
    expect((await put('region', { taxRegistered: true, taxId: '123' })).error.fields.taxId).toBe("That doesn't look like a valid GSTIN, e.g. 29ABCDE1234F1Z5");
    const res = await put('region', { timezone: 'Asia/Kolkata', taxRegistered: true, taxId: '27abcde1234f1z5', invoicePrefix: 'mum-' });
    expect(res.json.changed).toEqual(['tax registration', 'tax number', 'invoice prefix']);
    expect(await one('SELECT tax_registered, tax_id, invoice_prefix, currency, data_region FROM clinics WHERE id = $1', [id])).toEqual({
      tax_registered: true, tax_id: '27ABCDE1234F1Z5', invoice_prefix: 'MUM-', currency: 'INR', data_region: 'in-mumbai',
    });
  });

  await test.step('owner: details as in step 4; a new email cancels the invite already sent', async () => {
    const owner = { fullName: 'QA Profile Owner', email: 'qa-profile-owner@example.test', mobile: '+91 98450 12345', practitionerType: 'dental' };
    expect((await put('owner', { ...owner, mobile: '98450 12345' })).error.fields.mobile).toBe('Include the country code, starting with +');
    expect((await put('owner', { ...owner, mobile: '+91 98450 123456', mobileCountry: 'IN' })).error.fields.mobile)
      .toBe("That isn't a valid phone number in India, e.g. 81234 56789");
    expect((await put('owner', { ...owner, mobile: '+91 80 4123 4510', mobileCountry: 'IN' })).error.fields.mobile, 'a mobile, not a landline')
      .toBe('That looks like a landline. Enter a mobile number, e.g. 81234 56789');
    expect((await put('owner', { ...owner, practitionerType: 'cardiology' })).error.fields.practitionerType).toBe('Choose one of the specialties the clinic offers');

    const res = await put('owner', { ...owner, fullName: 'Dr QA Owner', email: 'QA-New-Owner@example.test', mobile: '+971 50 123 4567' });
    expect(res.json).toMatchObject({ changed: ['name', 'email', 'mobile'], inviteRevoked: true });
    const u = await one("SELECT * FROM clinic_users WHERE clinic_id = $1 AND role = 'owner'", [id]);
    expect(u).toMatchObject({ name: 'Dr QA Owner', email: 'qa-new-owner@example.test', mobile: '+971 50 123 4567', practitioner_type: 'Dentist' });
    expect((await one('SELECT count(*)::int AS n FROM clinic_invites WHERE clinic_user_id = $1 AND revoked_at IS NULL', [u.id])).n).toBe(0);
    const resend = await admin.post(`/api/clinics/${id}/resend-invite`);
    expect(resend.json.invite.to.email).toBe('qa-new-owner@example.test');

    // Becoming a practitioner needs a free seat.
    expect((await put('owner', { ...owner, email: 'qa-new-owner@example.test', practitionerType: '' })).json.changed).toEqual(['name', 'mobile', 'practitioner type']);
    await q('UPDATE clinic_subscriptions SET practitioner_seats = 1 WHERE clinic_id = $1', [id]);
    await q("INSERT INTO clinic_users (clinic_id, name, email, role, is_practitioner, practitioner_type) VALUES ($1, 'QA Physio', 'qa-physio@example.test', 'practitioner', true, 'Physiotherapist')", [id]);
    expect((await put('owner', { ...owner, email: 'qa-new-owner@example.test' })).error.fields.practitionerType).toBe(
      'All 1 practitioner seats are in use. Add seats with Change plan first.',
    );
    await q('UPDATE clinic_subscriptions SET practitioner_seats = 2 WHERE clinic_id = $1', [id]);
    expect((await put('owner', { ...owner, email: 'qa-new-owner@example.test' })).json.changed, 'a seat is free again').toEqual(['practitioner type']);

    // Once the owner has signed in, the email is theirs to change.
    await q("UPDATE clinic_users SET status = 'active' WHERE id = $1", [u.id]);
    expect((await put('owner', { ...owner, email: 'someone-else@example.test' })).error.fields.email).toBe(
      'The owner signs in with this email. They change it themselves once signed in.',
    );
  });

  await test.step('logo: PNG or SVG, replaced and removed', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const upload = (buffer, name, mimeType) =>
      admin.ctx.fetch(`/api/clinics/${id}/logo`, { method: 'POST', headers: { 'X-Requested-With': 'caredaydesk' }, multipart: { logo: { name, mimeType, buffer } }, failOnStatusCode: false });
    const bad = await upload(Buffer.from('not an image'), 'logo.png', 'image/png');
    expect(bad.status()).toBe(400);
    const good = await upload(png, 'logo.png', 'image/png');
    expect(good.status(), await good.text()).toBe(200);
    expect((await good.json()).logoUrl).toMatch(/^\/uploads\/logos\/[0-9a-f-]+\.png$/);
    expect((await detail()).clinic.logoUrl).toBe((await good.json()).logoUrl);
    expect((await admin.req('DELETE', `/api/clinics/${id}/logo`)).json).toEqual({ logoUrl: null });
    expect((await detail()).clinic.logoUrl).toBeNull();
  });

  await test.step('unknown sections are not found', async () => {
    expect((await put('workspace', { slug: 'qa-other' })).status).toBe(404);
    expect((await one('SELECT slug FROM clinics WHERE id = $1', [id])).slug).toBe(SLUG);
  });
});
