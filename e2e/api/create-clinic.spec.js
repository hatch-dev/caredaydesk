// Create-clinic wizard through the API: all 5 steps, then the all-or-nothing creation.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';

freshApiServerPerFile();

const SLUG = 'qa-e2e-wizard';

let secret;
test.beforeAll(async () => {
  await resetAuthState();
  ({ secret } = await enrollAdmin());
});

async function removeTestClinic() {
  await q("DELETE FROM clinic_drafts WHERE data->'workspace'->>'slug' = $1", [SLUG]);
  await q('DELETE FROM clinics WHERE slug = $1', [SLUG]);
}
test.beforeEach(async () => {
  await resetAuthState();
  await removeTestClinic();
});
test.afterAll(removeTestClinic);

const STEP_1 = {
  displayName: 'QA Wizard Clinic',
  specialties: ['dental', 'cardiology'],
  primarySpecialty: 'cardiology',
  phone: '+91 80 4123 4510',
  email: 'frontdesk@example.test',
  country: 'IN',
  addressLine: '12, 80 Feet Road',
  addressLine2: 'Indiranagar',
  city: 'Bengaluru',
  stateCode: 'KA',
  postalCode: '560038',
};

test('addresses work for every country: dialling codes, state and postal code names', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const { worldCountries } = (await admin.get('/api/meta')).json;
  expect(worldCountries.length).toBeGreaterThan(240);
  const by = Object.fromEntries(worldCountries.map((c) => [c.code, c]));
  expect(new Set(worldCountries.map((c) => c.code)).size, 'no duplicates').toBe(worldCountries.length);
  for (const c of worldCountries) expect(c.dialCode, c.code).toMatch(/^\+[0-9]{1,4}$/);
  expect(by.US).toMatchObject({ name: 'United States', dialCode: '+1', stateLabel: 'State', postal: { label: 'ZIP code' } });
  expect(by.GB).toMatchObject({ dialCode: '+44', postal: { label: 'Postcode' } });
  expect(by.AE.postal, 'UAE addresses have no postal code').toBeNull();
  expect(by.SG.stateLabel, 'Singapore has no states').toBeNull();
  // Phone numbers: a sample, and how many digits the box takes (one more after a trunk 0).
  expect(by.IN).toMatchObject({ phoneExample: '81234 56789', phoneDigits: { max: 10, mobileMax: 10, trunk: '0' } });
  expect(by.US).toMatchObject({ phoneExample: '201 555 0123', phoneDigits: { max: 10, mobileMax: 10, trunk: '1' } });
  expect(by.DE.phoneDigits, 'German landlines run longer than mobiles').toMatchObject({ max: 15, mobileMax: 11 });
  expect(by.BR).toMatchObject({ dialCode: '+55', stateLabel: 'State / province / region', postal: { label: 'Postal code', pattern: null } });
});

