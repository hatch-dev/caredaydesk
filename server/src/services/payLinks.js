// Payment links (FD-17 a deposit for a booking made at the desk, BL-11 an invoice): the clinic sends the patient a page
// to pay on, which opens without an account. It says only who asks, what for and how much. Paying goes through the same
// gateway checkout as the portal, and only the gateway's verified event marks it paid (booking.js paymentEvent).
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { HttpError, validationError } from '../lib/http.js';
import { dueOf } from './billing.js';
import { onlinePaymentsOn } from './clinicPayments.js';
import { sendFirst } from './messages.js';
import { depositAsked } from './notifyEvents.js';

const INVOICE_LINK_DAYS = 14;
const PROVIDER = 'test'; // see booking.js: only the test provider exists so far
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function needGateway(clinic) {
  if (!onlinePaymentsOn(clinic)) throw new HttpError(409, 'NO_ONLINE_PAYMENTS', 'Online payments aren’t connected (Clinic setup › Payments).');
}

/** Where a link stands: open, pending, paid, refunded, settled (nothing left to pay), closed or expired. */
async function stateOf(db, l) {
  const pay = (await db.query(
    `SELECT * FROM patient_payments WHERE link_id = $1 AND status IN ('paid', 'pending', 'refunded')
      ORDER BY status <> 'paid', status <> 'pending', updated_at DESC LIMIT 1`,
    [l.id],
  )).rows[0];
  if (pay) return { status: pay.status, amount: Number(pay.amount), receiptNo: pay.receipt_no, reason: pay.refund_reason };
  if (l.kind === 'invoice') {
    const inv = (await db.query('SELECT * FROM invoices WHERE id = $1', [l.invoice_id])).rows[0];
    const due = inv.status === 'issued' ? r2(Math.max(0, dueOf(inv))) : 0;
    if (due <= 0) return { status: 'settled', amount: 0 };
    if (l.replaced_at) return { status: 'closed', amount: due };
    return { status: new Date(l.expires_at) <= new Date() ? 'expired' : 'open', amount: due };
  }
  const amount = Number(l.amount);
  const a = (await db.query('SELECT status, starts_at FROM appointments WHERE id = $1', [l.appointment_id])).rows[0];
  if (await depositOf(db, l.appointment_id)) return { status: 'settled', amount };
  if (l.replaced_at || a.status !== 'confirmed') return { status: 'closed', amount };
  return { status: new Date(a.starts_at) <= new Date() ? 'expired' : 'open', amount };
}

const depositOf = async (db, appointmentId) => (await db.query(
  `SELECT id FROM patient_payments WHERE appointment_id = $1 AND kind = 'deposit' AND status IN ('paid', 'pending') LIMIT 1`,
  [appointmentId],
)).rows[0];

/** The last link sent for an invoice or a booking, for the clinic's screens: { sentAt, via, status } or null. */
export async function lastLink({ invoiceId = null, appointmentId = null }) {
  const l = (await query(
    `SELECT * FROM payment_links WHERE ${invoiceId ? 'invoice_id' : 'appointment_id'} = $1 ORDER BY created_at DESC LIMIT 1`,
    [invoiceId ?? appointmentId],
  )).rows[0];
  return l ? { sentAt: l.created_at, via: l.sent_via, status: (await stateOf({ query }, l)).status } : null;
}

