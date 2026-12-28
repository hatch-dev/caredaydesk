// An invoice outside a visit (B01), raised from the patient record: products sold, a charge agreed by phone, a missed
// appointment fee. Lines come from the clinic's services; it is issued straight away (advances are used first) and
// payment can be taken then or later from the same page. Issued invoices are never edited, as in the visit.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { isUuid } from './overview.js';
import { PAYMENT_STATE, applyAdvances, assertDayOpen, dueOf, paymentStateOf } from './billing.js';
import { invoicingOf, nextNumber } from './taxInvoices.js';
import { approveDiscount, discountApprovers, invoiceJson, recompute, taxRates } from './visits.js';
import { deskMethodsOf, onlinePaymentsOn } from './clinicPayments.js';
import { lastLink, sendInvoiceLink } from './payLinks.js';
import { mayTouchInvoice } from './invoiceList.js';
import { OFFERED } from '../lib/offered.js';
import { billCharges, openCharges } from './charges.js';
import { invoiceIssued, paymentReceived } from './notifyEvents.js';

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const level = (user) => user.permissions?.['billing.invoices'] ?? 'none';
function requireFull(user) {
  if (level(user) !== 'full') throw new HttpError(403, 'FORBIDDEN', 'Your role can’t raise invoices or take payments.');
}
async function patientOf(db, clinic, id) {
  const p = isUuid(id) && (await db.query(
    'SELECT p.id, p.name, p.patient_no FROM clinic_patients cp JOIN patients p ON p.id = cp.patient_id WHERE cp.clinic_id = $1 AND p.id = $2',
    [clinic.id, id],
  )).rows[0];
  if (!p) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that patient.');
  return p;
}

/** What the new-invoice page needs: the patient and the services that can go on it. */
export async function invoiceForm(clinic, user, patientId) {
  requireFull(user);
  const patient = await patientOf({ query }, clinic, patientId);
  const services = (await query(
    `SELECT id, name, price FROM clinic_services WHERE clinic_id = $1 AND is_active AND ${OFFERED()} ORDER BY name`,
    [clinic.id],
  )).rows.map((s) => ({ id: s.id, name: s.name, price: s.price == null ? null : Number(s.price) }));
  return { patient: { id: patient.id, name: patient.name, patientNo: patient.patient_no }, services, charges: await openCharges(clinic, patientId), discountLimit: Number(user.permissions?.['billing.discount'] ?? 0), approvers: await discountApprovers(clinic, user) };
}

