// A02.7 Tax & invoices: the clinic's tax number, whether prices include tax, its tax rates (each service uses one),
// and how invoice and receipt numbers look. Issued invoices and receipts never change; new settings apply to the
// next one. Numbers come from clinic_counters through nextNumber().
import { z } from 'zod';
import { pool, query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { WORLD_COUNTRY_BY_CODE } from '../worldCountries.js';
import { regionFor } from './region.js';
import { clinicToday } from './staff.js';

// The usual standard rate where we know it, offered as a starter rate next to "Exempt (healthcare)".
const STANDARD_RATE = {
  GB: 20, IE: 23, DE: 19, FR: 20, NL: 21, ES: 21, IT: 22, BE: 21, AT: 20, PT: 23, SE: 25, DK: 25, FI: 25.5, PL: 23,
  AE: 5, SA: 15, OM: 5, BH: 10, SG: 9, AU: 10, NZ: 15, CA: 5, ZA: 15, KE: 16, NG: 7.5, LK: 18, NP: 13, BD: 15, PK: 18,
  MY: 8, TH: 7, PH: 12, ID: 11, VN: 10, JP: 10, TR: 20, EG: 14,
};
const EXEMPT = { name: 'Exempt (healthcare)', rate: 0, note: 'Most clinical services' };

function starterRates(country, tax) {
  if (country === 'IN') {
    return [EXEMPT, { name: 'GST 18%', rate: 18, note: 'Cosmetic services, products' }, { name: 'GST 5%', rate: 5, note: 'Some medicines' }];
  }
  const r = STANDARD_RATE[country];
  return tax.none || r == null ? [EXEMPT] : [EXEMPT, { name: `${tax.name} ${r}%`, rate: r, note: 'Cosmetic services, products' }];
}

/**
 * Gives a clinic its starter rates the first time they are needed, and moves its services from the old
 * exempt/standard choice onto them (standard → the highest rate). Safe to call on every read.
 */
export async function ensureTaxRates(clinic, db = pool) {
  const has = (await db.query('SELECT EXISTS (SELECT 1 FROM clinic_tax_rates WHERE clinic_id = $1) AS x', [clinic.id])).rows[0].x;
  const unlinked = (await db.query('SELECT EXISTS (SELECT 1 FROM clinic_services WHERE clinic_id = $1 AND tax_rate_id IS NULL) AS x', [clinic.id])).rows[0].x;
  if (has && !unlinked) return;
  const run = async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`tax:${clinic.id}`]);
    if (!(await t.query('SELECT 1 FROM clinic_tax_rates WHERE clinic_id = $1 LIMIT 1', [clinic.id])).rows.length) {
      const { tax } = await regionFor(clinic.country);
      for (const r of starterRates(clinic.country, tax)) {
        await t.query('INSERT INTO clinic_tax_rates (clinic_id, name, rate, note) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [clinic.id, r.name, r.rate, r.note]);
      }
    }
    await t.query(
      `UPDATE clinic_services s SET tax_rate_id = (
         SELECT r.id FROM clinic_tax_rates r WHERE r.clinic_id = s.clinic_id
          ORDER BY CASE WHEN s.tax_code = 'standard' THEN -r.rate ELSE r.rate END, r.created_at LIMIT 1)
        WHERE s.clinic_id = $1 AND s.tax_rate_id IS NULL`,
      [clinic.id],
    );
  };
  await (db === pool ? tx(run) : run(db));
}

/** The clinic's rates, lowest first, each with how many services use it. */
export async function listTaxRates(clinic) {
  await ensureTaxRates(clinic);
  const { rows } = await query(
    `SELECT r.*, (SELECT count(*)::int FROM clinic_services s WHERE s.tax_rate_id = r.id) AS services
       FROM clinic_tax_rates r WHERE r.clinic_id = $1 ORDER BY r.rate, lower(r.name)`,
    [clinic.id],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, rate: Number(r.rate), note: r.note, services: r.services }));
}

/** The rate a new service gets: the lowest (usually exempt). */
export async function defaultTaxRateId(clinic, db = pool) {
  await ensureTaxRates(clinic, db);
  return (await db.query('SELECT id FROM clinic_tax_rates WHERE clinic_id = $1 ORDER BY rate, created_at LIMIT 1', [clinic.id])).rows[0]?.id ?? null;
}