/** Makes the link (older ones for the same thing stop working) and sends it on the first channel that reaches them. */
async function send({ clinic, user, ip }, { kind, patientId, appointmentId = null, invoiceId = null, amount, forWhat, expires }) {
  const token = randomToken();
  const id = await tx(async (t) => {
    await t.query(`UPDATE payment_links SET replaced_at = now() WHERE ${invoiceId ? 'invoice_id' : 'appointment_id'} = $1 AND replaced_at IS NULL`, [invoiceId ?? appointmentId]);
    return (await t.query(
      `INSERT INTO payment_links (clinic_id, patient_id, token_hash, kind, appointment_id, invoice_id, amount, sent_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [clinic.id, patientId, sha256(token), kind, appointmentId, invoiceId, kind === 'deposit' ? amount : null, user.id, expires],
    )).rows[0].id;
  });
  let via;
  try {
    via = await sendFirst(clinic, 'payment_link', {
      patientId, sentBy: user.id,
      vars: { amount: `${clinic.currency || 'INR'} ${amount.toFixed(2)}`, pay_for: forWhat, pay_link: `${config.clinicAppUrl}/pay/${token}` },
    });
  } catch (err) {
    await query('DELETE FROM payment_links WHERE id = $1', [id]); // it reached nobody
    throw err;
  }
  await query('UPDATE payment_links SET sent_via = $2 WHERE id = $1', [id, via]);
  await audit({
    actorType: 'clinic_user', actorId: user.id, action: 'payment.link_sent', clinicId: clinic.id, targetType: kind === 'invoice' ? 'invoice' : 'appointment', targetId: invoiceId ?? appointmentId, ip,
    meta: { for: forWhat, amount, by: via },
  });
  await depositAsked(null, clinic, patientId, { amount, forWhat });
  return { sent: via, amount };
}

/** An issued invoice's balance. The caller has checked the invoice is the clinic's and the role may take payments. */
export async function sendInvoiceLink(ctx, inv) {
  needGateway(ctx.clinic);
  const due = inv.status === 'issued' ? r2(dueOf(inv)) : 0;
  if (!(due > 0)) throw new HttpError(409, 'NOTHING_DUE', 'There is nothing left to pay on this invoice.');
  const busy = (await query(`SELECT 1 FROM patient_payments WHERE status = 'pending' AND allocations @> $1::jsonb LIMIT 1`, [JSON.stringify([{ invoiceId: inv.id }])])).rows[0];
  if (busy) throw new HttpError(409, 'PAYMENT_PENDING', 'The bank is still confirming an online payment for this invoice.');
  return send(ctx, {
    kind: 'invoice', patientId: inv.patient_id, invoiceId: inv.id, amount: due, forWhat: `invoice ${inv.number}`,
    expires: new Date(Date.now() + INVOICE_LINK_DAYS * 86_400_000),
  });
}

/** The amount typed at the desk for a deposit; null when it isn't one. */
export function depositAmount(value, price) {
  const amount = r2(String(value ?? '').trim() === '' ? NaN : value);
  if (!(amount > 0)) throw validationError({ depositAmount: 'Enter the amount' });
  if (price != null && amount > Number(price)) throw validationError({ depositAmount: `At most the price (${Number(price)})` });
  return amount;
}

/** A deposit for a scheduled booking. The caller has checked who may change it; `when` is its day and time in words. */
export async function sendDepositLink(ctx, a, value, when) {
  needGateway(ctx.clinic);
  if (a.status !== 'confirmed' || new Date(a.starts_at) <= new Date()) throw new HttpError(409, 'WRONG_STATUS', 'A deposit can only be asked for a booking that is still to come.');
  if (await depositOf({ query }, a.id)) throw new HttpError(409, 'ALREADY_PAID', 'The deposit for this booking is already paid, or the bank is confirming it.');
  return send(ctx, {
    kind: 'deposit', patientId: a.patient_id, appointmentId: a.id, amount: depositAmount(value, a.price), forWhat: `the deposit for ${when}`, expires: a.starts_at,
  });
}

async function load(db, token, lock = false) {
  const l = /^[\w-]{20,100}$/.test(String(token))
    ? (await db.query(`SELECT * FROM payment_links WHERE token_hash = $1${lock ? ' FOR UPDATE' : ''}`, [sha256(String(token))])).rows[0]
    : null;
  if (!l) throw new HttpError(404, 'LINK_NOT_FOUND', 'This payment link doesn’t work. Ask the clinic for a new one.');
  return l;
}

/** GET /portal/pay/:token. */
export async function payPage(token) {
  const l = await load({ query }, token);
  const c = (await query('SELECT display_name, slug, phone, currency, timezone, settings FROM clinics WHERE id = $1', [l.clinic_id])).rows[0];
  const p = (await query('SELECT name FROM patients WHERE id = $1', [l.patient_id])).rows[0];
  const s = await stateOf({ query }, l);
  const about = l.kind === 'invoice'
    ? (await query('SELECT number FROM invoices WHERE id = $1', [l.invoice_id])).rows[0]
    : (await query('SELECT starts_at FROM appointments WHERE id = $1', [l.appointment_id])).rows[0];
  return {
    clinic: { name: c.display_name, slug: c.slug, phone: c.phone }, patient: p.name.split(' ')[0], kind: l.kind, invoice: about.number ?? null,
    visit: about.starts_at ? new Date(about.starts_at).toLocaleString('en-GB', { timeZone: c.timezone || 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null,
    currency: c.currency || 'INR', ...s, canPay: s.status === 'open' && onlinePaymentsOn(c),
  };
}

/** "Pay": the gateway's checkout page for this link. */
export async function payLink(token) {
  return tx(async (t) => {
    const l = await load(t, token, true);
    const c = (await t.query('SELECT * FROM clinics WHERE id = $1', [l.clinic_id])).rows[0];
    if (!onlinePaymentsOn(c)) throw new HttpError(409, 'NO_ONLINE_PAYMENTS', 'The clinic isn’t taking payments online right now. Call the clinic to pay.');
    const s = await stateOf(t, l);
    if (s.status !== 'open') throw new HttpError(409, 'LINK_CLOSED', 'This link can’t be paid any more. Reload the page.');
    const again = (await t.query(
      `UPDATE patient_payments SET status = 'created', updated_at = now()
        WHERE id = (SELECT id FROM patient_payments WHERE link_id = $1 AND status IN ('created', 'failed') AND amount = $2 LIMIT 1) RETURNING id`,
      [l.id, s.amount],
    )).rows[0];
    const account = (await t.query('SELECT account_id FROM patients WHERE id = $1', [l.patient_id])).rows[0].account_id;
    const p = again ?? (await t.query(
      `INSERT INTO patient_payments (clinic_id, account_id, appointment_id, kind, amount, currency, provider, allocations, link_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        c.id, account, l.appointment_id, l.kind === 'deposit' ? 'deposit' : 'balance', s.amount, c.currency || 'INR', PROVIDER,
        JSON.stringify(l.kind === 'invoice' ? [{ invoiceId: l.invoice_id, amount: s.amount }] : []), l.id,
      ],
    )).rows[0];
    return { url: `/pay/test/${p.id}?link=${token}` };
  });
}
