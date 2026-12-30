// S13: editing a clinic after creation, section by section, with the same rules as the create-clinic wizard.
// Workspace name, country, currency and data region are locked after creation (a database trigger enforces it),
// so none of them is editable here; the clinic's address stays in its country for the same reason.
import { MODULES, SPECIALTIES, specialtyInfo } from '../catalog.js';
import { isTestSpecialty, starterForms, starterServices } from '../specialtyPacks.js';
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { digits, refuseStaffMobile } from './contacts.js';
import { listStates } from './geo.js';
import { regionFor } from './region.js';
import { checkAddress, checkOwnerMobile, checkTax, defaultModules, getPlan, schemas, stateFor } from './clinicSetup.js';

const SPECIALTY_MODULE_KEYS = MODULES.filter((m) => m.group === 'specialty').map((m) => m.key);

/**
 * clinic_users.practitioner_type holds the practitioner label ("Dentist"); the forms work with the specialty key. For a
 * specialty the clinic typed in, the label is the specialty name, which is also its key.
 */
export const practitionerKey = (label) => (label ? SPECIALTIES.find((s) => s.practitioner === label)?.key ?? label : '');

/** The code of the clinic's state in its country's list (only the name is stored). */
export async function stateCodeOf(clinic) {
  if (!clinic.state) return '';
  const states = await listStates(clinic.address_country ?? clinic.country);
  return states.find((s) => s.name.toLowerCase() === clinic.state.toLowerCase())?.code ?? '';
}

const pick = (schema, keys) => schema.pick(Object.fromEntries(keys.map((k) => [k, true])));

const SECTIONS = {
  identity: {
    label: 'Clinic identity',
    schema: pick(schemas[1], ['displayName', 'legalName', 'registrationNo', 'specialties', 'primarySpecialty']),
    fields: { displayName: 'display name', legalName: 'registered business name', registrationNo: 'registration no.', specialties: 'specialties', primarySpecialty: 'primary specialty' },
  },
  contact: {
    label: 'Address and contact',
    schema: pick(schemas[1], ['phone', 'email', 'addressLine', 'addressLine2', 'city', 'stateCode', 'state', 'postalCode']),
    fields: { addressLine: 'address line 1', addressLine2: 'address line 2', city: 'city', state: 'state', postalCode: 'postal code', phone: 'phone', email: 'email' },
  },
  region: {
    label: 'Region and tax',
    schema: pick(schemas[2], ['timezone', 'taxRegistered', 'taxId', 'invoicePrefix']),
    fields: { timezone: 'time zone', taxRegistered: 'tax registration', taxId: 'tax number', invoicePrefix: 'invoice prefix' },
  },
  owner: {
    label: 'Owner account',
    schema: pick(schemas[4], ['fullName', 'email', 'mobile', 'mobileCountry', 'practitionerType']),
    fields: { fullName: 'name', email: 'email', mobile: 'mobile', practitionerType: 'practitioner type' },
  },
};
export const SECTION_KEYS = Object.keys(SECTIONS);

