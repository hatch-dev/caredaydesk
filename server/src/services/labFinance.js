// Lab finance: what the lab's tests were charged at, what patients have paid of it, what is still owed, and what the
// lab is due for each test. Read from the charges, invoices and payments themselves, so nothing is entered twice.
//
//   - A test is charged when the lab accepts the order (patient_charges); a test without a price isn't here.
//   - Payments are taken for a whole invoice. Each is shared over the invoice's lines by their amounts, to the cent, so
//     the shares of an invoice always add up to what was paid on it. Refunds and credit notes are shared the same way.
//   - Due to the lab: the test's own agreed amount (lab_amount), or else the whole charge less discount and tax. A refund
//     lowers it in step. It is "earned" as far as the patient has paid, and "pending" for the rest.
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { can, deny, isDay, perm, r2, requireModule } from '../lib/records.js';
import { addDays, zonedInstant } from '../lib/zonedTime.js';
import { letterhead } from './letters.js';
import { clinicToday } from './staff.js';
import { invoicingOf } from './taxInvoices.js';
import { line, taxRates } from './visits.js';

export const LAB_PAY_STATE = { to_bill: 'Not billed yet', unpaid: 'Unpaid', part: 'Part paid', paid: 'Paid', refunded: 'Refunded', cancelled: 'Taken off the bill' };
const METHOD = { deposit: 'Deposit', cash: 'Cash', card: 'Card', upi: 'UPI', bank: 'Bank transfer', online: 'Online', credit: 'Advance' };
const PERIODS = ['month', 'last', 'year', 'all', 'dates'];

/** Shares `amount` over lines by their size, to the cent: the shares add up to `amount` exactly. */
export function shareOut(lines, amount) {
  const total = r2(lines.reduce((s, l) => s + Number(l.amount), 0));
  const out = new Map();
  let upTo = 0;
  let given = 0;
  for (const l of lines) {
    upTo = r2(upTo + Number(l.amount));
    const next = total > 0 ? r2((upTo * amount) / total) : 0;
    out.set(l.id, r2(next - given));
    given = next;
  }
  return out;
}

/** The first and last day asked for. This month unless told otherwise; "all" has neither. */
function rangeOf(clinic, q) {
  const today = clinicToday(clinic);
  const period = PERIODS.includes(q.period) ? q.period : 'month';
  const month = today.slice(0, 7);
  if (period === 'all') return { period, today, from: null, to: null };
  if (period === 'year') return { period, today, from: `${today.slice(0, 4)}-01-01`, to: today };
  if (period === 'last') {
    const to = addDays(`${month}-01`, -1);
    return { period, today, from: `${to.slice(0, 7)}-01`, to };
  }
  if (period === 'dates') {
    const to = isDay(q.to) ? q.to : today;
    const from = isDay(q.from) ? q.from : `${to.slice(0, 7)}-01`;
    return { period, today, from: from <= to ? from : to, to };
  }
  return { period, today, from: `${month}-01`, to: today };
}

const allowed = (clinic, user) => {
  requireModule(clinic, 'lab');
  if (!can(user, 'lab.finance')) throw deny('lab finance');
};

function rowOf(c, { shares, paidOn, rateOf, inclusive }) {
  const s = c.invoice_id && c.inv_status !== 'draft' ? shares.get(c.invoice_id) : null;
  const item = c.item_id ? { amount: Number(c.item_amount), tax: Number(c.item_tax) } : null;
  // Not on an issued invoice yet: the draft's line, or what the line will come to.
  const full = item ?? line(Number(c.charge), 1, 0, Number(rateOf(c.tax_rate_id).rate), inclusive);
  const paid = s ? s.received.get(c.item_id) : 0;
  const unpaid = s ? s.due.get(c.item_id) : full.amount;
  const amount = r2(paid + unpaid);
  const refunded = s ? s.refunded.get(c.item_id) : 0;
  const kept = s ? s.kept : 1; // how much of the invoice still stands after credit notes
  const payable = r2((c.lab_amount == null ? full.amount - full.tax : Number(c.lab_amount)) * kept);
  const earned = s && unpaid <= 0 ? payable : r2(amount > 0 ? (payable * paid) / amount : 0);
  let state = 'paid';
  if (!s) state = 'to_bill';
  else if (kept <= 0) state = s.moneyBack ? 'refunded' : 'cancelled';
  else if (unpaid > 0) state = paid > 0 ? 'part' : 'unpaid';
  const last = s && paid > 0 ? paidOn.get(c.invoice_id) : null;
  return {
    id: c.id, date: c.day, test: c.name, patient: c.patient, patientNo: c.patient_no, orderId: c.order_id, orderNo: c.order_no,
    invoiceNo: s ? c.inv_number : null, state, stateLabel: LAB_PAY_STATE[state], charged: full.amount, amount, paid, unpaid, refunded,
    payable, earned, pending: r2(payable - earned), agreed: c.lab_amount != null, paidOn: last?.day ?? null, paidBy: last?.methods ?? null,
  };
}