test('step 1 validates the address for the chosen country', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const fields = async (body) => {
    const res = await admin.post('/api/drafts', { ...STEP_1, ...body });
    if (res.status === 201) await q('DELETE FROM clinic_drafts WHERE id = $1', [res.json.draft.id]);
    return res.status === 201 ? res.json.draft.data.details : res.error.fields;
  };

  expect((await fields({ country: '' })).country).toBe('Choose the country');
  expect((await fields({ country: 'XX' })).country).toBe('Choose the country');
  expect((await fields({ phone: '080 4123 4510' })).phone, 'needs the country code').toBe('Include the country code, starting with +');
  // The number follows the clinic's country (India here): its length and number ranges.
  expect((await fields({ phone: '+91 987627471111111' })).phone).toBe('Too many digits for a phone number in India, e.g. 81234 56789');
  expect((await fields({ phone: '+91 98762' })).phone).toBe('Too few digits for a phone number in India, e.g. 81234 56789');
  expect((await fields({ phone: '+91 00000 00000' })).phone).toBe("That isn't a valid phone number in India, e.g. 81234 56789");
  expect((await fields({ phone: '+44 20 7946 0958' })).phone, 'another country').toBe('Enter a phone number in India: it starts with +91');
  expect((await fields({ phone: '+91 080-41234510' })).phone, 'stored in one format, without the trunk 0').toBe('+91 80 4123 4510');
  const tooLong = await fields({ phone: '+91 987627471111111', city: '' });
  expect(tooLong, 'reported with the other errors').toMatchObject({ phone: expect.stringMatching(/^Too many digits/), city: 'Enter the city or town' });
  expect((await fields({ phone: '+44 20 79x6 0000' })).phone).toBe('Use digits, spaces, brackets and dashes only');
  expect((await fields({ phone: '' })).phone).toBe('Enter the clinic phone');

  // United States: ZIP code required and checked.
  const us = { country: 'US', phone: '+1 415 555 0100', city: 'San Francisco', stateCode: 'CA', addressLine: '1 Market St' };
  expect((await fields({ ...us, postalCode: '' })).postalCode).toBe('Enter the ZIP code');
  expect((await fields({ ...us, postalCode: '560038' })).postalCode).toBe("That doesn't look like a United States ZIP code, e.g. 94105");
  expect(await fields({ ...us, postalCode: '94105-1234' })).toMatchObject({ country: 'US', postalCode: '94105-1234', stateCode: 'CA', state: 'California' });

  // The state must be one of the country's.
  expect((await fields({ ...us, postalCode: '94105', stateCode: '' })).stateCode).toBe('Choose the state');
  expect((await fields({ ...us, postalCode: '94105', stateCode: 'KA' })).stateCode).toBe('Choose the state');
  const several = await fields({ ...us, stateCode: '', city: '', addressLine: '' });
  expect(several, 'a missing state is reported with the other errors').toMatchObject({
    stateCode: 'Choose the state', city: 'Enter the city or town', addressLine: 'Enter the street address',
  });
  // A city that isn't in the list (a small town) is still accepted.
  expect(await fields({ ...us, postalCode: '94105', city: 'Tiny Town' })).toMatchObject({ city: 'Tiny Town' });

  // UAE: no postal code at all; anything sent is dropped.
  expect(await fields({ country: 'AE', phone: '+971 4 312 3456', city: 'Dubai', stateCode: 'DU', postalCode: '12345' }))
    .toMatchObject({ country: 'AE', state: 'Dubai', postalCode: '' });
  expect((await fields({ country: 'AE', phone: '+971 4 312 34567', city: 'Dubai', stateCode: 'DU' })).phone)
    .toBe("That isn't a valid phone number in the United Arab Emirates, e.g. 50 123 4567");
  // Countries sharing a code: a New York number isn't a Canadian clinic's.
  expect((await fields({ country: 'CA', phone: '+1 212 555 0100', city: 'Toronto', stateCode: 'ON', postalCode: 'M5V 2T6' })).phone)
    .toBe("That isn't a valid phone number in Canada, e.g. 506 234 5678");

  // A country without a known format takes any postal code, and Singapore has no state.
  expect(await fields({ country: 'BR', phone: '+55 11 2345 6789', city: 'São Paulo', stateCode: 'SP', postalCode: '01310-100' }))
    .toMatchObject({ country: 'BR', postalCode: '01310-100' });
  expect(await fields({ country: 'SG', phone: '+65 6123 4567', city: 'Singapore', stateCode: '01', state: 'X', postalCode: '049315' }))
    .toMatchObject({ state: '', stateCode: '' });
});

test('states and cities can be looked up for any country', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const india = (await admin.get('/api/geo/IN/states')).json;
  expect(india.label).toBe('State or union territory');
  expect(india.states.length).toBe(36);
  expect(india.states).toContainEqual({ code: 'KA', name: 'Karnataka', type: 'state' });
  expect(india.states.map((s) => s.name)).toEqual([...india.states.map((s) => s.name)].sort((a, b) => a.localeCompare(b)));

  const karnataka = (await admin.get('/api/geo/IN/states/KA/cities')).json.cities;
  expect(karnataka).toContain('Bengaluru');
  expect(karnataka).toContain('Mysuru');

  expect((await admin.get('/api/geo/KE/states')).json.label, "the data's own wording").toBe('County');
  expect((await admin.get('/api/geo/AE/states')).json.label).toBe('Emirate');
  expect((await admin.get('/api/geo/AE/states/DU/cities')).json.cities).toContain('Dubai Marina');
  expect((await admin.get('/api/geo/SG/states')).json.states, 'Singapore addresses have no state').toEqual([]);
  expect((await admin.get('/api/geo/us/states/ca/cities')).json.cities, 'codes in any case').toContain('San Francisco');

  expect((await admin.get('/api/geo/XX/states')).status).toBe(404);
  expect((await admin.get('/api/geo/IN/states/ZZ/cities')).status).toBe(404);
  const anonymous = await newClient();
  // Reference data only, and clinic staff fill in addresses too: open to anyone, but rate limited.
  expect((await anonymous.get('/api/geo/IN/states')).json.states, 'no sign-in needed').toHaveLength(36);
});