// ---------------------------------------------------------------- numbering
// A format is text with {YYYY}, {YY}, {MM} and one running number like {0001} (its width is the zero padding).
const TOKEN = /\{(YYYY|YY|MM|0*1)\}/g;
const LITERAL = /^[A-Za-z0-9\-/_.#]*$/;

export function checkFormat(format) {
  const s = String(format ?? '').trim();
  if (!s) return 'Enter a number format';
  if (s.length > 40) return 'Use at most 40 characters';
  if (!LITERAL.test(s.replace(TOKEN, ''))) return 'Use letters, numbers, - / _ . # and {YYYY}, {YY}, {MM}, {0001}';
  const counters = s.match(/\{0*1\}/g) ?? [];
  if (counters.length !== 1) return 'Include one running number, like {0001}';
  return null;
}

const periodOf = (format, today) => {
  const [y, m] = today.split('-').map(Number);
  if (/\{(YYYY|YY)\}/.test(format)) return /\{MM\}/.test(format) ? y * 100 + m : y;
  return 0;
};

/** The number `n` in this format on this day ('YYYY-MM-DD'). */
export function formatNumber(format, n, today) {
  const [y, m] = today.split('-');
  return format.replace(TOKEN, (_, k) => (k === 'YYYY' ? y : k === 'YY' ? y.slice(2) : k === 'MM' ? m : String(n).padStart(k.length, '0')));
}

const DEFAULTS = (clinic) => ({
  // The admin may have given an invoice prefix when the clinic was created.
  invoiceFormat: clinic.invoice_prefix ? `${clinic.invoice_prefix}{0001}` : 'INV-{YYYY}-{0001}',
  receiptFormat: 'RCP-{YYYY}-{0001}',
  creditFormat: 'CN-{0001}', // credit notes (B03); not editable yet
  footer: `Thank you for visiting ${clinic.display_name}`,
  pricesIncludeTax: false,
});
export const invoicingOf = (clinic) => ({ ...DEFAULTS(clinic), ...(clinic.settings?.invoicing ?? {}) });

async function lastNumber(db, clinicId, kind, period) {
  return (await db.query('SELECT last FROM clinic_counters WHERE clinic_id = $1 AND kind = $2 AND period = $3', [clinicId, kind, period])).rows[0]?.last ?? 0;
}

/** Takes the next invoice or receipt number inside transaction `t`. */
export async function nextNumber(t, clinic, kind) {
  const format = invoicingOf(clinic)[`${kind}Format`];
  const today = clinicToday(clinic);
  const { rows: [r] } = await t.query(
    `INSERT INTO clinic_counters (clinic_id, kind, period, last) VALUES ($1, $2, $3, 1)
     ON CONFLICT (clinic_id, kind, period) DO UPDATE SET last = clinic_counters.last + 1 RETURNING last`,
    [clinic.id, kind, periodOf(format, today)],
  );
  return formatNumber(format, r.last, today);
}

/** The next running number for each kind of period, so the page can preview any format. */
async function nextFor(clinic, kind) {
  const today = clinicToday(clinic);
  const [y, m] = today.split('-').map(Number);
  return {
    running: (await lastNumber(pool, clinic.id, kind, 0)) + 1,
    yearly: (await lastNumber(pool, clinic.id, kind, y)) + 1,
    monthly: (await lastNumber(pool, clinic.id, kind, y * 100 + m)) + 1,
  };
}

// ---------------------------------------------------------------- the page
export async function taxSettings(clinic) {
  const { tax } = await regionFor(clinic.country);
  const inv = invoicingOf(clinic);
  return {
    tax: {
      type: tax.none ? null : `${tax.name} (${WORLD_COUNTRY_BY_CODE[clinic.country]?.name ?? clinic.country})`,
      none: !!tax.none, idLabel: tax.idLabel, example: tax.example,
    },
    taxId: clinic.tax_id ?? '',
    pricesIncludeTax: !!inv.pricesIncludeTax,
    rates: await listTaxRates(clinic),
    invoiceFormat: inv.invoiceFormat,
    receiptFormat: inv.receiptFormat,
    footer: inv.footer,
    today: clinicToday(clinic),
    next: { invoice: await nextFor(clinic, 'invoice'), receipt: await nextFor(clinic, 'receipt') },
    saved: !!clinic.settings?.invoicing,
  };
}

/** One line for the setup overview. */
export async function taxSummary(clinic) {
  const { tax } = await regionFor(clinic.country);
  const inv = invoicingOf(clinic);
  const reg = tax.none ? 'No sales tax' : clinic.tax_id ? `${tax.idLabel} ${clinic.tax_id}` : `Not registered for ${tax.name}`;
  return `${reg} · prices ${inv.pricesIncludeTax ? 'include' : 'plus'} tax · invoices like ${formatNumber(inv.invoiceFormat, 1, clinicToday(clinic))}`;
}

const settingsSchema = z.object({
  taxId: z.string().trim().toUpperCase().max(30, 'Use at most 30 characters').default(''),
  pricesIncludeTax: z.boolean().default(false),
  invoiceFormat: z.string().default(''),
  receiptFormat: z.string().default(''),
  footer: z.string().trim().max(120, 'Use at most 120 characters').default(''),
  // Start the running number elsewhere, e.g. to carry on from an earlier system. It only moves forward.
  invoiceNext: z.coerce.number({ message: 'Enter a number' }).int('Enter a whole number').min(1, 'Enter 1 or more').max(99_999_999, 'Enter a smaller number').optional(),
  receiptNext: z.coerce.number({ message: 'Enter a number' }).int('Enter a whole number').min(1, 'Enter 1 or more').max(99_999_999, 'Enter a smaller number').optional(),
});
const LABELS = { taxId: 'Tax number', pricesIncludeTax: 'Prices include tax', invoiceFormat: 'Invoice number', receiptFormat: 'Receipt number', footer: 'Footer note' };

export async function saveTaxSettings({ clinic, user, ip }, body) {
  const v = parse(settingsSchema, body);
  const { tax } = await regionFor(clinic.country);
  const fields = {};
  v.taxId = v.taxId.replace(/\s+/g, '');
  if (tax.none) v.taxId = '';
  else if (v.taxId && tax.pattern && !new RegExp(tax.pattern).test(v.taxId)) {
    fields.taxId = `That doesn't look like a valid ${tax.idLabel}${tax.example ? `, e.g. ${tax.example}` : ''}`;
  }
  for (const k of ['invoiceFormat', 'receiptFormat']) {
    v[k] = v[k].trim();
    const bad = checkFormat(v[k]);
    if (bad) fields[k] = bad;
  }
  if (!fields.invoiceFormat && !fields.receiptFormat && v.invoiceFormat === v.receiptFormat) fields.receiptFormat = 'Use a different format from invoices';
  const today = clinicToday(clinic);
  const restart = [];
  for (const kind of ['invoice', 'receipt']) {
    const want = v[`${kind}Next`];
    if (want == null || fields[`${kind}Format`]) continue;
    const period = periodOf(v[`${kind}Format`], today);
    const last = await lastNumber(pool, clinic.id, kind, period);
    if (want === last + 1) continue;
    if (want <= last) fields[`${kind}Next`] = `${formatNumber(v[`${kind}Format`], last, today)} is already used. Use ${last + 1} or more.`;
    else restart.push({ kind, period, last: want - 1, label: `Next ${kind} number ${formatNumber(v[`${kind}Format`], want, today)}` });
  }
  if (Object.keys(fields).length) throw validationError(fields);

  const before = { ...invoicingOf(clinic), taxId: clinic.tax_id ?? '' };
  const changed = Object.keys(LABELS).filter((k) => before[k] !== v[k]).map((k) => LABELS[k]);
  if (!clinic.settings?.invoicing && !changed.length && !restart.length) changed.push('Tax and invoices');
  changed.push(...restart.map((r) => r.label));
  if (changed.length) {
    const invoicing = { pricesIncludeTax: v.pricesIncludeTax, invoiceFormat: v.invoiceFormat, receiptFormat: v.receiptFormat, footer: v.footer };
    await tx(async (t) => {
      await t.query(
        `UPDATE clinics SET tax_id = $2, tax_registered = $3, settings = jsonb_set(coalesce(settings, '{}'), '{invoicing}', $4::jsonb) WHERE id = $1`,
        [clinic.id, v.taxId || null, !!v.taxId, JSON.stringify(invoicing)],
      );
      // Moved forward only, and checked again here, so two saves at once can't hand out a number twice.
      for (const r of restart) {
        await t.query(
          `INSERT INTO clinic_counters (clinic_id, kind, period, last) VALUES ($1, $2, $3, $4)
           ON CONFLICT (clinic_id, kind, period) DO UPDATE SET last = greatest(clinic_counters.last, EXCLUDED.last)`,
          [clinic.id, r.kind, r.period, r.last],
        );
      }
      await logChange(t, { clinic, user, ip, changed: changed.join(', ') });
    });
  }
  const fresh = (await query('SELECT * FROM clinics WHERE id = $1', [clinic.id])).rows[0];
  return { changed, ...(await taxSettings(fresh)) };
}

// ---------------------------------------------------------------- rates
const rateSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(40, 'Use at most 40 characters'),
  rate: z.number({ error: 'Enter the rate' }).min(0, 'Enter a rate from 0 to 100').max(100, 'Enter a rate from 0 to 100')
    .transform((r) => Math.round(r * 100) / 100),
  note: z.string().trim().max(80, 'Use at most 80 characters').default(''),
});