/** Raises and issues the invoice. Body: { items: [{ serviceId, qty, price, discountPct }], charges: [id], billToTaxId }. */
export async function raiseInvoice({ clinic, user, ip }, patientId, body) {
  requireFull(user);
  const limit = Number(user.permissions?.['billing.discount'] ?? 0);
  return tx(async (t) => {
    const patient = await patientOf(t, clinic, patientId);
    const services = new Map((await t.query(`SELECT id, name, price, tax_rate_id FROM clinic_services WHERE clinic_id = $1 AND is_active`, [clinic.id])).rows.map((s) => [s.id, s]));
    const errors = {};
    const items = (Array.isArray(body?.items) ? body.items : []).slice(0, 30).map((it, i) => {
      const s = services.get(it?.serviceId);
      if (!s) errors[`items.${i}.serviceId`] = 'Choose an item';
      const qty = Number(it?.qty ?? 1);
      if (!Number.isInteger(qty) || qty < 1 || qty > 99) errors[`items.${i}.qty`] = 'Enter 1 to 99';
      const price = it?.price === '' || it?.price == null ? Number(s?.price ?? 0) : Number(it.price);
      if (!(price >= 0) || price > 10_000_000) errors[`items.${i}.price`] = 'Enter the charge';
      const pct = Number(it?.discountPct || 0);
      if (!(pct >= 0 && pct <= 100)) errors[`items.${i}.discountPct`] = 'Enter 0 to 100';
      // Charging less than the list price is a discount too.
      const list = Number(s?.price ?? 0);
      const off = r2(list > 0 ? Math.max(pct, 100 - (price * (100 - pct)) / list) : pct);
      return { s, qty, price: r2(price), pct: r2(pct), off };
    });
    const over = items.filter((it) => it.off > limit);
    if (over.length && !Object.keys(errors).length && !body?.approval?.by) {
      for (const it of over) errors[`items.${items.indexOf(it)}.${it.pct > limit ? 'discountPct' : 'price'}`] = `That is ${it.off}% off. Your discount limit is ${limit}%: a manager needs to approve it.`;
    }
    const charges = Array.isArray(body?.charges) ? body.charges.slice(0, 100) : [];
    if (!items.length && !charges.length) errors.items = 'Add an item';
    const taxId = String(body?.billToTaxId ?? '').trim().toUpperCase();
    if (taxId && !/^[0-9A-Z]{8,20}$/.test(taxId)) errors.billToTaxId = 'Enter a valid tax number (e.g. GSTIN)';
    if (Object.keys(errors).length) throw validationError(errors);
    const approvedBy = over.length ? await approveDiscount(t, { clinic, user }, Math.max(...over.map((it) => it.off)), body.approval) : null;

    const rateOf = await taxRates(t, clinic);
    const inv = (await t.query(
      'INSERT INTO invoices (clinic_id, patient_id, prices_include_tax, bill_to_tax_id) VALUES ($1, $2, $3, $4) RETURNING id',
      [clinic.id, patient.id, invoicingOf(clinic).pricesIncludeTax === true, taxId],
    )).rows[0];
    for (const [i, it] of items.entries()) {
      const rate = rateOf(it.s.tax_rate_id);
      await t.query(
        'INSERT INTO invoice_items (invoice_id, service_id, name, qty, price, discount_pct, tax_name, tax_rate, sort) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [inv.id, it.s.id, it.s.name, it.qty, it.price, it.pct, rate.name, Number(rate.rate), i],
      );
    }
    if (charges.length) await billCharges(t, clinic, inv, { patientId: patient.id, ids: charges }, rateOf);
    await recompute(t, inv.id);
    const total = Number((await t.query('SELECT total FROM invoices WHERE id = $1', [inv.id])).rows[0].total);
    const number = await nextNumber(t, clinic, 'invoice');
    const fresh = (await t.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [inv.id])).rows[0];
    const paid = await applyAdvances(t, clinic, fresh, total);
    await t.query(
      `UPDATE invoices SET status = 'issued', number = $2, issued_at = now(), issued_by = $3, paid = $4, payment_state = $5, updated_at = now() WHERE id = $1`,
      [inv.id, number, user.id, paid, paymentStateOf({ total, paid })],
    );
    const discounted = items.filter((it) => it.off > 0).map((it) => `${it.s.name}: ${it.off}%`);
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'invoice.issued', clinicId: clinic.id, targetType: 'invoice', targetId: inv.id, ip,
      meta: { number, total, outsideVisit: true, ...(discounted.length ? { discounts: discounted } : {}), ...(approvedBy ? { approvedBy: approvedBy.name } : {}) },
    }, t);
    await invoiceIssued(t, clinic, inv.id, user.id);
    return { id: inv.id, number };
  });
}