test('regional settings follow the country, and the state suggests the time zone', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const region = async (path) => (await admin.get(`/api/geo/${path}`)).json.region;

  const india = await region('IN/region?state=KA');
  expect(india).toMatchObject({
    country: { code: 'IN', name: 'India' }, currency: { code: 'INR', symbol: '₹' }, timezone: 'Asia/Kolkata',
    dataRegion: { value: 'in-mumbai', short: 'India' }, language: { value: 'en' }, dateFormat: 'DD/MM/YYYY',
    numberExample: '1,23,456.78', tax: { none: false, name: 'GST', idLabel: 'GSTIN', registeredLabel: 'Registered for GST', example: '29ABCDE1234F1Z5' },
  });
  expect(india.timezones).toHaveLength(1);

  const newYork = await region('US/region?state=NY');
  expect(newYork).toMatchObject({ currency: { code: 'USD' }, timezone: 'America/New_York', timezoneFromState: true, dateFormat: 'MM/DD/YYYY', tax: { name: 'Sales tax', idLabel: 'EIN' } });
  expect(newYork.timezones.length).toBeGreaterThan(5);
  expect((await region('US/region?state=CA')).timezone).toBe('America/Los_Angeles');
  expect((await region('AU/region?state=WA')).timezone).toBe('Australia/Perth');
  expect(await region('DE/region')).toMatchObject({ currency: { code: 'EUR', symbol: '€' }, numberExample: '123.456,78', tax: { name: 'VAT' } });
  expect(await region('KE/region')).toMatchObject({ currency: { code: 'KES' }, timezone: 'Africa/Nairobi', tax: { idLabel: 'KRA PIN' } });
  expect(await region('JP/region')).toMatchObject({ dateFormat: 'YYYY-MM-DD', dataRegion: { value: 'ap-singapore' } });
  expect(await region('AE/region')).toMatchObject({ currency: { code: 'AED' }, dataRegion: { value: 'me-uae' }, tax: { idLabel: 'TRN' } });
  expect(await region('MX/region'), 'local names').toMatchObject({ tax: { name: 'IVA', idLabel: 'RFC', registeredLabel: 'Registered for IVA' } });
  expect(await region('BR/region')).toMatchObject({ tax: { idLabel: 'CNPJ' } });
  expect(await region('FJ/region'), 'countries without a known tax system get general names')
    .toMatchObject({ tax: { name: 'Tax', idLabel: 'Tax registration number', registeredLabel: 'Registered for tax', pattern: null } });
  expect(await region('HK/region'), 'no VAT or GST in Hong Kong').toMatchObject({ tax: { none: true, name: null } });
  expect((await admin.get('/api/geo/XX/region')).status).toBe(404);
});