const logChange = (t, { clinic, user, ip, changed }) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section: 'Tax and invoices', changed } }, t);

async function checkRate(clinic, body, id = null) {
  const v = parse(rateSchema, body);
  const dup = await query('SELECT 1 FROM clinic_tax_rates WHERE clinic_id = $1 AND lower(name) = lower($2) AND ($3::uuid IS NULL OR id <> $3)', [clinic.id, v.name, id]);
  if (dup.rows.length) throw validationError({ name: 'There is already a rate with this name' });
  return v;
}

const pct = (r) => `${Number(r)}%`;

export async function addTaxRate({ clinic, user, ip }, body) {
  await ensureTaxRates(clinic);
  const v = await checkRate(clinic, body);
  await tx(async (t) => {
    await t.query('INSERT INTO clinic_tax_rates (clinic_id, name, rate, note) VALUES ($1, $2, $3, $4)', [clinic.id, v.name, v.rate, v.note]);
    await logChange(t, { clinic, user, ip, changed: `${v.name} (${pct(v.rate)}) added` });
  });
  return { rates: await listTaxRates(clinic) };
}

async function getRate(clinic, id) {
  const r = /^[0-9a-f-]{36}$/i.test(id) ? (await query('SELECT * FROM clinic_tax_rates WHERE clinic_id = $1 AND id = $2', [clinic.id, id])).rows[0] : null;
  if (!r) throw new HttpError(404, 'NOT_FOUND', "That tax rate doesn't exist.");
  return r;
}

