// Create-clinic wizard (S05–S11): per-step validation, review checks, and the all-or-nothing creation (S12).
import { z } from 'zod';
import {
  BOOKING_RULES, CORE_MODULE_KEYS, FORMS,
  MAX_CUSTOM_SPECIALTIES, MESSAGE_TEMPLATES, MODULES, RESERVED_SLUGS, STEP_LABELS, isCustomSpecialty, normalizeSpecialty, specialtyInfo,
} from '../catalog.js';
import { WORLD_COUNTRIES, WORLD_COUNTRY_BY_CODE } from '../worldCountries.js';
import { listStates, stateLabelFor } from './geo.js';
import { regionFor } from './region.js';
import { clinicBookingUrl, clinicSignInUrl, config } from '../config.js';
import { pool, query, tx } from '../db.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { ensureRoles } from './roles.js';
import { audit } from '../lib/audit.js';
import { checkPhone } from '../lib/phone.js';
import { sendOwnerInvite } from './invites.js';
import { isTestSpecialty, starterForms, starterServices } from '../specialtyPacks.js';

export const STEP_KEYS = { 1: 'details', 2: 'workspace', 3: 'plan', 4: 'owner' };

// There is no starter setup step: every new clinic gets all the starter content (it stays editable in Clinic setup).
const STARTER = { services: true, roles: true, templates: true, forms: true, bookingRules: true };

const keys = (list, k = 'key') => list.map((x) => x[k]);
// International format: a leading + and country code. The digits are then checked against the country's own rules
// (lib/phone.js): the clinic phone against the clinic's country, the owner's mobile against the country chosen for it.
const PHONE_CHARS = /^\+[0-9 ()-]+$/;
const intlPhone = (missing) => z
  .string({ message: missing })
  .trim()
  .min(1, missing)
  .refine((v) => !v || v.startsWith('+'), 'Include the country code, starting with +')
  .refine((v) => !v.startsWith('+') || PHONE_CHARS.test(v), 'Use digits, spaces, brackets and dashes only');

/** The clinic phone against the clinic's country; cleans `value.phone` or sets the field error. */
function checkClinicPhone(value, fields) {
  if (typeof value.phone !== 'string' || !PHONE_CHARS.test(value.phone.trim())) return;
  const { phone, error } = checkPhone(value.phone, { country: WORLD_COUNTRY_BY_CODE[value.country] });
  if (error) fields.phone = error;
  else value.phone = phone;
}