test('step 2 takes the country from the address and checks the time zone and tax number', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const us = { ...STEP_1, country: 'US', phone: '+1 212 555 0100', city: 'New York', stateCode: 'NY', postalCode: '10001' };
  const draft = (await admin.post('/api/drafts', us)).json.draft;
  try {
    const step2 = (body) => admin.req('PUT', `/api/drafts/${draft.id}/steps/2`, { body: { slug: 'qa-e2e-region', taxRegistered: false, ...body } });

    const wrongZone = await step2({ timezone: 'Asia/Kolkata' });
    expect(wrongZone.status).toBe(422);
    expect(wrongZone.error.fields.timezone).toBe('Choose a time zone in United States');

    const badEin = await step2({ taxRegistered: true, taxId: '123' });
    expect(badEin.error.fields.taxId).toBe("That doesn't look like a valid EIN, e.g. 12-3456789");

    const suggested = await step2({ taxRegistered: true, taxId: '12-3456789' });
    expect(suggested.status, JSON.stringify(suggested.json)).toBe(200);
    expect(suggested.json.draft.data.workspace).toMatchObject({
      country: 'US', currency: 'USD', timezone: 'America/New_York', timezoneAbbr: 'EST', dataRegion: 'eu-london',
      dateFormat: 'MM/DD/YYYY', language: 'en', taxName: 'Sales tax', taxId: '12-3456789',
    });

    const chosen = await step2({ timezone: 'America/Chicago' });
    expect(chosen.json.draft.data.workspace.timezone, 'another US zone can be chosen').toBe('America/Chicago');

    // The address moves to Canada after step 2: the review sends the admin back to step 2.
    await admin.req('PUT', `/api/drafts/${draft.id}/steps/1`, {
      body: { ...us, country: 'CA', phone: '+1 416 555 0100', city: 'Toronto', stateCode: 'ON', postalCode: 'M5V 2T6' },
    });
    const checks = (await admin.get(`/api/drafts/${draft.id}/checks`)).json.checks;
    expect(checks).toContainEqual(expect.objectContaining({ level: 'error', step: 2, text: "The clinic's country changed: check the regional settings again" }));
  } finally {
    await q('DELETE FROM clinic_drafts WHERE id = $1', [draft.id]);
  }
});

test('in a country without sales tax the clinic is never tax registered', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const hk = { ...STEP_1, country: 'HK', phone: '+852 2123 4567', city: 'Central', stateCode: '', postalCode: '' };
  const states = (await admin.get('/api/geo/HK/states')).json.states;
  const res = await admin.post('/api/drafts', { ...hk, stateCode: states[0].code, city: 'Central' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const draftId = res.json.draft.id;
  try {
    const step2 = await admin.req('PUT', `/api/drafts/${draftId}/steps/2`, { body: { slug: 'qa-e2e-hk', taxRegistered: true, taxId: 'ANYTHING' } });
    expect(step2.status, JSON.stringify(step2.json)).toBe(200);
    expect(step2.json.draft.data.workspace).toMatchObject({ country: 'HK', currency: 'HKD', taxRegistered: false, taxId: '', taxName: null });
  } finally {
    await q('DELETE FROM clinic_drafts WHERE id = $1', [draftId]);
  }
});

test('only the Free plan is offered, and step 3 needs only the plan', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const { plans } = (await admin.get('/api/meta')).json;
  expect(plans.map((p) => p.code), 'withdrawn plans are still known, for existing clinics').toEqual(['free', 'solo', 'clinic', 'multi']);
  expect(plans.filter((p) => p.available).map((p) => p.code)).toEqual(['free']);
  expect(plans[0]).toMatchObject({ name: 'Free', priceLabel: 'Free', audience: '4 practitioners', minPractitioners: 4, maxPractitioners: 4, smsPerMonth: 0, whatsappPerMonth: 0 });

  const draft = (await admin.post('/api/drafts', STEP_1)).json.draft;
  try {
    await admin.req('PUT', `/api/drafts/${draft.id}/steps/2`, { body: { slug: 'qa-e2e-free', taxRegistered: false } });
    const free = await admin.req('PUT', `/api/drafts/${draft.id}/steps/3`, { body: { planCode: 'free' } });
    expect(free.status, JSON.stringify(free.json)).toBe(200);
    expect(free.json.draft.data.plan).toEqual({ planCode: 'free', seats: 4, billingCycle: 'monthly', trialDays: 0 });
    const unknown = await admin.req('PUT', `/api/drafts/${draft.id}/steps/3`, { body: { planCode: 'gold' } });
    expect(unknown.error.fields.planCode).toBe('Choose a plan');
    for (const withdrawn of ['solo', 'clinic', 'multi']) {
      const res = await admin.req('PUT', `/api/drafts/${draft.id}/steps/3`, { body: { planCode: withdrawn } });
      expect(res.status, withdrawn).toBe(422);
      expect(res.error.fields.planCode).toBe('Choose a plan');
    }
  } finally {
    await q('DELETE FROM clinic_drafts WHERE id = $1', [draft.id]);
  }
});