export async function updateTaxRate({ clinic, user, ip }, id, body) {
  const before = await getRate(clinic, id);
  const v = await checkRate(clinic, body, id);
  const changed = [before.name !== v.name && 'name', Number(before.rate) !== v.rate && `rate ${pct(before.rate)} → ${pct(v.rate)}`, before.note !== v.note && 'typically for'].filter(Boolean);
  if (changed.length) {
    await tx(async (t) => {
      await t.query('UPDATE clinic_tax_rates SET name = $3, rate = $4, note = $5 WHERE clinic_id = $1 AND id = $2', [clinic.id, id, v.name, v.rate, v.note]);
      await logChange(t, { clinic, user, ip, changed: `${v.name}: ${changed.join(', ')}` });
    });
  }
  return { rates: await listTaxRates(clinic) };
}

/** A rate can go only when no service uses it, and the clinic keeps at least one. */
export async function deleteTaxRate({ clinic, user, ip }, id) {
  const r = await getRate(clinic, id);
  const used = (await query('SELECT count(*)::int AS n FROM clinic_services WHERE tax_rate_id = $1', [id])).rows[0].n;
  if (used) throw new HttpError(409, 'RATE_IN_USE', `${used === 1 ? 'A service uses' : `${used} services use`} this rate. Give ${used === 1 ? 'it' : 'them'} another rate in Services & prices first.`);
  const total = (await query('SELECT count(*)::int AS n FROM clinic_tax_rates WHERE clinic_id = $1', [clinic.id])).rows[0].n;
  if (total <= 1) throw new HttpError(409, 'LAST_RATE', 'Keep at least one tax rate.');
  await tx(async (t) => {
    await t.query('DELETE FROM clinic_tax_rates WHERE id = $1', [id]);
    await logChange(t, { clinic, user, ip, changed: `${r.name} removed` });
  });
  return { rates: await listTaxRates(clinic) };
}