/** CS-34: the owner adds or removes specialties from the clinic's profile, by the platform's rules. */
export function saveSpecialties({ clinic, user, ip }, body) {
  if (user.role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Only the owner can change the clinic’s specialties.');
  return updateClinicSection(clinic, 'identity', {
    displayName: clinic.display_name, legalName: clinic.legal_name ?? '', registrationNo: clinic.registration_no ?? '',
    specialties: body?.specialties, primarySpecialty: body?.primarySpecialty,
  }, { id: user.id, actorType: 'clinic_user' }, { ip });
}

const same = (a, b) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');
const changedFields = (section, before, after) =>
  Object.keys(SECTIONS[section].fields).filter((k) => k in after && !same(before[k], after[k]));

async function ownerOf(clinicId, db = { query }) {
  return (await db.query(`SELECT * FROM clinic_users WHERE clinic_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1`, [clinicId])).rows[0];
}

/**
 * Save one section of a clinic. Returns { changed: [field labels], inviteRevoked? }.
 * Nothing is written (and nothing logged) when no value changed.
 */
export async function updateClinicSection(clinic, section, body, admin, { ip }) {
  const def = SECTIONS[section];
  if (!def) throw new HttpError(404, 'NOT_FOUND', "That section doesn't exist.");
  const c = clinic;
  const country = c.address_country ?? c.country;
  let value;
  try {
    value = parse(def.schema, body);
  } catch (err) {
    // As in the wizard: report a missing state with the other field errors.
    if (section === 'contact' && err.extra?.fields && !err.extra.fields.stateCode) {
      const { error } = await stateFor(country, body?.stateCode);
      if (error) err.extra.fields.stateCode = error;
    }
    throw err;
  }
  const fields = {};
  let before;
  let write;
  const extra = {};

  if (section === 'identity') {
    if (!value.specialties.includes(value.primarySpecialty)) fields.primarySpecialty = 'Choose one of the specialties offered';
    else value.specialties = [value.primarySpecialty, ...new Set(value.specialties.filter((s) => s !== value.primarySpecialty))];
    const owner = await ownerOf(c.id);
    const ownerKey = practitionerKey(owner?.practitioner_type);
    if (ownerKey && !value.specialties.includes(ownerKey)) {
      fields.specialties = `The owner is set up as a ${owner.practitioner_type}: keep ${specialtyInfo(ownerKey).label} or change the owner's practitioner type first`;
    }
    before = {
      displayName: c.display_name, legalName: c.legal_name ?? '', registrationNo: c.registration_no ?? '',
      specialties: c.specialties, primarySpecialty: c.primary_specialty ?? '',
    };
    write = async (t) => {
      await t.query(
        'UPDATE clinics SET display_name = $2, legal_name = $3, registration_no = $4, specialties = $5, primary_specialty = $6 WHERE id = $1',
        [c.id, value.displayName, value.legalName || null, value.registrationNo || null, value.specialties, value.primarySpecialty],
      );
      if (same(before.specialties, value.specialties) && before.primarySpecialty === value.primarySpecialty) return;
      // Specialty modules follow the specialties, as at creation (primary first, up to the plan's limit).
      const sub = (await t.query('SELECT plan_code FROM clinic_subscriptions WHERE clinic_id = $1', [c.id])).rows[0];
      const plan = await getPlan(sub.plan_code, t);
      const wanted = defaultModules(value, plan).enabled.filter((k) => SPECIALTY_MODULE_KEYS.includes(k));
      await t.query('DELETE FROM clinic_modules WHERE clinic_id = $1 AND module_key = ANY($2) AND NOT (module_key = ANY($3))', [c.id, SPECIALTY_MODULE_KEYS, wanted]);
      for (const key of wanted) {
        await t.query('INSERT INTO clinic_modules (clinic_id, module_key) VALUES ($1, $2) ON CONFLICT DO NOTHING', [c.id, key]);
      }
      // A newly offered specialty gets its starter services and forms; nothing the clinic already has is removed.
      for (const sp of value.specialties.filter((s) => !before.specialties.includes(s))) {
        const has = (await t.query('SELECT 1 FROM clinic_services WHERE clinic_id = $1 AND specialty = $2 LIMIT 1', [c.id, sp])).rowCount;
        if (!has) {
          for (const [name, duration, buffer] of starterServices(sp)) {
            await t.query('INSERT INTO clinic_services (clinic_id, specialty, name, duration_min, buffer_min, test_only) VALUES ($1, $2, $3, $4, $5, $6)', [c.id, sp, name, duration, buffer, isTestSpecialty(sp)]);
          }
        }
        for (const f of starterForms(sp)) {
          await t.query('INSERT INTO clinic_forms (clinic_id, key, title, version) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [c.id, f.key, f.title, f.version]);
        }
      }
    };
  }

  if (section === 'contact') {
    value.country = country; // the address stays in the clinic's country
    await checkAddress(value, fields);
    before = {
      addressLine: c.address_line, addressLine2: c.address_line2 ?? '', city: c.city, state: c.state ?? '', postalCode: c.postal_code ?? '',
      phone: c.phone, email: c.email,
    };
    write = (t) =>
      t.query(
        `UPDATE clinics SET address_line = $2, address_line2 = $3, city = $4, state = $5, postal_code = $6, phone = $7, email = $8,
                            address_country = $9 WHERE id = $1`,
        [c.id, value.addressLine, value.addressLine2 || null, value.city, value.state || null, value.postalCode || null, value.phone, value.email, country],
      );
  }

  if (section === 'region') {
    const region = await regionFor(c.country, await stateCodeOf(c));
    if (!value.timezone) value.timezone = c.timezone;
    else if (!region.timezones.some((t) => t.value === value.timezone)) fields.timezone = `Choose a time zone in ${region.country.name}`;
    checkTax(value, region.tax, fields);
    before = { timezone: c.timezone, taxRegistered: c.tax_registered, taxId: c.tax_id ?? '', invoicePrefix: c.invoice_prefix ?? '' };
    write = (t) =>
      t.query('UPDATE clinics SET timezone = $2, tax_registered = $3, tax_id = $4, invoice_prefix = $5 WHERE id = $1', [
        c.id, value.timezone, value.taxRegistered, value.taxId || null, value.invoicePrefix || null,
      ]);
  }

  if (section === 'owner') {
    const owner = await ownerOf(c.id);
    if (!owner) throw new HttpError(404, 'NOT_FOUND', "This clinic's owner doesn't exist.");
    const ownerKey = practitionerKey(owner.practitioner_type);
    before = { fullName: owner.name, email: owner.email.toLowerCase(), mobile: owner.mobile ?? '', practitionerType: ownerKey };
    checkOwnerMobile(value, fields);
    delete value.mobileCountry; // only for checking the number
    if (value.email !== before.email) {
      if (owner.status === 'active') fields.email = 'The owner signs in with this email. They change it themselves once signed in.';
      else {
        const taken = await query(`SELECT 1 FROM clinic_users WHERE lower(email) = $1 AND status <> 'disabled' AND id <> $2 LIMIT 1`, [value.email, owner.id]);
        if (taken.rowCount) fields.email = 'This email already belongs to a clinic workspace';
      }
    }
    if (ownerKey && !value.practitionerType) {
      const booked = (await query(`SELECT count(*)::int AS n FROM appointments WHERE clinic_id = $1 AND practitioner_id = $2 AND status IN ('confirmed', 'arrived', 'in_treatment') AND ends_at > now()`, [c.id, owner.id])).rows[0].n;
      if (booked) fields.practitionerType = `The owner has ${booked} upcoming appointment${booked === 1 ? '' : 's'}. The clinic moves or cancels them first.`;
    }
    if (value.practitionerType && !c.specialties.includes(value.practitionerType)) {
      fields.practitionerType = 'Choose one of the specialties the clinic offers';
    } else if (value.practitionerType && !ownerKey && config.seatLimits) {
      // Becoming a practitioner takes a seat (when seats are limited).
      const { rows } = await query(
        `SELECT s.practitioner_seats AS seats,
                (SELECT count(*)::int FROM clinic_users u WHERE u.clinic_id = s.clinic_id AND u.is_practitioner AND u.status <> 'disabled') AS used
           FROM clinic_subscriptions s WHERE s.clinic_id = $1`,
        [c.id],
      );
      if (rows[0].used >= rows[0].seats) {
        fields.practitionerType = `All ${rows[0].seats} practitioner seats are in use. Add seats with Change plan first.`;
      }
    }
    write = async (t) => {
      if (digits(value.mobile) !== digits(before.mobile)) await refuseStaffMobile(t, c.id, value.mobile, owner.id);
      await t.query(
        `UPDATE clinic_users SET name = $2, email = $3, mobile = $4, is_practitioner = $5, practitioner_type = $6, specialty = $7,
                display_name = COALESCE(display_name, CASE WHEN $5 THEN $2 END) WHERE id = $1`,
        [owner.id, value.fullName, value.email, value.mobile, !!value.practitionerType, value.practitionerType ? specialtyInfo(value.practitionerType).practitioner : null, value.practitionerType || null],
      );
      if (value.email !== before.email) {
        // A link sent to the old address must stop working; the admin sends a new invite to the new one.
        const revoked = await t.query(
          'UPDATE clinic_invites SET revoked_at = now() WHERE clinic_user_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL',
          [owner.id],
        );
        extra.inviteRevoked = revoked.rowCount > 0;
      }
    };
  }

  if (Object.keys(fields).length) throw validationError(fields);
  const changed = changedFields(section, before, value);
  if (!changed.length) return { changed: [] };
  await tx(async (t) => {
    await write(t);
    await audit(
      {
        actorType: admin.actorType ?? 'admin', actorId: admin.id, action: 'clinic.updated', clinicId: c.id, targetType: 'clinic', targetId: c.id, ip,
        meta: { section: def.label, changed: changed.map((k) => def.fields[k]).join(', ') },
      },
      t,
    );
  });
  return { changed: changed.map((k) => def.fields[k]), ...extra };
}