test('the 22 specialties are offered; the first 7 come with starter content', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const { specialties } = (await admin.get('/api/meta')).json;
  expect(specialties.map((s) => s.label)).toEqual([
    'General medicine', 'Dentistry', 'Physiotherapy', 'Dermatology', 'Psychiatry & psychology', 'Ophthalmology (eye care)',
    'Nutrition & wellness', 'ENT', 'Paediatrics', 'Obstetrics & gynaecology', 'Orthopaedics', 'Cardiology', 'Neurology',
    'Gastroenterology', 'Pulmonology', 'Nephrology', 'Urology', 'Endocrinology & diabetes', 'Oncology', 'General surgery',
    'AYUSH (Ayurveda, Homeopathy, Unani, Siddha)', 'Diagnostics (lab & imaging)',
  ]);
  expect(specialties.filter((s) => s.starter).map((s) => s.label)).toEqual(specialties.slice(0, 7).map((s) => s.label));
  for (const s of specialties) expect(s.practitioner, s.key).toBeTruthy();
});

test('step 1 needs a primary specialty chosen from the selected ones', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const missing = await admin.post('/api/drafts', { ...STEP_1, primarySpecialty: undefined });
  expect(missing.status).toBe(422);
  expect(missing.error.fields.primarySpecialty).toBe('Choose the primary specialty');

  const notSelected = await admin.post('/api/drafts', { ...STEP_1, primarySpecialty: 'oncology' });
  expect(notSelected.status).toBe(422);
  expect(notSelected.error.fields.primarySpecialty).toBe('Choose one of the specialties offered');

  const ok = await admin.post('/api/drafts', STEP_1);
  expect(ok.status).toBe(201);
  expect(ok.json.draft.data.details.specialties, 'primary stored first').toEqual(['cardiology', 'dental']);
  await q('DELETE FROM clinic_drafts WHERE id = $1', [ok.json.draft.id]);
});