/** The owner's mobile: against the country picked for its code, else the country the code belongs to. */
export function checkOwnerMobile(value, fields) {
  if (typeof value.mobile !== 'string' || !PHONE_CHARS.test(value.mobile.trim())) return;
  const picked = WORLD_COUNTRY_BY_CODE[value.mobileCountry];
  const country = picked && value.mobile.trim().startsWith(picked.dialCode) ? picked : undefined;
  const { phone, error } = checkPhone(value.mobile, { country, mobile: true });
  if (error) fields.mobile = error;
  else value.mobile = phone;
}
const email = (msg = 'Enter a valid email') => z.string().trim().toLowerCase().email(msg).max(254);
/** What is wrong with a specialty to store (a listed key, or a name typed in under "Other"), or null. */
const specialtyProblem = (key) => {
  if (!isCustomSpecialty(key)) return null;
  if (key.length < 2) return 'Type at least 2 characters for the specialty';
  if (key.length > 60) return 'Keep each specialty under 60 characters';
  if (!/^[\p{L}\p{N}][\p{L}\p{N} &()\/,.'+-]*$/u.test(key)) return "Use letters, numbers, spaces and & ( ) / , . ' + - in specialty names";
  return null;
};
/** One specialty (the owner's practitioner type): tidied by normalizeSpecialty in catalog.js. */
export const specialtyKey = z
  .string({ message: 'Choose a specialty' })
  .transform(normalizeSpecialty)
  .superRefine((key, ctx) => {
    const problem = specialtyProblem(key);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });
/**
 * The specialties offered: tidied, no duplicates (ignoring case), at least one, at most MAX_CUSTOM_SPECIALTIES typed-in
 * ones. Problems are reported on the field itself, not on one item, so the form shows them under the picker.
 */
export const specialtyList = z
  .array(z.string(), { message: 'Choose at least one specialty' })
  .transform((list) => {
    const keys = list.map(normalizeSpecialty).filter(Boolean);
    return keys.filter((k, i) => keys.findIndex((x) => x.toLowerCase() === k.toLowerCase()) === i);
  })
  .superRefine((list, ctx) => {
    const problem = list.length ? list.map(specialtyProblem).find(Boolean) : 'Choose at least one specialty';
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
    else if (list.filter(isCustomSpecialty).length > MAX_CUSTOM_SPECIALTIES) {
      ctx.addIssue({ code: 'custom', message: `Add at most ${MAX_CUSTOM_SPECIALTIES} specialties of your own` });
    }
  });

const text = (max, msg) => z.string({ message: msg }).trim().max(max, `Use at most ${max} characters`);

// Exported for editing a clinic after creation (services/clinicProfile.js): the same rules as the wizard.
export const schemas = {
  1: z.object({
    displayName: text(80, 'Enter the clinic name').min(2, 'Enter the clinic name'),
    legalName: text(120).default(''),
    registrationNo: text(60).default(''),
    specialties: specialtyList,
    primarySpecialty: z.string({ message: 'Choose the primary specialty' }).trim().min(1, 'Choose the primary specialty').transform(normalizeSpecialty),
    country: z.enum(keys(WORLD_COUNTRIES, 'code'), { message: 'Choose the country' }),
    phone: intlPhone('Enter the clinic phone'),
    email: email(),
    addressLine: text(200, 'Enter the street address').min(3, 'Enter the street address'),
    addressLine2: text(200).default(''),
    city: text(80, 'Enter the city or town').min(2, 'Enter the city or town'),
    stateCode: text(10).default(''),
    state: text(80).default(''),
    postalCode: text(12).default(''),
  }),
  2: z.object({
    slug: z.string({ message: 'Enter a workspace name' }).trim().toLowerCase(),
    // Country, currency, data region, language and formats follow the clinic's address (step 1);
    // only the time zone can be chosen, and only where the country has several.
    timezone: z.string().trim().default(''),
    taxRegistered: z.boolean(),
    taxId: z.string().trim().toUpperCase().max(30).default(''),
    invoicePrefix: z.string().trim().toUpperCase().max(12, 'Use at most 12 characters').regex(/^[A-Z0-9/-]*$/, 'Use letters, numbers, - and /').default(''),
  }),
  3: z.object({
    // Only the plan is chosen here; seats, billing cycle and start date are set from it (see validateStep).
    planCode: z.string({ message: 'Choose a plan' }),
  }),
  4: z.object({
    fullName: text(100, 'Enter the owner name').min(2, 'Enter the owner name'),
    email: email('Enter the owner work email'),
    mobile: intlPhone('Enter the owner mobile'),
    // The country picked for the mobile's code (several countries share one, e.g. +1).
    mobileCountry: z.enum(keys(WORLD_COUNTRIES, 'code')).optional(),
    practitionerType: z.union([z.literal(''), specialtyKey]).default(''),
    // Only the owner is set up here, and always invited: they add their own team later from Staff & roles.
  }),
};

export const getPlan = async (code, db = pool) => (await db.query('SELECT * FROM plans WHERE code = $1', [code])).rows[0];

/**
 * The modules and limits a new clinic starts with. There is no wizard step for them: they follow the plan and the
 * clinic's specialties (primary first, up to the plan's specialty module limit), and can be changed on the clinic later.
 */
export function defaultModules(details, plan) {
  const specialtyModules = [];
  for (const sp of new Set([details.primarySpecialty, ...(details.specialties ?? [])].filter(Boolean))) {
    for (const m of MODULES) {
      if (m.group === 'specialty' && m.specialties.includes(sp) && !specialtyModules.includes(m.key)) specialtyModules.push(m.key);
    }
  }
  const limit = plan.specialty_module_limit;
  return {
    enabled: [
      'treatment_plans',
      ...(['solo', 'free'].includes(plan.code) ? [] : ['reports']),
      ...(limit == null ? specialtyModules : specialtyModules.slice(0, limit)),
      'online_payments',
      // Messaging only where the plan includes messages.
      ...(plan.whatsapp_per_month > 0 ? ['whatsapp'] : []),
      ...(plan.sms_per_month > 0 ? ['sms'] : []),
    ],
    limits: { storageGb: plan.storage_gb, smsPerMonth: plan.sms_per_month, whatsappPerMonth: plan.whatsapp_per_month },
  };
}

const slugify = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

const slugTaken = async (slug) => RESERVED_SLUGS.has(slug) || (await query('SELECT 1 FROM clinics WHERE slug = $1', [slug])).rowCount > 0;

export async function slugAvailability(slug, { city } = {}) {
  if (!SLUG_RE.test(slug) || slug.includes('--')) {
    return { available: false, message: 'Use 3 to 40 lowercase letters, numbers and single hyphens; start and end with a letter or number.' };
  }
  if (!(await slugTaken(slug))) {
    const signIn = clinicSignInUrl(slug).replace(/^https?:\/\//, '');
    return {
      available: true,
      message: `Available. Staff sign in at ${signIn}; patients will book at ${clinicBookingUrl(slug)}`,
      // The links the workspace will have, to show and copy.
      signInUrl: clinicSignInUrl(slug),
      bookingUrl: clinicBookingUrl(slug),
    };
  }
  const candidates = [city && `${slug}-${slugify(city)}`, ...[2, 3, 4, 5].map((n) => `${slug}-${n}`)].filter(Boolean);
  let suggestion = null;
  for (const c of candidates) {
    if (SLUG_RE.test(c) && !(await slugTaken(c))) {
      suggestion = c;
      break;
    }
  }
  return {
    available: false,
    suggestion,
    message: `"${slug}" is already taken.${suggestion ? ` Try ${suggestion}.` : ''}`,
  };
}

const ownerEmailInUse = async (email) =>
  (await query(`SELECT 1 FROM clinic_users WHERE lower(email) = $1 AND status <> 'disabled' LIMIT 1`, [email])).rowCount > 0;

const today = () => new Date().toISOString().slice(0, 10);

/** The state for an address: the matching entry of the country's list, or the message to show. */
export async function stateFor(countryCode, stateCode) {
  const country = WORLD_COUNTRY_BY_CODE[countryCode];
  if (!country?.stateLabel) return { state: null };
  const states = await listStates(countryCode);
  if (!states.length) return { state: null, free: true };
  const state = states.find((s) => s.code === stateCode);
  return state ? { state } : { error: `Choose the ${stateLabelFor(country, states).toLowerCase()}` };
}

/**
 * Address rules (wizard step 1 and clinic edits): the state comes from the country's list (a country without a list
 * may type one or leave it out) and the postal code must fit the country's format. Cleans `value` in place.
 */
export async function checkAddress(value, fields) {
  const country = WORLD_COUNTRY_BY_CODE[value.country];
  const { state, free, error } = await stateFor(value.country, value.stateCode);
  if (error) fields.stateCode = error;
  else if (state) value.state = state.name;
  else Object.assign(value, { stateCode: '', state: free ? value.state : '' });
  checkClinicPhone(value, fields);
  if (!country.postal) value.postalCode = '';
  else if (!value.postalCode) fields.postalCode = `Enter the ${country.postal.label}`;
  else if (country.postal.pattern && !new RegExp(country.postal.pattern).test(value.postalCode)) {
    fields.postalCode = `That doesn't look like a ${country.name} ${country.postal.label}${country.postal.example ? `, e.g. ${country.postal.example}` : ''}`;
  }
}

/** Tax rules (wizard step 2 and clinic edits): no tax number where there is no sales tax; else it must fit the format. */
export function checkTax(value, tax, fields) {
  if (tax.none) Object.assign(value, { taxRegistered: false, taxId: '' }); // no VAT/GST in this country
  else if (value.taxRegistered) {
    const id = value.taxId.replace(/\s+/g, '');
    if (!id) fields.taxId = `Enter the ${tax.idLabel}`;
    else if (tax.pattern && !new RegExp(tax.pattern).test(id)) {
      fields.taxId = `That doesn't look like a valid ${tax.idLabel}${tax.example ? `, e.g. ${tax.example}` : ''}`;
    } else value.taxId = id;
  } else {
    value.taxId = '';
  }
}

/** Validate one wizard step against the draft so far. Returns the cleaned value to store. */
export async function validateStep(n, body, data) {
  let value;
  try {
    value = parse(schemas[n], body);
  } catch (err) {
    // Report a missing state and a wrong phone number with the other field errors, not only after they are fixed.
    if (n === 1 && err.extra?.fields && !err.extra.fields.stateCode) {
      const { error } = await stateFor(body?.country, body?.stateCode);
      if (error) err.extra.fields.stateCode = error;
    }
    if (n === 1 && err.extra?.fields && !err.extra.fields.phone && WORLD_COUNTRY_BY_CODE[body?.country]) {
      checkClinicPhone({ phone: body.phone, country: body.country }, err.extra.fields);
    }
    if (n === 4 && err.extra?.fields && !err.extra.fields.mobile) checkOwnerMobile({ ...body }, err.extra.fields);
    throw err;
  }
  const fields = {};

  if (n === 1) {
    if (!value.specialties.includes(value.primarySpecialty)) {
      fields.primarySpecialty = 'Choose one of the specialties offered';
    } else {
      // Primary first, no duplicates: lists across the admin panel then show it first.
      value.specialties = [value.primarySpecialty, ...new Set(value.specialties.filter((s) => s !== value.primarySpecialty))];
    }
    await checkAddress(value, fields);
  }

  if (n === 2) {
    const region = await regionFor(data.details?.country, data.details?.stateCode);
    if (!region) throw validationError({ country: "Add the clinic's country to its address in step 1 first." });
    if (!value.timezone) value.timezone = region.timezone;
    else if (!region.timezones.some((t) => t.value === value.timezone)) fields.timezone = `Choose a time zone in ${region.country.name}`;
    const { tax } = region;
    checkTax(value, tax, fields);
    const slug = await slugAvailability(value.slug, { city: data.details?.city });
    if (!slug.available) fields.slug = slug.message;
    Object.assign(value, {
      country: region.country.code,
      currency: region.currency.code,
      dataRegion: region.dataRegion.value,
      language: region.language.value,
      dateFormat: region.dateFormat,
      // For the "Clinic so far" summary.
      timezoneAbbr: region.timezones.find((t) => t.value === value.timezone)?.abbr ?? null,
      taxName: tax.name,
    });
  }

  if (n === 3) {
    const plan = await getPlan(value.planCode);
    if (!plan?.available) fields.planCode = 'Choose a plan';
    // The plan's starting seats, monthly, no trial; the subscription starts when the clinic is created.
    else Object.assign(value, { seats: plan.min_practitioners, billingCycle: 'monthly', trialDays: 0 });
  }

  if (n === 4) {
    checkOwnerMobile(value, fields);
    if (value.practitionerType && !data.details?.specialties?.includes(value.practitionerType)) {
      fields.practitionerType = 'Choose one of the specialties the clinic offers';
    }
    if (await ownerEmailInUse(value.email)) fields.email = 'This email already belongs to another clinic workspace';
  }

  if (Object.keys(fields).length) throw validationError(fields);
  return value;
}

/** S11 "Checks" list. level: ok | warn | error. Any error blocks creation. */
export async function reviewChecks(draft) {
  const d = draft.data;
  const checks = [];
  for (const n of Object.keys(STEP_KEYS).map(Number)) {
    if (draft.max_step_completed < n) checks.push({ level: 'error', text: `Step ${n} (${STEP_LABELS[n]}) isn't finished`, step: n });
  }
  // Regional settings follow the address: if the clinic's country changed after step 2, step 2 must be saved again.
  if (d.workspace && d.details?.country && d.workspace.country !== d.details.country) {
    checks.push({ level: 'error', text: "The clinic's country changed: check the regional settings again", step: 2 });
  }
  if (checks.length) return checks;

  // Drafts saved before the primary specialty existed must go back through step 1.
  if (!d.details.primarySpecialty) {
    checks.push({ level: 'error', text: 'Choose the primary specialty', step: 1 });
  }
  // The owner's practitioner type must be a specialty the clinic still offers (step 1 may have changed since).
  if (d.owner.practitionerType && !d.details.specialties.includes(d.owner.practitionerType)) {
    checks.push({ level: 'error', text: "The owner's practitioner type isn't one of the clinic's specialties", step: 4 });
  }

  const slug = await slugAvailability(d.workspace.slug, { city: d.details.city });
  checks.push(slug.available ? { level: 'ok', text: 'Workspace name available' } : { level: 'error', text: slug.message, step: 2 });

  checks.push(
    (await ownerEmailInUse(d.owner.email))
      ? { level: 'error', text: 'Owner email already belongs to another workspace', step: 4 }
      : { level: 'ok', text: 'Owner email not used by another workspace' },
  );

  const plan = await getPlan(d.plan.planCode);
  // Drafts started before a plan was withdrawn must pick an offered one.
  if (!plan.available) checks.push({ level: 'error', text: `The ${plan.name} plan is no longer offered: choose a plan`, step: 3 });
  // Modules follow the plan and specialties, so they always fit the plan; only the seats need checking.
  const seatsOk = d.plan.seats >= plan.min_practitioners && (plan.max_practitioners == null || d.plan.seats <= plan.max_practitioners);
  checks.push(
    seatsOk
      ? { level: 'ok', text: `Plan allows ${d.plan.seats} practitioner seat${d.plan.seats === 1 ? '' : 's'}` }
      : { level: 'error', text: `The ${plan.name} plan doesn't allow ${d.plan.seats} seats`, step: 3 },
  );

  // Drafts saved before addresses had a country must go back through step 1.
  if (!d.details.country) checks.push({ level: 'error', text: "Add the country to the clinic's address", step: 1 });
  if (!d.details.logoPath) checks.push({ level: 'warn', text: 'Logo not uploaded (owner can add later)', step: 1 });
  return checks;
}

const addDays = (isoDate, days) => {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
};
const addCycle = (isoDate, cycle) => {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  if (cycle === 'yearly') dt.setUTCFullYear(dt.getUTCFullYear() + 1);
  else dt.setUTCMonth(dt.getUTCMonth() + 1);
  return dt.toISOString().slice(0, 10);
};

export const CREATE_STEPS = [
  { key: 'workspace', label: 'Isolated workspace and database space created' },
  { key: 'region', label: 'Region, currency, time zone and tax applied' },
  { key: 'plan', label: 'Plan, modules and limits switched on' },
  { key: 'starter', label: 'Starter catalog, roles, templates and forms loaded' },
  { key: 'invite', label: 'Owner invite by email and SMS' },
];

/**
 * S12: create everything in one transaction. If any part fails, nothing is created,
 * the draft is kept (status 'failed') and the admin can retry.
 */
export async function createClinicFromDraft(draftId, admin, { ip }) {
  let failedAt = CREATE_STEPS[0];
  let created;
  try {
    created = await tx(async (c) => {
      const draft = (await c.query('SELECT * FROM clinic_drafts WHERE id = $1 FOR UPDATE', [draftId])).rows[0];
      if (!draft) throw new HttpError(404, 'NOT_FOUND', 'This draft no longer exists.');
      if (draft.status === 'completed') throw new HttpError(409, 'ALREADY_CREATED', 'This clinic was already created.', { clinicId: draft.clinic_id });
      const { details, workspace, plan: planChoice, owner } = draft.data;
      const starter = STARTER;
      const plan = await getPlan(planChoice.planCode, c);
      const modules = defaultModules(details, plan);
      // Currency and data region are worked out again from the country, never taken from the draft as typed.
      const region = await regionFor(workspace.country, details.stateCode);

      // 1. workspace
      failedAt = CREATE_STEPS[0];
      // Drafts saved before the subscription section was removed may still carry a trial; it starts today.
      const startDate = today();
      const trialDays = planChoice.trialDays ?? 0;
      const seats = planChoice.seats ?? plan.min_practitioners;
      const billingCycle = planChoice.billingCycle ?? 'monthly';
      const trialEnds = trialDays > 0 ? addDays(startDate, trialDays) : null;
      const status = trialEnds ? 'trial' : 'active';
      const clinic = (
        await c.query(
          `INSERT INTO clinics (slug, display_name, legal_name, registration_no, specialties, phone, email,
                                address_line, city, postal_code, logo_path, country, currency, timezone, language, date_format,
                                data_region, tax_registered, tax_id, invoice_prefix, status, is_pilot, terms_accepted_at,
                                migration_review_requested, settings, onboarding, created_by, primary_specialty,
                                address_country, address_line2, state)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,NULL,$23,$24,$25,$26,$27,$28,$29,$30)
           RETURNING *`,
          [
            workspace.slug, details.displayName, details.legalName || null, details.registrationNo || null,
            details.specialties, details.phone, details.email, details.addressLine, details.city, details.postalCode || null,
            details.logoPath || null,
            // 2. region, currency, time zone and tax
            workspace.country, region.currency.code, workspace.timezone, workspace.language, workspace.dateFormat,
            region.dataRegion.value, workspace.taxRegistered, workspace.taxId || null, workspace.invoicePrefix || null,
            // Not a pilot, terms acceptance not recorded (NULL above) and no migration review: none is asked in the wizard.
            status, false, false,
            { booking_rules: starter.bookingRules ? BOOKING_RULES : null, booking_page_published: false },
            {},
            admin.id,
            details.primarySpecialty,
            details.country, details.addressLine2 || null, details.state || null,
          ],
        )
      ).rows[0];

      // 3. plan, modules and limits
      failedAt = CREATE_STEPS[2];
      await c.query(
        `INSERT INTO clinic_subscriptions (clinic_id, plan_code, practitioner_seats, staff_logins_included, billing_cycle,
                                           trial_days, start_date, trial_ends_at, renews_at, discount_code, storage_gb,
                                           sms_per_month, whatsapp_per_month)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          clinic.id, plan.code, seats, plan.staff_logins_included, billingCycle, trialDays,
          startDate, trialEnds, trialEnds ?? addCycle(startDate, billingCycle),
          null, modules.limits.storageGb, modules.limits.smsPerMonth, modules.limits.whatsappPerMonth,
        ],
      );
      for (const key of [...CORE_MODULE_KEYS, ...modules.enabled]) {
        await c.query('INSERT INTO clinic_modules (clinic_id, module_key) VALUES ($1, $2)', [clinic.id, key]);
      }

      // 4. starter catalog, roles, templates and forms
      failedAt = CREATE_STEPS[3];
      if (starter.services) {
        for (const sp of details.specialties) {
          for (const [name, duration, buffer] of starterServices(sp)) {
            await c.query(
              'INSERT INTO clinic_services (clinic_id, specialty, name, duration_min, buffer_min, test_only) VALUES ($1, $2, $3, $4, $5, $6)',
              [clinic.id, sp, name, duration, buffer, isTestSpecialty(sp)],
            );
          }
        }
      }
      // Every clinic has the system roles (the menu and permissions follow them).
      await ensureRoles(clinic.id, c);
      if (starter.templates) {
        const channels = ['email', ...['sms', 'whatsapp'].filter((ch) => modules.enabled.includes(ch))];
        for (const [key, body] of Object.entries(MESSAGE_TEMPLATES)) {
          for (const ch of channels) {
            await c.query('INSERT INTO clinic_message_templates (clinic_id, key, channel, body) VALUES ($1, $2, $3, $4)', [clinic.id, key, ch, body]);
          }
        }
      }
      if (starter.forms) {
        const forms = [...new Map([...FORMS.base, ...details.specialties.flatMap(starterForms)].map((f) => [f.key, f])).values()];
        for (const f of forms) {
          await c.query('INSERT INTO clinic_forms (clinic_id, key, title, version) VALUES ($1, $2, $3, $4)', [clinic.id, f.key, f.title, f.version]);
        }
      }

      // 5. owner (the invite is sent after commit)
      failedAt = CREATE_STEPS[4];
      const ownerRow = (
        await c.query(
          `INSERT INTO clinic_users (clinic_id, name, email, mobile, role, is_practitioner, practitioner_type, is_billing_contact, specialty, display_name, service_ids)
           VALUES ($1, $2, $3, $4, 'owner', $5, $6, $7, $8, CASE WHEN $5 THEN $2 END,
                   COALESCE((SELECT array_agg(id ORDER BY created_at) FROM clinic_services WHERE clinic_id = $1 AND specialty = $8 AND is_active), '{}'))
           RETURNING id`,
          [
            clinic.id, owner.fullName, owner.email, owner.mobile, !!owner.practitionerType,
            // The owner is always the billing contact; the wizard no longer asks.
            owner.practitionerType ? specialtyInfo(owner.practitionerType).practitioner : null, true, owner.practitionerType || null,
          ],
        )
      ).rows[0];

      await c.query(`UPDATE clinic_drafts SET status = 'completed', clinic_id = $1, last_error = NULL WHERE id = $2`, [clinic.id, draftId]);
      await audit(
        { actorId: admin.id, action: 'clinic.created', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, meta: { slug: clinic.slug, plan: plan.code }, ip },
        c,
      );
      return { clinic, ownerId: ownerRow.id };
    });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.error('[create clinic] failed at', failedAt.key, err);
    const friendly =
      err.code === '23505' ? 'The workspace name or an email was just taken by another clinic. Change it and retry.' : err.message;
    await query(`UPDATE clinic_drafts SET status = 'failed', last_error = $1 WHERE id = $2 AND status <> 'completed'`, [
      `${failedAt.label}: ${friendly}`, draftId,
    ]);
    throw new HttpError(500, 'CREATE_FAILED', `Creation stopped at "${failedAt.label}". Nothing was half-created; the draft is kept.`, {
      failedStep: failedAt.key,
      detail: friendly,
    });
  }

  // The owner's invite goes out once the workspace exists. A failed send never undoes the clinic; it can be resent.
  const invite = await sendOwnerInvite(created.ownerId, admin, { ip });

  const c = created.clinic;
  const sub = (await query('SELECT trial_ends_at FROM clinic_subscriptions WHERE clinic_id = $1', [c.id])).rows[0];
  return {
    clinic: {
      id: c.id, name: c.display_name, slug: c.slug, status: c.status, trialEndsAt: sub.trial_ends_at,
      signInUrl: clinicSignInUrl(c.slug), bookingUrl: clinicBookingUrl(c.slug),
    },
    steps: CREATE_STEPS.map((s) => ({ ...s, status: s.key === 'invite' ? invite.status : 'done' })),
    invite,
    devNote: config.isProd ? null : 'Development mode: emails and SMS are written to server/.outbox instead of being sent.',
  };
}
