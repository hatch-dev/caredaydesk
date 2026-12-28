// Charges for lab tests done and medicines handed out, waiting to go on an invoice (patient_charges). They join the
// draft invoice when the visit is signed, or are added at the desk: to a visit's draft, or to a new invoice from the
// patient record. The invoice line and the charge point at each other once, so nothing is billed twice; taking the
// line off a draft makes the charge "to bill" again.
import { query } from '../db.js';
import { HttpError } from '../lib/http.js';
import { isUuid } from '../lib/records.js';

export async function addCharge(t, clinic, { patientId, visitId = null, kind, sourceId, name, amount, taxRateId = null, by }) {
  if (!(Number(amount) > 0)) return;
  await t.query(
    `INSERT INTO patient_charges (clinic_id, patient_id, visit_id, kind, source_id, name, amount, tax_rate_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (kind, source_id) DO NOTHING`,
    [clinic.id, patientId, visitId, kind, sourceId, name.slice(0, 200), amount, taxRateId, by],
  );
}

/** Takes back charges that aren't on an invoice yet. Returns the names of those that already are. */
export async function dropCharges(t, kind, sourceIds) {
  await t.query('DELETE FROM patient_charges WHERE kind = $1 AND source_id = ANY($2) AND invoice_item_id IS NULL', [kind, sourceIds]);
  return (await t.query('SELECT name FROM patient_charges WHERE kind = $1 AND source_id = ANY($2)', [kind, sourceIds])).rows.map((r) => r.name);
}

/** What a patient still has to be billed for. */
export async function openCharges(clinic, patientId, db = { query }) {
  return (await db.query(
    `SELECT id, kind, name, amount, visit_id, created_at FROM patient_charges WHERE clinic_id = $1 AND patient_id = $2 AND invoice_item_id IS NULL ORDER BY created_at`,
    [clinic.id, patientId],
  )).rows.map((c) => ({ id: c.id, kind: c.kind, name: c.name, amount: Number(c.amount), visitId: c.visit_id, at: c.created_at }));
}

/**
 * Puts charges on a draft invoice, each as its own line. `which`: { visitId } for a visit's own, or { ids }.
 * `rateOf`: from visits.js taxRates(). The caller recomputes the invoice. Returns how many were added.
 */
export async function billCharges(t, clinic, invoice, { patientId, visitId = null, ids = null }, rateOf) {
  const picked = ids ? [...new Set((Array.isArray(ids) ? ids : []).filter(isUuid))] : null;
  if (picked && !picked.length) return 0;
  const { rows } = await t.query(
    `SELECT * FROM patient_charges WHERE clinic_id = $1 AND patient_id = $2 AND invoice_item_id IS NULL
        AND ${picked ? 'id = ANY($3)' : 'visit_id = $3'} ORDER BY created_at FOR UPDATE`,
    [clinic.id, patientId, picked ?? visitId],
  );
  if (picked && rows.length !== picked.length) throw new HttpError(409, 'ALREADY_BILLED', 'One of these charges was just billed. Refresh the page.');
  let sort = Number((await t.query('SELECT coalesce(max(sort), -1) + 1 AS n FROM invoice_items WHERE invoice_id = $1', [invoice.id])).rows[0].n);
  for (const c of rows) {
    const rate = rateOf(c.tax_rate_id);
    const line = (await t.query(
      'INSERT INTO invoice_items (invoice_id, name, price, tax_name, tax_rate, sort) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [invoice.id, c.name, c.amount, rate.name, Number(rate.rate), sort++],
    )).rows[0];
    await t.query('UPDATE patient_charges SET invoice_item_id = $2 WHERE id = $1', [c.id, line.id]);
  }
  return rows.length;
}

/** The price and tax rate of a test or medicine, checked. */
export async function checkPrice(clinic, body, errors, db = { query }) {
  let price = null;
  if (body?.price !== '' && body?.price != null) {
    price = Number(body.price);
    if (!(price >= 0) || price > 10_000_000) errors.price = 'Enter a price';
  }
  let taxRateId = null;
  if (body?.taxRateId) {
    taxRateId = isUuid(body.taxRateId) && (await db.query('SELECT id FROM clinic_tax_rates WHERE id = $1 AND clinic_id = $2', [body.taxRateId, clinic.id])).rows[0]?.id;
    if (!taxRateId) errors.taxRateId = 'Choose a tax rate';
  }
  return { price, taxRateId };
}
export async function taxOptions(clinic, db = { query }) {
  return (await db.query('SELECT id, name, rate FROM clinic_tax_rates WHERE clinic_id = $1 ORDER BY rate, lower(name)', [clinic.id])).rows.map((r) => ({ id: r.id, name: r.name, rate: Number(r.rate) }));
}