test('a clinic is created with its primary specialty and no practice type', async ({ newClient }) => {
  const admin = await signIn(await newClient(), secret);
  const meta = (await admin.get('/api/meta')).json;
  expect(meta.practiceTypes, 'practice types are no longer offered').toBeUndefined();
  expect(meta.countries, 'the old 4-country list is gone').toBeUndefined();

  let draftId;
  await test.step('step 1: clinic details', async () => {
    const res = await admin.post('/api/drafts', STEP_1);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    draftId = res.json.draft.id;
  });

  const steps = {
    // Only the web address and tax are sent: everything regional follows the address (India, Karnataka).
    2: { slug: SLUG, taxRegistered: true, taxId: '29ABCDE1234F1Z5', country: 'US', dataRegion: 'eu-london', timezone: '' },
    // Only the plan is chosen; anything else sent is ignored.
    3: { planCode: 'free', seats: 9, trialDays: 30, startDate: '2020-01-01', discountCode: 'PILOT' },
    // There are no modules or starter setup steps: step 4 (the owner) is the last one before review.
    // Only the owner is set up, always invited and always the billing contact: anything else sent is ignored.
    4: {
      fullName: 'QA Owner', email: 'wizard-owner@example.test', mobile: '+91 98450 12345',
      billingContact: false, sendInvite: false, admins: [{ name: 'QA Manager', email: 'wizard-manager@example.test', role: 'manager' }],
    },
  };
  for (const [step, body] of Object.entries(steps)) {
    await test.step(`step ${step}`, async () => {
      const res = await admin.req('PUT', `/api/drafts/${draftId}/steps/${step}`, { body });
      expect(res.status, JSON.stringify(res.json)).toBe(200);
    });
  }

  await test.step('the owner can only be a practitioner of a specialty the clinic offers', async () => {
    const owner = { fullName: 'QA Owner', email: 'wizard-owner@example.test', mobile: '+91 98450 12345' };
    const other = await admin.req('PUT', `/api/drafts/${draftId}/steps/4`, { body: { ...owner, practitionerType: 'physiotherapy' } });
    expect(other.status).toBe(422);
    expect(other.error.fields.practitionerType).toBe('Choose one of the specialties the clinic offers');
    const noCode = await admin.req('PUT', `/api/drafts/${draftId}/steps/4`, { body: { ...owner, mobile: '98450 12345' } });
    expect(noCode.error.fields.mobile, 'the mobile needs its country code').toBe('Include the country code, starting with +');
    const dentist = await admin.req('PUT', `/api/drafts/${draftId}/steps/4`, { body: { ...owner, practitionerType: 'dental' } });
    expect(dentist.status, JSON.stringify(dentist.json)).toBe(200);
  });

  await test.step('modules are not chosen: they follow the plan and specialties', async () => {
    for (const gone of [5, 6]) {
      const old = await admin.req('PUT', `/api/drafts/${draftId}/steps/${gone}`, { body: {} });
      expect(old.status, 'there are only 4 saving steps').toBe(404);
    }
    const { draft } = (await admin.get(`/api/drafts/${draftId}`)).json;
    expect(draft.maxStepCompleted).toBe(4);
    expect(meta.stepLabels).toEqual({
      1: 'Clinic details', 2: 'Workspace & region', 3: 'Plan & billing', 4: 'Owner account', 5: 'Review & create',
    });
    // Free: 1 specialty module (cardiology has none, so dental), no reports, no SMS or WhatsApp.
    expect(draft.data.modules).toEqual({
      enabled: ['treatment_plans', 'dental', 'online_payments'],
      limits: { storageGb: 10, smsPerMonth: 0, whatsappPerMonth: 0 },
    });
  });

  await test.step('a draft still on a withdrawn plan is sent back to step 3', async () => {
    await q(`UPDATE clinic_drafts SET data = jsonb_set(data, '{plan,planCode}', '"clinic"') WHERE id = $1`, [draftId]);
    const checks = await admin.get(`/api/drafts/${draftId}/checks`);
    expect(checks.json.canCreate).toBe(false);
    expect(checks.json.checks).toContainEqual(expect.objectContaining({ level: 'error', step: 3, text: 'The Clinic plan is no longer offered: choose a plan' }));
    await q(`UPDATE clinic_drafts SET data = jsonb_set(data, '{plan,planCode}', '"free"') WHERE id = $1`, [draftId]);
  });

  await test.step('step 5: review checks pass and the workspace is created', async () => {
    const checks = await admin.get(`/api/drafts/${draftId}/checks`);
    expect(checks.json.canCreate, JSON.stringify(checks.json.checks)).toBe(true);
    // No terms or pilot boxes any more: an empty body creates the clinic.
    const created = await admin.post(`/api/drafts/${draftId}/create`, {});
    expect(created.status, JSON.stringify(created.json)).toBe(201);
  });

  await test.step('stored correctly: primary specialty, no practice type', async () => {
    const clinic = await one('SELECT * FROM clinics WHERE slug = $1', [SLUG]);
    expect(clinic.display_name).toBe('QA Wizard Clinic');
    expect(clinic.practice_type).toBeNull();
    expect(clinic.primary_specialty).toBe('cardiology');
    // Every column must line up with its value.
    expect(clinic.registration_no).toBeNull();
    expect(clinic.specialties).toEqual(['cardiology', 'dental']);
    const services = await q('SELECT DISTINCT specialty FROM clinic_services WHERE clinic_id = $1', [clinic.id]);
    expect(services.map((s) => s.specialty), 'starter services only for specialties that have them').toEqual(['dental']);
    // No starter setup step: all the starter content is always loaded, and no migration review is requested.
    for (const table of ['clinic_roles', 'clinic_message_templates', 'clinic_forms']) {
      expect((await one(`SELECT count(*)::int AS n FROM ${table} WHERE clinic_id = $1`, [clinic.id])).n, table).toBeGreaterThan(0);
    }
    expect(clinic.settings.booking_rules, 'booking rules loaded').not.toBeNull();
    expect(clinic.migration_review_requested).toBe(false);
    expect(clinic.phone).toBe('+91 80 4123 4510');
    expect(clinic.city).toBe('Bengaluru');
    expect(clinic.address_country).toBe('IN');
    expect(clinic.address_line).toBe('12, 80 Feet Road');
    expect(clinic.address_line2).toBe('Indiranagar');
    expect(clinic.state, 'stored by name').toBe('Karnataka');
    expect(clinic.postal_code).toBe('560038');
    expect(clinic.country, 'from the address, not from what step 2 sent').toBe('IN');
    expect(clinic.currency).toBe('INR');
    expect(clinic.timezone).toBe('Asia/Kolkata');
    expect(clinic.data_region).toBe('in-mumbai');
    expect(clinic.date_format).toBe('DD/MM/YYYY');
    expect(clinic.language).toBe('en');
    expect(clinic.tax_registered).toBe(true);
    expect(clinic.tax_id).toBe('29ABCDE1234F1Z5');
    expect(clinic.status, 'no trial').toBe('active');
    const sub = await one('SELECT * FROM clinic_subscriptions WHERE clinic_id = $1', [clinic.id]);
    expect(sub).toMatchObject({
      plan_code: 'free', practitioner_seats: 4, billing_cycle: 'monthly', trial_days: 0, trial_ends_at: null, discount_code: null,
      storage_gb: 10, sms_per_month: 0, whatsapp_per_month: 0,
    });
    const modules = (await q('SELECT module_key FROM clinic_modules WHERE clinic_id = $1 ORDER BY module_key', [clinic.id])).map((m) => m.module_key);
    const users = await q(
      'SELECT u.role, u.email, EXISTS (SELECT 1 FROM clinic_invites i WHERE i.clinic_user_id = u.id) AS invited FROM clinic_users u WHERE u.clinic_id = $1',
      [clinic.id],
    );
    expect(users, 'only the owner, and invited straight away').toEqual([{ role: 'owner', email: 'wizard-owner@example.test', invited: true }]);
    const owner = await one("SELECT * FROM clinic_users WHERE clinic_id = $1 AND role = 'owner'", [clinic.id]);
    expect(owner.is_billing_contact, 'the owner is the billing contact').toBe(true);
    expect(modules, 'core modules plus what the Free plan gets').toEqual(['billing', 'booking', 'dental', 'online_payments', 'patients', 'treatment_plans']);
    expect(clinic.terms_accepted_at, 'terms acceptance is no longer recorded in the wizard').toBeNull();
    expect(clinic.is_pilot).toBe(false);
    const detail = await admin.get(`/api/clinics/${clinic.id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.clinic).not.toHaveProperty('practiceType');
    expect(detail.json.clinic.primarySpecialty).toBe('cardiology');

    const toWithdrawn = await admin.post(`/api/clinics/${clinic.id}/change-plan`, { planCode: 'clinic', seats: 2, billingCycle: 'monthly' });
    expect(toWithdrawn.status, 'an existing clinic cannot move to a withdrawn plan').toBe(422);
    expect(toWithdrawn.error.fields.planCode).toBe('The Clinic plan is no longer offered');
    const oneSeat = await admin.post(`/api/clinics/${clinic.id}/change-plan`, { planCode: 'free', seats: 1, billingCycle: 'monthly' });
    expect(oneSeat.status, 'the Free plan is exactly 4 practitioners').toBe(422);
    expect(oneSeat.error.fields.seats).toBe('The Free plan allows exactly 4 seats');
    const stay = await admin.post(`/api/clinics/${clinic.id}/change-plan`, { planCode: 'free', seats: 4, billingCycle: 'yearly' });
    expect(stay.status, JSON.stringify(stay.json)).toBe(200);
    // Usage and limits (PA-19/20): changed for this clinic, and logged.
    expect(detail.json.usage).toEqual({ storageBytes: 0, sms: expect.any(Number), whatsapp: expect.any(Number), staff: expect.any(Number) });
    expect((await admin.put(`/api/clinics/${clinic.id}/limits`, { storageGb: -1, smsPerMonth: 100, whatsappPerMonth: 100 })).error.fields.storageGb).toBe('Enter 0 or more');
    const lim = await admin.put(`/api/clinics/${clinic.id}/limits`, { storageGb: 37, smsPerMonth: 500, whatsappPerMonth: 800 });
    expect(lim.json.changed).toEqual(expect.arrayContaining([expect.stringMatching(/^Storage: \d+ GB → 37 GB$/)]));
    expect((await admin.get(`/api/clinics/${clinic.id}`)).json.subscription.limits, 'staff logins kept when left out').toEqual({ storageGb: 37, smsPerMonth: 500, whatsappPerMonth: 800, staffLogins: 1 });
    // Staff logins (reception, nurses, managers) can be raised for one clinic.
    expect((await admin.put(`/api/clinics/${clinic.id}/limits`, { storageGb: 37, smsPerMonth: 500, whatsappPerMonth: 800, staffLogins: -1 })).error.fields.staffLogins).toBe('Enter 0 or more');
    const logins = await admin.put(`/api/clinics/${clinic.id}/limits`, { storageGb: 37, smsPerMonth: 500, whatsappPerMonth: 800, staffLogins: 4 });
    expect(logins.json.changed).toEqual(['Staff logins: 1 → 4']);
    expect((await admin.get(`/api/clinics/${clinic.id}`)).json.subscription).toMatchObject({ staffLoginsIncluded: 4, limits: { staffLogins: 4 } });
    expect(detail.json.clinic.address).toEqual({
      line: '12, 80 Feet Road', line2: 'Indiranagar', city: 'Bengaluru', state: 'Karnataka', stateCode: 'KA', postalCode: '560038', country: 'IN',
    });
  });

  await test.step('deleting: super-admins only, after typing the workspace name; everything goes but the audit trail', async () => {
    const { id } = await one('SELECT id FROM clinics WHERE slug = $1', [SLUG]);
    const { email } = await one("SELECT email FROM clinic_users WHERE clinic_id = $1 AND role = 'owner'", [id]);
    const del = (body) => admin.req('DELETE', `/api/clinics/${id}`, { body });

    const [{ role }] = await q("SELECT role FROM admins WHERE id = (SELECT actor_id FROM audit_log WHERE action = 'clinic.created' AND clinic_id = $1)", [id]);
    await q("UPDATE admins SET role = 'support' WHERE id = (SELECT actor_id FROM audit_log WHERE action = 'clinic.created' AND clinic_id = $1)", [id]);
    try {
      const support = await del({ confirmSlug: SLUG });
      expect(support.status, 'support staff cannot delete').toBe(403);
    } finally {
      await q("UPDATE admins SET role = $2 WHERE id = (SELECT actor_id FROM audit_log WHERE action = 'clinic.created' AND clinic_id = $1)", [id, role]);
    }

    const wrong = await del({ confirmSlug: 'something-else' });
    expect(wrong.status).toBe(422);
    expect(wrong.error.fields.confirmSlug).toBe(`Type ${SLUG} to confirm`);
    expect((await del({})).status, 'the name is required').toBe(422);
    expect(await one('SELECT count(*)::int AS n FROM clinics WHERE id = $1', [id])).toEqual({ n: 1 });

    const ok = await del({ confirmSlug: ` ${SLUG.toUpperCase()} ` });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect((await admin.get(`/api/clinics/${id}`)).status).toBe(404);
    for (const table of ['clinic_subscriptions', 'clinic_modules', 'clinic_users', 'clinic_services', 'clinic_roles', 'clinic_message_templates', 'clinic_forms']) {
      expect((await one(`SELECT count(*)::int AS n FROM ${table} WHERE clinic_id = $1`, [id])).n, table).toBe(0);
    }
    expect((await one('SELECT count(*)::int AS n FROM clinic_drafts WHERE clinic_id = $1', [id])).n, 'its wizard draft goes too').toBe(0);
    const entry = await one("SELECT * FROM audit_log WHERE action = 'clinic.deleted' AND target_id = $1", [id]);
    expect(entry.meta).toEqual({ name: 'QA Wizard Clinic', slug: SLUG });
    const created = await one("SELECT clinic_id FROM audit_log WHERE action = 'clinic.created' AND target_id = $1", [id]);
    expect(created.clinic_id, 'earlier entries are kept, unlinked').toBeNull();
    // The workspace name and the owner's email are free to use again.
    expect((await admin.get(`/api/workspace-availability?slug=${SLUG}`)).json.available).toBe(true);
    expect((await one('SELECT count(*)::int AS n FROM clinic_users WHERE email = $1', [email])).n).toBe(0);
  });
});
