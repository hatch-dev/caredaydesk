// Billing outside the visit screens: the Invoices list, credit notes and refunds (B03) and the day's collections with
// reconciliation and close of day (B04). Nothing is deleted: a refund, or a credit kept as an advance, is a credit
// note against an invoice; staff request it and a manager approves it with their 2-step code. A closed day's
// payments are locked.
import crypto from 'node:crypto';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { addDays, localParts, zonedInstant } from '../lib/zonedTime.js';
import { confirmOwn, clinicToday } from './staff.js';
import { nextNumber } from './taxInvoices.js';
import { unclosedDays } from './unclosedDays.js';
import { dayClosedWith, paymentMismatch, refundAsked, refundDecided } from './notifyEvents.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const REFUND_REASONS = ['Cancelled within policy', 'Billing error', 'Duplicate payment', 'Treatment not done', 'Goodwill', 'Other'];
export const REFUND_METHODS = { gateway: 'Back through the gateway', cash: 'Cash', bank: 'Bank transfer / UPI' };
const METHOD_LABEL = { cash: 'Cash', card: 'Card (POS)', upi: 'UPI', bank: 'Bank transfer', deposit: 'Deposit (online)', online: 'Online', credit: 'Advance (credit note)' };
export const PAYMENT_STATE = { unpaid: 'Unpaid', partially_paid: 'Partially paid', paid: 'Paid', refunded: 'Refunded', part_refunded: 'Part-refunded' };
const RECON = { recorded_offline: 'Recorded offline', gateway_verified: 'Gateway verified', reconciled: 'Reconciled', mismatch: 'Mismatch', pending: 'Pending · not counted' };
const GATEWAY_METHODS = ['deposit', 'online'];

// ---------------------------------------------------------------- invoice money
/** What is still to pay: the total less credit notes, less what was paid and not refunded. */
export const dueOf = (inv) => r2(Number(inv.total) - Number(inv.credited ?? 0) - (Number(inv.paid) - Number(inv.refunded ?? 0)));
/** Payment state, kept apart from the invoice's own state (draft / issued). */
export function paymentStateOf(inv) {
  const paid = Number(inv.paid);
  const refunded = Number(inv.refunded ?? 0);
  // Money still owed comes first, also after a refund or a credit note.
  if (dueOf(inv) > 0.005) return paid - refunded > 0.005 ? 'partially_paid' : 'unpaid';
  if (refunded > 0) return paid - refunded <= 0.005 ? 'refunded' : 'part_refunded';
  return paid <= 0 && !(Number(inv.credited ?? 0) > 0) ? 'unpaid' : 'paid';
}

// ---------------------------------------------------------------- who may do what
const level = (user) => user.permissions?.['billing.invoices'] ?? 'none';
export function requireView(user) {
  if (!['view', 'full'].includes(level(user))) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include invoices and payments.');
}
function requireFull(user) {
  if (level(user) !== 'full') throw new HttpError(403, 'FORBIDDEN', 'Your role can view invoices and payments only.');
}
const canApprove = (user) => user.permissions?.['billing.refunds'] === true;
function requireApprover(user, what) {
  if (!canApprove(user)) throw new HttpError(403, 'FORBIDDEN', `Your role can’t ${what}. Ask a manager.`);
}