const SUMS = ['amount', 'paid', 'unpaid', 'payable', 'earned', 'pending'];
const sumsOf = (rows) => Object.fromEntries(SUMS.map((k) => [k, r2(rows.reduce((s, r) => s + r[k], 0))]));

/** GET /lab/finance?period=month|last|year|all|dates&from=&to= (by the day the test was charged). */
export async function labFinance(clinic, user, q = {}) {
  allowed(clinic, user);
  const range = rangeOf(clinic, q);
  const tz = clinic.timezone || 'UTC';
  const from = range.from ? zonedInstant(range.from, '00:00', tz) : null;
  const until = range.to ? zonedInstant(addDays(range.to, 1), '00:00', tz) : null;
  const { rows } = await query(
    `SELECT c.id, c.name, c.amount AS charge, c.tax_rate_id, to_char(c.created_at AT TIME ZONE $4, 'YYYY-MM-DD') AS day, i.lab_amount,
            p.name AS patient, p.patient_no, o.id AS order_id, o.number AS order_no, ii.id AS item_id, ii.amount AS item_amount, ii.tax AS item_tax,
            inv.id AS invoice_id, inv.number AS inv_number, inv.status AS inv_status, inv.total, inv.credited, inv.paid, inv.refunded
       FROM patient_charges c JOIN lab_order_items i ON i.id = c.source_id JOIN lab_orders o ON o.id = i.order_id JOIN patients p ON p.id = c.patient_id
       LEFT JOIN invoice_items ii ON ii.id = c.invoice_item_id LEFT JOIN invoices inv ON inv.id = ii.invoice_id
      WHERE c.clinic_id = $1 AND c.kind = 'lab' AND ($2::timestamptz IS NULL OR c.created_at >= $2) AND ($3::timestamptz IS NULL OR c.created_at < $3)
      ORDER BY c.created_at DESC, o.number DESC, i.sort`,
    [clinic.id, from, until, tz],
  );
  const issued = new Map(rows.filter((r) => r.invoice_id && r.inv_status !== 'draft').map((r) => [r.invoice_id, r]));
  const ids = [...issued.keys()];
  const [lines, payments, rateOf, head] = await Promise.all([
    query('SELECT id, invoice_id, amount FROM invoice_items WHERE invoice_id = ANY($1) ORDER BY sort, id', [ids]),
    query(
      `SELECT invoice_id, to_char(max(collected_at) AT TIME ZONE $2, 'YYYY-MM-DD') AS day, array_agg(DISTINCT method ORDER BY method) AS methods
         FROM invoice_payments WHERE invoice_id = ANY($1) GROUP BY invoice_id`,
      [ids, tz],
    ),
    taxRates({ query }, clinic),
    letterhead(clinic),
  ]);
  const shares = new Map(ids.map((id) => {
    const inv = issued.get(id);
    const own = lines.rows.filter((l) => l.invoice_id === id);
    const total = Number(inv.total);
    const stands = Math.max(0, r2(total - Number(inv.credited)));
    // More than the bill now comes to was kept as the patient's advance: it isn't this invoice's money any more.
    const received = Math.min(stands, Math.max(0, r2(Number(inv.paid) - Number(inv.refunded))));
    return [id, {
      received: shareOut(own, received), due: shareOut(own, r2(stands - received)), refunded: shareOut(own, Number(inv.refunded)),
      kept: total > 0 ? stands / total : 1, moneyBack: Number(inv.refunded) > 0,
    }];
  }));
  const paidOn = new Map(payments.rows.map((p) => [p.invoice_id, { day: p.day, methods: p.methods.map((m) => METHOD[m] ?? m).join(', ') }]));
  const list = rows.map((c) => rowOf(c, { shares, paidOn, rateOf, inclusive: invoicingOf(clinic).pricesIncludeTax === true }));
  const groups = new Map();
  for (const r of list) {
    const key = r.test.toLowerCase();
    if (!groups.has(key)) groups.set(key, { test: r.test, rows: [] });
    groups.get(key).rows.push(r);
  }
  const notBilled = list.filter((r) => r.state === 'to_bill');
  return {
    range, rows: list, totals: { count: list.length, ...sumsOf(list), notBilled: r2(notBilled.reduce((s, r) => s + r.amount, 0)), notBilledCount: notBilled.length },
    tests: [...groups.values()].map((g) => ({ test: g.test, count: g.rows.length, ...sumsOf(g.rows) })).sort((a, b) => b.amount - a.amount || a.test.localeCompare(b.test)),
    letterhead: head, opensOrders: perm(user, 'lab.orders') === 'full' || can(user, 'lab.verify') || can(user, 'clinical.view'),
  };
}

/** POST /lab/finance/export: notes in the audit log that the report was printed or downloaded, and returns it fresh. */
export async function exportLabFinance(ctx, body) {
  const { clinic, user, ip } = ctx;
  const data = await labFinance(clinic, user, body ?? {});
  await audit({
    actorType: 'clinic_user', actorId: user.id, action: 'lab.finance_exported', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip,
    meta: { rows: data.rows.length, from: data.range.from, to: data.range.to },
  });
  return data;
}