async function loadIssued(db, clinic, id, lock = false) {
  const inv = isUuid(id) && (await db.query(`SELECT * FROM invoices WHERE id = $1 AND clinic_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, clinic.id])).rows[0];
  if (!inv) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that invoice.');
  return inv;
}

/** One invoice with its lines, payments and receipts (any invoice of the clinic; a visit's links back to the visit). */
export async function getInvoice(clinic, user, id) {
  if (!['view', 'full'].includes(level(user))) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include invoices and payments.');
  const inv = await loadIssued({ query }, clinic, id);
  const p = (await query('SELECT id, name, patient_no FROM patients WHERE id = $1', [inv.patient_id])).rows[0];
  const visit = inv.visit_id ? (await query('SELECT appointment_id FROM visits WHERE id = $1', [inv.visit_id])).rows[0] : null;
  return {
    invoice: { ...(await invoiceJson(clinic, inv)), paymentStateLabel: PAYMENT_STATE[inv.payment_state] },
    patient: { id: p.id, name: p.name, patientNo: p.patient_no }, appointmentId: visit?.appointment_id ?? null,
    canPay: level(user) === 'full', payMethods: deskMethodsOf(clinic),
    canSendLink: level(user) === 'full' && onlinePaymentsOn(clinic), payLink: await lastLink({ invoiceId: inv.id }),
    canRemind: level(user) === 'full' && inv.status === 'issued' && dueOf(inv) > 0.005 && await mayTouchInvoice(clinic, user, inv.id),
    remindedAt: inv.reminded_at, remindedVia: inv.reminded_via,
  };
}

/** POST /invoices/:id/pay-link: sends the patient a link to pay what is due (BL-11). */
export async function linkInvoice(ctx, id) {
  requireFull(ctx.user);
  return sendInvoiceLink(ctx, await loadIssued({ query }, ctx.clinic, id));
}

/** Payment or part-payment on an issued invoice. Body: { payments: [{ method, amount, reference }] }. */
export async function payInvoice({ clinic, user, ip }, id, body) {
  requireFull(user);
  return tx(async (t) => {
    const inv = await loadIssued(t, clinic, id, true);
    if (inv.status !== 'issued') throw new HttpError(409, 'NOT_ISSUED', 'Only an issued invoice can be paid.');
    await assertDayOpen(t, clinic);
    const due = dueOf(inv);
    const errors = {};
    const methods = deskMethodsOf(clinic);
    const rows = (Array.isArray(body?.payments) ? body.payments : []).slice(0, 6).map((p, i) => {
      if (!methods.includes(p?.method)) errors[`payments.${i}.method`] = 'Choose how they paid';
      const amount = r2(Number(p?.amount));
      if (!(amount > 0)) errors[`payments.${i}.amount`] = 'Enter the amount';
      const reference = String(p?.reference ?? '').trim();
      if (reference.length > 60) errors[`payments.${i}.reference`] = 'Use at most 60 characters';
      if (p?.method === 'upi' && !reference) errors[`payments.${i}.reference`] = 'Enter the UTR';
      if (p?.method === 'bank' && !reference) errors[`payments.${i}.reference`] = 'Enter the transfer reference';
      if (p?.method === 'card' && !reference) errors[`payments.${i}.reference`] = 'Enter the POS approval code';
      return { method: p?.method, amount, reference };
    });
    if (!rows.length) errors.payments = 'Add a payment';
    const sum = r2(rows.reduce((s, p) => s + (p.amount > 0 ? p.amount : 0), 0));
    if (!errors.payments && sum > due) errors.payments = `That is more than the ${due} due`;
    if (Object.keys(errors).length) throw validationError(errors);
    const paid = r2(Number(inv.paid) + sum);
    const receipt = (await t.query(
      'INSERT INTO receipts (clinic_id, invoice_id, number, total, balance, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [clinic.id, inv.id, await nextNumber(t, clinic, 'receipt'), sum, dueOf({ ...inv, paid }), user.id],
    )).rows[0];
    for (const p of rows) {
      await t.query(
        'INSERT INTO invoice_payments (clinic_id, invoice_id, receipt_id, method, amount, reference, collected_by, collected_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [clinic.id, inv.id, receipt.id, p.method, p.amount, p.reference, user.id, receipt.created_at],
      );
    }
    await t.query('UPDATE invoices SET paid = $2, payment_state = $3, updated_at = now() WHERE id = $1', [inv.id, paid, paymentStateOf({ ...inv, paid })]);
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'payment.recorded', clinicId: clinic.id, targetType: 'invoice', targetId: inv.id, ip,
      meta: { invoice: inv.number, receipt: receipt.number, amount: sum, methods: rows.map((p) => p.method) },
    }, t);
    await paymentReceived(t, clinic, { invoiceId: inv.id, patientId: inv.patient_id, amount: sum, receipt: receipt.number, forWhat: inv.number, actorId: user.id });
    return { ok: true, receiptId: receipt.id, number: receipt.number };
  });
}

/**
 * CS-23, the "charge" rule: a missed visit (no-show, or a cancel inside the free-cancellation window) is billed at the
 * service's full price, and a deposit paid online counts towards it. Call inside the cancelling transaction. Returns
 * the invoice number, or null when there is nothing to bill (no price, or already billed).
 */
export async function chargeMissed(t, clinic, a, { by = null, why }) {
  // Every service of the booking (several when it was booked as one visit).
  const ids = [a.service_id, ...(a.extra_service_ids ?? [])];
  const rows = (await t.query('SELECT id, name, price, tax_rate_id FROM clinic_services WHERE id = ANY($1)', [ids])).rows;
  const lines = ids.map((id) => rows.find((r) => r.id === id)).filter((s) => s && Number(s.price) > 0);
  if (!lines.length) return null;
  if ((await t.query('SELECT 1 FROM invoices WHERE missed_appointment_id = $1', [a.id])).rows.length) return null;
  const rateOf = await taxRates(t, clinic);
  const inv = (await t.query(
    'INSERT INTO invoices (clinic_id, patient_id, prices_include_tax, missed_appointment_id) VALUES ($1, $2, $3, $4) RETURNING id',
    [clinic.id, a.patient_id, invoicingOf(clinic).pricesIncludeTax === true, a.id],
  )).rows[0];
  for (const [i, s] of lines.entries()) {
    const rate = rateOf(s.tax_rate_id);
    await t.query(
      'INSERT INTO invoice_items (invoice_id, service_id, name, price, tax_name, tax_rate, sort) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [inv.id, s.id, `${s.name} (${why})`, Number(s.price), rate.name, Number(rate.rate), i],
    );
  }
  await recompute(t, inv.id);
  const total = Number((await t.query('SELECT total FROM invoices WHERE id = $1', [inv.id])).rows[0].total);
  let paid = 0;
  const deposits = (await t.query(
    `SELECT * FROM patient_payments pp WHERE appointment_id = $1 AND kind = 'deposit' AND status = 'paid'
        AND NOT EXISTS (SELECT 1 FROM invoice_payments ip WHERE ip.patient_payment_id = pp.id)`,
    [a.id],
  )).rows;
  for (const d of deposits) {
    const amount = r2(Math.min(Number(d.amount), total - paid));
    if (amount <= 0) break;
    await t.query(
      `INSERT INTO invoice_payments (clinic_id, invoice_id, patient_payment_id, method, amount, reference, state, collected_at) VALUES ($1, $2, $3, 'deposit', $4, $5, 'gateway_verified', $6)`,
      [clinic.id, inv.id, d.id, amount, d.receipt_no ?? d.provider_ref ?? '', d.paid_at ?? new Date()],
    );
    paid = r2(paid + amount);
  }
  const number = await nextNumber(t, clinic, 'invoice');
  await t.query(
    `UPDATE invoices SET status = 'issued', number = $2, issued_at = now(), issued_by = $3, paid = $4, payment_state = $5, updated_at = now() WHERE id = $1`,
    [inv.id, number, by, paid, paymentStateOf({ total, paid })],
  );
  await audit({
    actorType: by ? 'clinic_user' : 'system', actorId: by, action: 'invoice.issued', clinicId: clinic.id, targetType: 'invoice', targetId: inv.id,
    meta: { number, total, missed: a.ref, why },
  }, t);
  return number;
}