/** Whose money: everyone's for those who run the clinic's appointments or approve refunds, else the bills of their own patients' visits. */
export const seesAll = (user) => canApprove(user) || user.permissions?.['calendar.view'] === 'all';
function requireAll(user) {
  requireView(user);
  if (!seesAll(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include the clinic’s refunds and collections.');
}

// ---------------------------------------------------------------- an invoice in a list (the Invoices page: invoiceList.js)
export const INVOICE_SELECT = `
  SELECT i.*, p.name AS patient, p.patient_no, v.appointment_id
    FROM invoices i JOIN patients p ON p.id = i.patient_id LEFT JOIN visits v ON v.id = i.visit_id`;
export function invoiceRow(i) {
  return {
    id: i.id, number: i.number, status: i.status, statusLabel: i.status === 'draft' ? 'Draft' : i.status === 'issued' ? 'Issued' : 'Cancelled',
    paymentState: i.payment_state, paymentStateLabel: PAYMENT_STATE[i.payment_state] ?? i.payment_state,
    date: i.issued_at ?? i.created_at, patient: { id: i.patient_id, name: i.patient, patientNo: i.patient_no }, appointmentId: i.appointment_id,
    total: Number(i.total), paid: Number(i.paid), refunded: Number(i.refunded), credited: Number(i.credited), due: Math.max(0, dueOf(i)),
    remindedAt: i.reminded_at,
  };
}

/** A patient's balance (R05): what they owe on issued invoices, and advances (credit notes) not used yet. */
export async function patientBalance(clinic, patientId) {
  const [due, adv] = await Promise.all([
    query(
      `SELECT coalesce(sum(greatest(total - credited - (paid - refunded), 0)), 0) AS n FROM invoices
        WHERE clinic_id = $1 AND patient_id = $2 AND status = 'issued'`,
      [clinic.id, patientId],
    ),
    query(`SELECT coalesce(sum(amount - used), 0) AS n FROM credit_notes WHERE clinic_id = $1 AND patient_id = $2 AND kind = 'credit' AND status = 'credited'`, [clinic.id, patientId]),
  ]);
  return { due: r2(due.rows[0].n), advance: r2(adv.rows[0].n) };
}

/** Takes the patient's unused advances off a newly issued invoice, inside the issuing transaction. Returns the amount. */
export async function applyAdvances(t, clinic, inv, upTo) {
  const credits = (await t.query(
    `SELECT * FROM credit_notes WHERE clinic_id = $1 AND patient_id = $2 AND kind = 'credit' AND status = 'credited' AND used < amount ORDER BY created_at FOR UPDATE`,
    [clinic.id, inv.patient_id],
  )).rows;
  let applied = 0;
  for (const c of credits) {
    const amount = r2(Math.min(Number(c.amount) - Number(c.used), upTo - applied));
    if (amount <= 0) break;
    await t.query(
      `INSERT INTO invoice_payments (clinic_id, invoice_id, credit_note_id, method, amount, reference, state) VALUES ($1, $2, $3, 'credit', $4, $5, 'reconciled')`,
      [clinic.id, inv.id, c.id, amount, c.number],
    );
    await t.query('UPDATE credit_notes SET used = used + $2, updated_at = now() WHERE id = $1', [c.id, amount]);
    applied = r2(applied + amount);
  }
  return applied;
}

/** What is left of a booking's paid deposit after the bill stays with the patient as an advance (BL-05). Inside the billing transaction. */
export async function keepRestOfDeposits(t, clinic, appointment, by) {
  const { rows } = await t.query(
    `SELECT pp.id, pp.amount - coalesce((SELECT sum(ip.amount) FROM invoice_payments ip WHERE ip.patient_payment_id = pp.id), 0)
                             - coalesce((SELECT sum(c.amount) FROM credit_notes c WHERE c.deposit_payment_id = pp.id AND c.status <> 'rejected'), 0) AS rest
       FROM patient_payments pp WHERE pp.appointment_id = $1 AND pp.kind = 'deposit' AND pp.status = 'paid'`,
    [appointment.id],
  );
  for (const d of rows) {
    const rest = r2(d.rest);
    if (rest <= 0) continue;
    const number = await nextNumber(t, clinic, 'credit');
    await t.query(
      `INSERT INTO credit_notes (clinic_id, invoice_id, deposit_payment_id, patient_id, number, kind, amount, reason, note, status, requested_by, decided_at)
       VALUES ($1, NULL, $2, $3, $4, 'credit', $5, 'Deposit more than the bill', '', 'credited', $6, now())`,
      [clinic.id, d.id, appointment.patient_id, number, rest, by],
    );
    await audit({ actorType: 'clinic_user', actorId: by, action: 'credit_note.kept', clinicId: clinic.id, targetType: 'appointment', targetId: appointment.id, meta: { number, amount: rest } }, t);
  }
}

// ---------------------------------------------------------------- B03 credit notes and refunds
const ABOUT = { all: 'Everything on the invoice', other: 'Other treatments, not a lab test' };
const CN_SELECT = `
  SELECT c.*, i.number AS invoice_no, p.name AS patient, ip.method AS payment_method, ip.reference AS payment_ref,
         rq.name AS requested_by_name, dc.name AS decided_by_name, it.name AS about_item
    FROM credit_notes c LEFT JOIN invoices i ON i.id = c.invoice_id JOIN patients p ON p.id = c.patient_id
    LEFT JOIN invoice_payments ip ON ip.id = c.payment_id LEFT JOIN invoice_items it ON it.id = c.invoice_item_id
    LEFT JOIN clinic_users rq ON rq.id = c.requested_by LEFT JOIN clinic_users dc ON dc.id = c.decided_by`;
function cnStatus(c) {
  if (c.status === 'pending') return 'Waiting for approval';
  if (c.status === 'rejected') return 'Rejected';
  if (c.status === 'credited') return 'Kept as advance';
  if (c.status === 'applied') return 'Taken off the bill';
  if (c.status === 'approved') return 'Approved · to pay out';
  return c.method === 'gateway' ? 'Refunded · gateway confirmed' : 'Refunded · recorded offline';
}
function cnJson(c) {
  return {
    id: c.id, number: c.number, kind: c.kind, kindLabel: c.kind === 'refund' ? 'Refund to patient' : c.kind === 'adjust' ? 'Correction to the bill' : 'Credit kept as advance',
    invoice: c.invoice_id ? { id: c.invoice_id, number: c.invoice_no } : null, deposit: !!c.deposit_payment_id, patient: c.patient, amount: Number(c.amount), reason: c.reason, note: c.note,
    about: c.about === 'item' ? c.about_item : ABOUT[c.about] ?? null,
    method: c.method, methodLabel: c.method ? REFUND_METHODS[c.method] : null,
    payment: c.kind === 'adjust' ? 'Not paid yet' : c.deposit_payment_id ? 'Online deposit' : c.payment_method ? `${METHOD_LABEL[c.payment_method] ?? c.payment_method}${c.payment_ref ? ` · ${c.payment_ref}` : ''}` : null,
    status: c.status, statusLabel: cnStatus(c), requestedBy: c.requested_by_name, requestedAt: c.created_at, decidedBy: c.decided_by_name, decidedAt: c.decided_at,
    rejectReason: c.reject_reason, paidOut: c.gateway_ref ?? (c.payout_ref ? `${REFUND_METHODS[c.method]} · ${c.payout_ref}` : null),
  };
}

export async function refundsPage(clinic, user) {
  requireAll(user);
  const [pending, recent] = await Promise.all([
    query(`${CN_SELECT} WHERE c.clinic_id = $1 AND c.status = 'pending' ORDER BY c.created_at`, [clinic.id]),
    // Approved ones still to be paid out stay on top, however old they are.
    query(`${CN_SELECT} WHERE c.clinic_id = $1 AND c.status <> 'pending' ORDER BY c.status = 'approved' DESC, coalesce(c.decided_at, c.created_at) DESC LIMIT 60`, [clinic.id]),
  ]);
  return {
    pending: pending.rows.map(cnJson), recent: recent.rows.map(cnJson), reasons: REFUND_REASONS,
    methods: Object.entries(REFUND_METHODS).map(([key, label]) => ({ key, label })),
    canRequest: level(user) === 'full', canApprove: canApprove(user),
  };
}

/** Per payment of an issued invoice: how much can still be refunded or credited (pending requests count). */
async function refundable(db, invoiceId) {
  const { rows } = await db.query(
    `SELECT ip.*, ip.amount - coalesce((SELECT sum(c.amount) FROM credit_notes c WHERE c.payment_id = ip.id AND c.status <> 'rejected'), 0) AS left_amount
       FROM invoice_payments ip WHERE ip.invoice_id = $1 ORDER BY ip.collected_at, ip.seq`,
    [invoiceId],
  );
  return rows.map((p) => ({
    id: p.id, method: p.method, label: `${METHOD_LABEL[p.method] ?? p.method} ${Number(p.amount)}${p.reference ? ` · ${p.reference}` : ''}`,
    amount: Number(p.amount), refundable: r2(Math.max(0, Number(p.left_amount))), gateway: GATEWAY_METHODS.includes(p.method),
  }));
}

/** What is still unpaid on an invoice and not waiting in another correction: a credit note can take it off the bill. */
async function unpaidPart(db, inv) {
  const waiting = Number((await db.query(`SELECT coalesce(sum(amount), 0) AS n FROM credit_notes WHERE invoice_id = $1 AND kind = 'adjust' AND status = 'pending'`, [inv.id])).rows[0].n);
  return r2(Math.max(0, dueOf(inv) - waiting));
}

async function loadInvoice(clinic, id, db = { query }) {
  const inv = isUuid(id) ? (await db.query(`${INVOICE_SELECT} WHERE i.id = $1 AND i.clinic_id = $2`, [id, clinic.id])).rows[0] : null;
  if (!inv) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that invoice.');
  return inv;
}

/**
 * What a credit note on this invoice can be for, when it has a lab test (the lab's amount depends on it): each test, the
 * other treatments, everything. Each with the most it can still take. Empty when there is nothing to ask.
 */
async function aboutOptions(db, inv) {
  const { rows } = await db.query(
    `SELECT ii.id, ii.name, ii.amount, EXISTS (SELECT 1 FROM patient_charges c WHERE c.invoice_item_id = ii.id AND c.kind = 'lab') AS lab,
            coalesce((SELECT sum(n.amount) FROM credit_notes n WHERE n.invoice_item_id = ii.id AND n.status <> 'rejected'), 0) AS taken
       FROM invoice_items ii WHERE ii.invoice_id = $1 ORDER BY ii.sort, ii.id`,
    [inv.id],
  );
  const labs = rows.filter((l) => l.lab);
  if (!labs.length) return [];
  const others = rows.filter((l) => !l.lab);
  const left = (n) => Math.max(0, r2(n));
  const options = labs.map((l) => ({ key: l.id, label: l.name, most: left(Number(l.amount) - Number(l.taken)) }));
  if (others.length) {
    const taken = Number((await db.query(`SELECT coalesce(sum(amount), 0) AS n FROM credit_notes WHERE invoice_id = $1 AND about = 'other' AND status <> 'rejected'`, [inv.id])).rows[0].n);
    options.push({ key: 'other', label: ABOUT.other, most: left(others.reduce((s, l) => s + Number(l.amount), 0) - taken) });
  }
  if (rows.length > 1) options.push({ key: 'all', label: ABOUT.all, most: left(Number(inv.total) - Number(inv.credited)) });
  return options;
}

/** The payments of an invoice that a credit note can go against (B03 "New request"). */
export async function invoicePayments(clinic, user, invoiceId) {
  requireAll(user);
  const inv = await loadInvoice(clinic, invoiceId);
  if (inv.status !== 'issued') return { invoice: invoiceRow(inv), payments: [], about: [] };
  const payments = await refundable({ query }, inv.id);
  const unpaid = await unpaidPart({ query }, inv);
  // The part nobody paid can only be credited: it comes off the bill.
  if (unpaid > 0) payments.push({ id: 'unpaid', method: 'unpaid', label: `Not paid yet ${unpaid}`, amount: unpaid, refundable: unpaid, gateway: false, creditOnly: true });
  const about = await aboutOptions({ query }, inv);
  return { invoice: invoiceRow(inv), payments, about: about.length > 1 ? about : [] };
}

export async function requestCreditNote({ clinic, user, ip }, body) {
  requireFull(user);
  requireAll(user);
  return tx(async (t) => {
    const errors = {};
    if (!isUuid(body?.invoiceId)) throw validationError({ invoiceId: 'Choose an invoice' });
    if (isUuid(body.invoiceId)) await t.query('SELECT 1 FROM invoices WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [body.invoiceId, clinic.id]);
    const inv = await loadInvoice(clinic, body.invoiceId, t);
    if (inv.status !== 'issued') throw validationError({ invoiceId: 'Only an issued invoice can be refunded or credited' });
    const kind = body?.kind;
    if (!['refund', 'credit'].includes(kind)) errors.kind = 'Choose refund or credit';
    const payments = await refundable(t, inv.id);
    const unpaid = body?.paymentId === 'unpaid';
    const pay = unpaid ? { id: null, refundable: await unpaidPart(t, inv), gateway: false } : payments.find((p) => p.id === body?.paymentId);
    if (!pay) errors.paymentId = 'Choose the payment';
    if (unpaid && kind === 'refund') errors.kind = 'Nothing was paid here to refund. Choose a credit note.';
    const amount = r2(Number(body?.amount));
    if (!(amount > 0)) errors.amount = 'Enter the amount';
    else if (pay && amount > pay.refundable) errors.amount = pay.refundable > 0 ? `At most ${pay.refundable} ${unpaid ? 'is unpaid on this invoice' : 'of this payment is left'}` : 'This payment is already fully refunded or credited';
    const options = await aboutOptions(t, inv);
    const about = options.length === 1 ? options[0] : options.find((o) => o.key === body?.about);
    if (options.length && !about) errors.about = 'Choose what it is for';
    else if (about && !errors.amount && amount > about.most) errors.amount = about.most > 0 ? `At most ${about.most} is left for this` : 'Nothing is left to refund for this';
    const reason = String(body?.reason ?? '');
    if (!REFUND_REASONS.includes(reason)) errors.reason = 'Choose a reason';
    const note = String(body?.note ?? '').trim();
    if (note.length > 300) errors.note = 'Use at most 300 characters';
    if (reason === 'Other' && !note) errors.note = 'Say why';
    let method = null;
    if (kind === 'refund') {
      method = body?.method;
      if (!REFUND_METHODS[method]) errors.method = 'Choose how to refund';
      else if (method === 'gateway' && pay && !pay.gateway) errors.method = 'Only an online payment can go back through the gateway';
    }
    if (Object.keys(errors).length) throw validationError(errors);
    const number = await nextNumber(t, clinic, 'credit');
    const row = (await t.query(
      `INSERT INTO credit_notes (clinic_id, invoice_id, payment_id, patient_id, number, kind, amount, reason, note, method, requested_by, about, invoice_item_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [clinic.id, inv.id, pay.id, inv.patient_id, number, unpaid ? 'adjust' : kind, amount, reason, note, method, user.id, about ? (ABOUT[about.key] ? about.key : 'item') : null, about && !ABOUT[about.key] ? about.key : null],
    )).rows[0];
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'credit_note.requested', clinicId: clinic.id, targetType: 'invoice', targetId: inv.id, ip, meta: { number, invoice: inv.number, kind, amount, reason } }, t);
    await refundAsked(t, clinic, { number, amount, why: reason, actorId: user.id });
    return { id: row.id, number };
  });
}

async function loadCreditNote(t, clinic, id) {
  const c = isUuid(id) ? (await t.query('SELECT * FROM credit_notes WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id])).rows[0] : null;
  if (!c) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that request.');
  return c;
}

/** A manager approves (with their own 2-step code) or rejects (with a reason). */
export async function decideCreditNote({ clinic, user, ip }, id, body) {
  requireApprover(user, 'approve refunds');
  return tx(async (t) => {
    const c = await loadCreditNote(t, clinic, id);
    if (c.status !== 'pending') throw new HttpError(409, 'DECIDED', 'This request was already decided.');
    if (body?.action === 'reject') {
      const reason = String(body?.reason ?? '').trim();
      if (!reason) throw validationError({ reason: 'Say why it is rejected' });
      if (reason.length > 300) throw validationError({ reason: 'Use at most 300 characters' });
      await t.query(`UPDATE credit_notes SET status = 'rejected', reject_reason = $2, decided_by = $3, decided_at = now(), updated_at = now() WHERE id = $1`, [c.id, reason, user.id]);
      // A deposit refund turned down: the clinic keeps the deposit.
      if (c.appointment_id) await t.query(`UPDATE appointments SET deposit_outcome = 'kept', updated_at = now() WHERE id = $1`, [c.appointment_id]);
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'credit_note.rejected', clinicId: clinic.id, targetType: 'invoice', targetId: c.invoice_id, ip, meta: { number: c.number, reason } }, t);
      await refundDecided(t, clinic, c, { approved: false, reason, actorId: user.id });
      return { status: 'rejected' };
    }
    if (body?.action !== 'approve') throw validationError({ action: 'Choose approve or reject' });
    await confirmOwn(t, user.id, String(body?.code ?? '').trim());
    // Money through the gateway moves now, so not on a closed day.
    if (c.kind === 'refund' && c.method === 'gateway') await assertDayOpen(t, clinic);
    if (c.deposit_payment_id) {
      // A booking's online deposit: back through the gateway (the test gateway confirms at once).
      const gatewayRef = `rfnd_${crypto.randomBytes(6).toString('hex')}`;
      await t.query(`UPDATE patient_payments SET status = 'refunded', refunded_at = now(), refund_reason = $2, updated_at = now() WHERE id = $1 AND status = 'paid'`, [c.deposit_payment_id, `${c.number}: ${c.note || c.reason}`]);
      if (c.appointment_id) await t.query(`UPDATE appointments SET deposit_outcome = 'refunded', updated_at = now() WHERE id = $1`, [c.appointment_id]);
      await t.query(`UPDATE credit_notes SET status = 'refunded', gateway_ref = $2, decided_by = $3, decided_at = now(), updated_at = now() WHERE id = $1`, [c.id, gatewayRef, user.id]);
      await audit({
        actorType: 'clinic_user', actorId: user.id, action: 'credit_note.approved', clinicId: clinic.id, targetType: 'appointment', targetId: c.appointment_id, ip,
        meta: { number: c.number, kind: 'refund', amount: Number(c.amount), method: 'gateway', deposit: true },
      }, t);
      await refundDecided(t, clinic, c, { approved: true, actorId: user.id });
      return { status: 'refunded' };
    }
    const inv = (await t.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [c.invoice_id])).rows[0];
    let status;
    let gatewayRef = null;
    if (c.kind === 'adjust') {
      if (Number(c.amount) > dueOf(inv) + 0.005) throw new HttpError(409, 'CHANGED', `Only ${Math.max(0, dueOf(inv))} is still unpaid on ${inv.number}. Reject this request and ask for a new one.`);
      status = 'applied';
    } else if (c.kind === 'credit') {
      status = 'credited';
    } else if (c.method === 'gateway') {
      // Sent to the gateway at once (the only gateway so far is the test one, which confirms straight away).
      status = 'refunded';
      gatewayRef = `rfnd_${crypto.randomBytes(6).toString('hex')}`;
      const pay = (await t.query('SELECT patient_payment_id FROM invoice_payments WHERE id = $1', [c.payment_id])).rows[0];
      if (pay?.patient_payment_id) {
        const pp = (await t.query('SELECT amount FROM patient_payments WHERE id = $1', [pay.patient_payment_id])).rows[0];
        const back = Number((await t.query(
          `SELECT coalesce(sum(c.amount), 0) AS n FROM credit_notes c JOIN invoice_payments ip ON ip.id = c.payment_id
            WHERE ip.patient_payment_id = $1 AND c.kind = 'refund' AND (c.status IN ('refunded', 'approved') OR c.id = $2)`,
          [pay.patient_payment_id, c.id],
        )).rows[0].n);
        if (back + 0.005 >= Number(pp.amount)) {
          await t.query(`UPDATE patient_payments SET status = 'refunded', refunded_at = now(), refund_reason = $2, updated_at = now() WHERE id = $1`, [pay.patient_payment_id, `${c.number}: ${c.reason}`]);
        }
      }
    } else {
      status = 'approved'; // paid out at the desk later, with a reference
    }
    await t.query(
      `UPDATE credit_notes SET status = $2, gateway_ref = $3, decided_by = $4, decided_at = now(), updated_at = now() WHERE id = $1`,
      [c.id, status, gatewayRef, user.id],
    );
    const next = { ...inv, credited: r2(Number(inv.credited) + Number(c.amount)), refunded: r2(Number(inv.refunded) + (c.kind === 'refund' ? Number(c.amount) : 0)) };
    // Credit notes for the whole total cancel the invoice (it keeps its number; nothing more can be paid on it).
    const cancelled = next.credited + 0.005 >= Number(inv.total);
    await t.query(
      'UPDATE invoices SET credited = $2, refunded = $3, payment_state = $4, status = $5, updated_at = now() WHERE id = $1',
      [inv.id, next.credited, next.refunded, paymentStateOf(next), cancelled ? 'cancelled' : inv.status],
    );
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'credit_note.approved', clinicId: clinic.id, targetType: 'invoice', targetId: c.invoice_id, ip,
      meta: { number: c.number, kind: c.kind, amount: Number(c.amount), method: c.method, ...(cancelled ? { invoiceCancelled: inv.number } : {}) },
    }, t);
    await refundDecided(t, clinic, c, { approved: true, actorId: user.id });
    return { status, invoiceCancelled: cancelled };
  });
}

async function dayClosed(db, clinic, day) {
  return (await db.query('SELECT 1 FROM clinic_day_closes WHERE clinic_id = $1 AND day = $2', [clinic.id, day])).rows.length > 0;
}
/** Money can't move on a closed day. */
export async function assertDayOpen(db, clinic) {
  // Shared with the close of day (which takes it alone): a payment is either in the closing totals or refused.
  await db.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', [`day-close:${clinic.id}`]);
  if (await dayClosed(db, clinic, clinicToday(clinic))) throw new HttpError(409, 'DAY_CLOSED', 'Today’s collections are closed. Ask a manager.');
}

/** An approved offline refund, paid out at the desk with its reference (receipt number, UTR). */
export async function payOutRefund({ clinic, user, ip }, id, body) {
  requireFull(user);
  requireAll(user);
  return tx(async (t) => {
    const c = await loadCreditNote(t, clinic, id);
    if (c.status !== 'approved') throw new HttpError(409, 'WRONG_STATUS', 'Only an approved refund can be paid out.');
    const reference = String(body?.reference ?? '').trim();
    if (!reference) throw validationError({ reference: 'Enter the reference number' });
    if (reference.length > 60) throw validationError({ reference: 'Use at most 60 characters' });
    await assertDayOpen(t, clinic);
    await t.query(`UPDATE credit_notes SET status = 'refunded', payout_ref = $2, paid_out_at = now(), paid_out_by = $3, updated_at = now() WHERE id = $1`, [c.id, reference, user.id]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'credit_note.paid_out', clinicId: clinic.id, targetType: 'invoice', targetId: c.invoice_id, ip, meta: { number: c.number, reference } }, t);
    return { ok: true };
  });
}

/**
 * A booking's online deposit is due back (cancelled in time, cancelled by the clinic, or the no-show rule refunds it).
 * Every refund waits in the refund queue for a manager to approve (B03). Returns the booking's deposit outcome,
 * 'refund_pending'. Call inside the cancelling transaction.
 */
export async function refundDeposit(t, clinic, { appointment, payment, why, by = null }) {
  if (!appointment.patient_id) throw new HttpError(409, 'NO_PATIENT', 'This booking has no patient to refund.');
  const number = await nextNumber(t, clinic, 'credit');
  await t.query(
    `INSERT INTO credit_notes (clinic_id, invoice_id, deposit_payment_id, appointment_id, patient_id, number, kind, amount, reason, note, method, requested_by)
     VALUES ($1, NULL, $2, $3, $4, $5, 'refund', $6, 'Cancelled within policy', $7, 'gateway', $8)`,
    [clinic.id, payment.id, appointment.id, appointment.patient_id, number, payment.amount, why, by],
  );
  await audit({
    actorType: by ? 'clinic_user' : 'system', actorId: by, action: 'credit_note.requested', clinicId: clinic.id, targetType: 'appointment', targetId: appointment.id,
    meta: { number, invoice: 'deposit', kind: 'refund', amount: Number(payment.amount), reason: why },
  }, t);
  await refundAsked(t, clinic, { number, amount: payment.amount, why, actorId: by });
  return 'refund_pending';
}

// ---------------------------------------------------------------- B04 collections and close of day
const TOTAL_KEYS = ['cash', 'upi', 'card', 'bank', 'online'];
/**
 * An online payment the gateway paid back by itself (it came after the hold ended, the bill changed while paying, or
 * a deposit refunded on cancelling), not through a credit note, which has its own refund row. SQL on patient_payments pp.
 */
export const DIRECT_GATEWAY_REFUND = `pp.status = 'refunded' AND pp.refunded_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM credit_notes cn JOIN invoice_payments cip ON cip.id = cn.payment_id WHERE cip.patient_payment_id = pp.id AND cn.kind = 'refund')
  AND NOT EXISTS (SELECT 1 FROM credit_notes dn WHERE dn.deposit_payment_id = pp.id)`;
export async function dayRows(clinic, day) {
  const tz = clinic.timezone || 'UTC';
  const from = zonedInstant(day, '00:00', tz);
  const to = zonedInstant(addDays(day, 1), '00:00', tz);
  const [desk, online, refunds, gatewayRefunds] = await Promise.all([
    query(
      `SELECT ip.*, i.number AS invoice_no, p.name AS patient, u.name AS by_name, u.id AS by_id FROM invoice_payments ip
         JOIN invoices i ON i.id = ip.invoice_id JOIN patients p ON p.id = i.patient_id LEFT JOIN clinic_users u ON u.id = ip.collected_by
        WHERE ip.clinic_id = $1 AND ip.method IN ('cash', 'card', 'upi', 'bank') AND ip.collected_at >= $2 AND ip.collected_at < $3 ORDER BY ip.collected_at, ip.seq`,
      [clinic.id, from, to],
    ),
    // Online deposits and bills paid in the portal: counted once the gateway confirms; pending ones are shown, not counted.
    query(
      `SELECT pp.*, coalesce(p.name, (SELECT s.name FROM patients s WHERE s.account_id = pp.account_id AND s.relation = 'self' LIMIT 1)) AS patient,
              (SELECT string_agg(i.number, ', ' ORDER BY i.issued_at) FROM invoices i WHERE i.id::text IN (SELECT x->>'invoiceId' FROM jsonb_array_elements(pp.allocations) x)) AS bills
         FROM patient_payments pp LEFT JOIN appointments a ON a.id = pp.appointment_id LEFT JOIN patients p ON p.id = a.patient_id
        WHERE pp.clinic_id = $1 AND ((pp.status IN ('paid', 'refunded') AND pp.paid_at >= $2 AND pp.paid_at < $3) OR (pp.status = 'pending' AND pp.created_at >= $2 AND pp.created_at < $3))`,
      [clinic.id, from, to],
    ),
    query(
      `SELECT c.*, i.number AS invoice_no, p.name AS patient, u.name AS by_name, u.id AS by_id FROM credit_notes c
         LEFT JOIN invoices i ON i.id = c.invoice_id JOIN patients p ON p.id = c.patient_id LEFT JOIN clinic_users u ON u.id = coalesce(c.paid_out_by, c.decided_by)
        WHERE c.clinic_id = $1 AND c.kind = 'refund' AND c.status = 'refunded' AND coalesce(c.paid_out_at, c.decided_at) >= $2 AND coalesce(c.paid_out_at, c.decided_at) < $3`,
      [clinic.id, from, to],
    ),
    query(
      `SELECT pp.*, coalesce(p.name, (SELECT s.name FROM patients s WHERE s.account_id = pp.account_id AND s.relation = 'self' LIMIT 1)) AS patient
         FROM patient_payments pp LEFT JOIN appointments a ON a.id = pp.appointment_id LEFT JOIN patients p ON p.id = a.patient_id
        WHERE pp.clinic_id = $1 AND ${DIRECT_GATEWAY_REFUND} AND pp.refunded_at >= $2 AND pp.refunded_at < $3`,
      [clinic.id, from, to],
    ),
  ]);
  const time = (at) => localParts(at, tz).time;
  const rows = [
    ...desk.rows.map((r) => ({
      id: r.id, kind: 'payment', at: r.collected_at, time: time(r.collected_at), patient: r.patient, what: r.invoice_no, method: r.method,
      methodLabel: METHOD_LABEL[r.method], reference: r.reference, by: r.by_name, byId: r.by_id, amount: Number(r.amount),
      state: r.state, stateLabel: RECON[r.state] + (r.recon_note ? ` · ${r.recon_note}` : ''), counted: true, reconcilable: true,
    })),
    ...online.rows.map((r) => ({
      id: r.id, kind: 'online', at: r.paid_at ?? r.created_at, time: time(r.paid_at ?? r.created_at), patient: r.patient ?? 'Patient', what: r.kind === 'balance' ? r.bills ?? 'bill' : 'deposit', method: 'online',
      methodLabel: 'Online', reference: r.provider_ref ?? r.receipt_no ?? '', by: 'Gateway', byId: null, amount: Number(r.amount),
      state: r.status === 'pending' ? 'pending' : 'gateway_verified', stateLabel: r.status === 'pending' ? RECON.pending : RECON.gateway_verified,
      counted: r.status !== 'pending', reconcilable: false,
    })),
    ...refunds.rows.map((r) => {
      const at = r.paid_out_at ?? r.decided_at;
      return {
        id: r.id, kind: 'refund', at, time: time(at), patient: r.patient, what: `${r.invoice_no ?? 'deposit'} · refund ${r.number}`, method: r.method === 'gateway' ? 'online' : r.method,
        methodLabel: `Refund · ${REFUND_METHODS[r.method]}`, reference: r.gateway_ref ?? r.payout_ref ?? '', by: r.method === 'gateway' ? 'Gateway' : r.by_name, byId: r.by_id,
        amount: -Number(r.amount), state: 'refund', stateLabel: r.method === 'gateway' ? 'Gateway confirmed' : 'Paid out', counted: true, reconcilable: false,
      };
    }),
    ...gatewayRefunds.rows.map((r) => ({
      id: `${r.id}-refund`, kind: 'refund', at: r.refunded_at, time: time(r.refunded_at), patient: r.patient ?? 'Patient',
      what: `${r.kind === 'balance' ? 'bill payment' : 'deposit'} · ${r.refund_reason ?? 'refunded'}`, method: 'online',
      methodLabel: `Refund · ${REFUND_METHODS.gateway}`, reference: r.provider_ref ?? '', by: 'Gateway', byId: null,
      amount: -Number(r.amount), state: 'refund', stateLabel: 'Gateway confirmed', counted: true, reconcilable: false,
    })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));
  return rows;
}
function totalsOf(rows) {
  const totals = Object.fromEntries(TOTAL_KEYS.map((k) => [k, 0]));
  for (const r of rows) if (r.counted && r.method in totals) totals[r.method] = r2(totals[r.method] + r.amount);
  return totals;
}

export async function collections(clinic, user, q = {}) {
  requireAll(user);
  const today = clinicToday(clinic);
  const day = DATE.test(q.date ?? '') ? q.date : today;
  if (day > today) throw validationError({ date: 'Choose today or an earlier day' });
  let rows = await dayRows(clinic, day);
  const cashExpected = totalsOf(rows).cash; // the whole day's, whoever is picked
  const staff = [...new Map(rows.filter((r) => r.byId).map((r) => [r.byId, { id: r.byId, name: r.by }])).values()];
  if (isUuid(q.staff)) rows = rows.filter((r) => r.byId === q.staff);
  const closed = (await query(
    `SELECT d.*, u.name AS by_name FROM clinic_day_closes d LEFT JOIN clinic_users u ON u.id = d.closed_by WHERE d.clinic_id = $1 AND d.day = $2`,
    [clinic.id, day],
  )).rows[0];
  const pendingOnline = rows.filter((r) => r.state === 'pending');
  return {
    date: day, today, rows, staff, totals: totalsOf(rows), cashExpected,
    counts: {
      all: rows.length, unreconciled: rows.filter((r) => r.state === 'recorded_offline').length, mismatch: rows.filter((r) => r.state === 'mismatch').length,
      pendingOnline: pendingOnline.length,
    },
    // BL-20: the drawer count against the whole day's cash, as kept when the day was closed (not the staff filter).
    closed: closed ? {
      by: closed.by_name, at: closed.closed_at, cashCounted: Number(closed.cash_counted),
      cashExpected: Number(closed.totals?.cash ?? 0), cashOver: Number(closed.totals?.cashOver ?? r2(Number(closed.cash_counted) - Number(closed.totals?.cash ?? 0))),
    } : null,
    canReconcile: canApprove(user),
    // For those who can close them.
    unclosed: canApprove(user) ? await unclosedDays(clinic, today) : [],
  };
}

async function deskPayments(t, clinic, ids) {
  const list = (Array.isArray(ids) ? ids : []).filter(isUuid).slice(0, 500);
  if (!list.length) throw validationError({ ids: 'Choose payments' });
  const rows = (await t.query(`SELECT * FROM invoice_payments WHERE clinic_id = $1 AND id = ANY($2) AND method IN ('cash', 'card', 'upi', 'bank') FOR UPDATE`, [clinic.id, list])).rows;
  if (rows.length !== list.length) throw validationError({ ids: 'Only payments taken at the desk can be reconciled' });
  const tz = clinic.timezone || 'UTC';
  for (const r of rows) {
    if (await dayClosed(t, clinic, localParts(r.collected_at, tz).date)) throw new HttpError(409, 'DAY_CLOSED', 'That day is closed; its payments are locked.');
  }
  return rows;
}

/** Marks desk payments reconciled (they match the drawer, POS settlement or bank statement). */
export async function reconcile({ clinic, user, ip }, body) {
  requireApprover(user, 'reconcile payments');
  return tx(async (t) => {
    const rows = await deskPayments(t, clinic, body?.ids);
    await t.query(`UPDATE invoice_payments SET state = 'reconciled', recon_note = '', reconciled_by = $2, reconciled_at = now() WHERE id = ANY($1)`, [rows.map((r) => r.id), user.id]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'payments.reconciled', clinicId: clinic.id, ip, meta: { count: rows.length } }, t);
    return { count: rows.length };
  });
}

/** Flags a payment that doesn't match, with what was found. */
export async function flagMismatch({ clinic, user, ip }, body) {
  requireApprover(user, 'reconcile payments');
  const note = String(body?.note ?? '').trim();
  if (!note) throw validationError({ note: 'Say what doesn’t match (e.g. bank shows 90)' });
  if (note.length > 120) throw validationError({ note: 'Use at most 120 characters' });
  return tx(async (t) => {
    const [r] = await deskPayments(t, clinic, [body?.id]);
    await t.query(`UPDATE invoice_payments SET state = 'mismatch', recon_note = $2, reconciled_by = $3, reconciled_at = now() WHERE id = $1`, [r.id, note, user.id]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'payment.mismatch', clinicId: clinic.id, ip, meta: { amount: Number(r.amount), method: r.method, note } }, t);
    await paymentMismatch(t, clinic, { amount: r.amount, note, actorId: user.id });
    return { ok: true };
  });
}

/** Closes a day: the counted cash and the totals are kept, and that day's payments are locked. */
/** Closed by mistake: today can be opened again, with a reason (the audit log keeps both). */
export async function reopenDay({ clinic, user, ip }, body) {
  requireApprover(user, 'reopen the day');
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < 3) throw validationError({ reason: 'Write why the day is opened again' });
  if (reason.length > 200) throw validationError({ reason: 'Use at most 200 characters' });
  const day = clinicToday(clinic);
  return tx(async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`day-close:${clinic.id}`]);
    const r = await t.query('DELETE FROM clinic_day_closes WHERE clinic_id = $1 AND day = $2 RETURNING cash_counted', [clinic.id, day]);
    if (!r.rowCount) throw new HttpError(409, 'NOT_CLOSED', 'Only today can be opened again, and it isn’t closed.');
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'day.reopened', clinicId: clinic.id, ip, meta: { day, reason, cashCounted: Number(r.rows[0].cash_counted) } }, t);
    return { ok: true };
  });
}

export async function closeDay({ clinic, user, ip }, body) {
  requireApprover(user, 'close the day');
  const today = clinicToday(clinic);
  const day = String(body?.date ?? '');
  if (!DATE.test(day) || day > today) throw validationError({ date: 'Choose today or an earlier day' });
  const counted = Number(body?.cashCounted);
  if (body?.cashCounted === '' || body?.cashCounted == null || !(counted >= 0)) throw validationError({ cashCounted: 'Enter the cash counted in the drawer' });
  return tx(async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`day-close:${clinic.id}`]);
    if (await dayClosed(t, clinic, day)) throw new HttpError(409, 'CLOSED', 'This day is already closed.');
    const rows = await dayRows(clinic, day);
    const open = rows.filter((r) => r.state === 'recorded_offline').length;
    if (open) throw new HttpError(409, 'UNRECONCILED', `Reconcile or flag ${open === 1 ? 'the last payment' : `the ${open} payments`} recorded offline first.`);
    const totals = totalsOf(rows);
    const cashOver = r2(counted - totals.cash);
    await t.query('INSERT INTO clinic_day_closes (clinic_id, day, cash_counted, totals, closed_by) VALUES ($1, $2, $3, $4, $5)', [
      clinic.id, day, r2(counted), JSON.stringify({ ...totals, cashOver }), user.id,
    ]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'day.closed', clinicId: clinic.id, ip, meta: { day, ...totals, cashCounted: r2(counted), cashOver } }, t);
    await dayClosedWith(t, clinic, { day, over: cashOver, actorId: user.id });
    return { ok: true, cashOver };
  });
}
