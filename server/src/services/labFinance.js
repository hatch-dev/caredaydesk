// Lab finance: what the lab's tests were charged at, what patients have paid of it, what is still owed, and what the
// lab is due for each test. Read from the charges, invoices and payments themselves, so nothing is entered twice.
//
//   - A test is charged when the lab accepts the order (patient_charges); a test without a price isn't here.
//   - Payments are taken for a whole invoice. Each is shared over the invoice's lines by their amounts, to the cent, so
//     the shares of an invoice always add up to what was paid on it.
//   - A refund or credit note comes off what it was for (credit_notes.about): that test, everything on the invoice, or the
//     other treatments. One that doesn't say comes off the other treatments first, so it never lowers the lab's amount
//     unless there is nothing else left to take it from.
//   - Due to the lab: the test's own agreed amount (lab_amount), or else the whole charge less discount and tax. A refund
//     lowers it in step. It is "earned" as far as the patient has paid, and "pending" for the rest.
//   - Payments to the lab are entered by whoever handles the clinic's expenses, never by the lab. The balance (earned less
//     paid to the lab) covers everything up to today, whatever period is on the page.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { can, deny, isDay, isUuid, missing, nextNo, numberOf, perm, r2, requireModule, textOf } from '../lib/records.js';
import { addDays } from '../lib/zonedTime.js';
import { EXPENSE_STATUS, addLabExpense, dropLabExpense } from './expenses.js';
import { letterhead } from './letters.js';
import { clinicToday } from './staff.js';
import { invoicingOf } from './taxInvoices.js';
import { line, taxRates } from './visits.js';

export const LAB_PAY_STATE = { to_bill: 'Not billed yet', unpaid: 'Unpaid', part: 'Part paid', paid: 'Paid', refunded: 'Refunded', cancelled: 'Taken off the bill' };
const METHOD = { deposit: 'Deposit', cash: 'Cash', card: 'Card', upi: 'UPI', bank: 'Bank transfer', online: 'Online', credit: 'Advance' };
export const PAYOUT_METHODS = { bank: 'Bank transfer', upi: 'UPI', cash: 'Cash', cheque: 'Cheque' };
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

/**
 * Where an issued invoice's money stands, line by line: { stands, received, due, refunded } as Maps by line id.
 * `lines`: [{ id, amount, lab }], `notes`: approved credit notes, oldest first. The lines add up to the invoice's own figures.
 */
export function moneyByLine(inv, lines, notes) {
  const stands = new Map(lines.map((l) => [l.id, r2(l.amount)]));
  const refunded = new Map(lines.map((l) => [l.id, 0]));
  const sum = (m) => r2([...m.values()].reduce((s, n) => s + n, 0));
  const add = (m, id, n) => m.set(id, r2(m.get(id) + n));
  // Takes `amount` off `from`, by what each still stands at; returns what didn't fit.
  const takeOff = (from, amount, moneyBack) => {
    const part = Math.min(amount, r2(from.reduce((s, l) => s + stands.get(l.id), 0)));
    for (const [id, n] of shareOut(from.map((l) => ({ id: l.id, amount: stands.get(l.id) })), part)) {
      add(stands, id, -n);
      if (moneyBack) add(refunded, id, n);
    }
    return r2(amount - part);
  };
  const others = lines.filter((l) => !l.lab);
  const labs = lines.filter((l) => l.lab);
  const said = r2(notes.reduce((s, n) => s + Number(n.amount), 0));
  const rest = r2(Number(inv.credited) - said);
  for (const n of rest > 0 ? [...notes, { amount: rest, kind: 'credit' }] : notes) {
    const first = n.about === 'item' ? lines.filter((l) => l.id === n.invoice_item_id) : n.about === 'all' ? lines : [];
    let left = Number(n.amount);
    for (const group of [first, others, labs]) if (left > 0) left = takeOff(group, left, n.kind === 'refund');
  }
  // Each line's share of what was paid, less what went back for it, and never more than it still comes to.
  const paid = shareOut(lines, Number(inv.paid));
  const received = new Map(lines.map((l) => [l.id, Math.min(stands.get(l.id), Math.max(0, r2(paid.get(l.id) - refunded.get(l.id))))]));
  // More than the bill now comes to was kept as the patient's advance: it isn't this invoice's money any more.
  const holds = Math.min(sum(stands), Math.max(0, r2(Number(inv.paid) - Number(inv.refunded))));
  let gap = r2(holds - sum(received));
  if (gap > 0) for (const [id, n] of shareOut(lines.map((l) => ({ id: l.id, amount: r2(stands.get(l.id) - received.get(l.id)) })), gap)) add(received, id, n);
  for (const group of [others, labs]) {
    if (gap >= 0) break;
    const part = Math.min(-gap, r2(group.reduce((s, l) => s + received.get(l.id), 0)));
    for (const [id, n] of shareOut(group.map((l) => ({ id: l.id, amount: received.get(l.id) })), part)) add(received, id, -n);
    gap = r2(gap + part);
  }
  return { stands, received, refunded, due: new Map(lines.map((l) => [l.id, r2(stands.get(l.id) - received.get(l.id))])) };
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
  const kept = s && full.amount > 0 ? s.stands.get(c.item_id) / full.amount : 1; // how much of the test's charge still stands
  const payable = r2((c.lab_amount == null ? full.amount - full.tax : Number(c.lab_amount)) * kept);
  const earned = s && unpaid <= 0 ? payable : r2(amount > 0 ? (payable * paid) / amount : 0);
  let state = 'paid';
  if (!s) state = 'to_bill';
  else if (kept <= 0) state = refunded > 0 ? 'refunded' : 'cancelled';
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

/** Every test the lab has charged so far, newest first, with its money. */
async function chargedTests(clinic) {
  const tz = clinic.timezone || 'UTC';
  const { rows } = await query(
    `SELECT c.id, c.name, c.amount AS charge, c.tax_rate_id, to_char(c.created_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day, i.lab_amount,
            p.name AS patient, p.patient_no, o.id AS order_id, o.number AS order_no, ii.id AS item_id, ii.amount AS item_amount, ii.tax AS item_tax,
            inv.id AS invoice_id, inv.number AS inv_number, inv.status AS inv_status, inv.total, inv.credited, inv.paid, inv.refunded
       FROM patient_charges c JOIN lab_order_items i ON i.id = c.source_id JOIN lab_orders o ON o.id = i.order_id JOIN patients p ON p.id = c.patient_id
       LEFT JOIN invoice_items ii ON ii.id = c.invoice_item_id LEFT JOIN invoices inv ON inv.id = ii.invoice_id
      WHERE c.clinic_id = $1 AND c.kind = 'lab'
      ORDER BY c.created_at DESC, o.number DESC, i.sort`,
    [clinic.id, tz],
  );
  const issued = new Map(rows.filter((r) => r.invoice_id && r.inv_status !== 'draft').map((r) => [r.invoice_id, r]));
  const ids = [...issued.keys()];
  const [lines, notes, payments, rateOf] = await Promise.all([
    query(`SELECT ii.id, ii.invoice_id, ii.amount, EXISTS (SELECT 1 FROM patient_charges c WHERE c.invoice_item_id = ii.id AND c.kind = 'lab') AS lab
             FROM invoice_items ii WHERE ii.invoice_id = ANY($1) ORDER BY ii.sort, ii.id`, [ids]),
    query(`SELECT invoice_id, kind, amount, about, invoice_item_id FROM credit_notes WHERE invoice_id = ANY($1) AND status NOT IN ('pending', 'rejected') ORDER BY decided_at, created_at`, [ids]),
    query(
      `SELECT invoice_id, to_char(max(collected_at) AT TIME ZONE $2, 'YYYY-MM-DD') AS day, array_agg(DISTINCT method ORDER BY method) AS methods
         FROM invoice_payments WHERE invoice_id = ANY($1) GROUP BY invoice_id`,
      [ids, tz],
    ),
    taxRates({ query }, clinic),
  ]);
  const of = (list, id) => list.rows.filter((x) => x.invoice_id === id);
  const shares = new Map(ids.map((id) => [id, moneyByLine(issued.get(id), of(lines, id), of(notes, id))]));
  const paidOn = new Map(payments.rows.map((p) => [p.invoice_id, { day: p.day, methods: p.methods.map((m) => METHOD[m] ?? m).join(', ') }]));
  return rows.map((c) => rowOf(c, { shares, paidOn, rateOf, inclusive: invoicingOf(clinic).pricesIncludeTax === true }));
}

// ---------------------------------------------------------------- what the clinic has paid to the lab
const mayPay = (user) => can(user, 'lab.finance') && perm(user, 'finance.expenses') === 'all';
const payoutJson = (p) => ({
  id: p.id, number: p.number, amount: Number(p.amount), paidOn: p.day, methodLabel: PAYOUT_METHODS[p.method], reference: p.reference, note: p.note, by: p.by_name,
  expense: p.expense_no ? { number: p.expense_no, status: p.expense_status, statusLabel: EXPENSE_STATUS[p.expense_status] } : null,
  removed: p.removed_at != null, removedBy: p.removed_name, removeReason: p.remove_reason,
});
async function payoutsOf(clinic) {
  const { rows } = await query(
    `SELECT p.*, to_char(p.paid_on, 'YYYY-MM-DD') AS day, u.name AS by_name, r.name AS removed_name, e.number AS expense_no, e.status AS expense_status
       FROM lab_payouts p LEFT JOIN clinic_users u ON u.id = p.created_by LEFT JOIN clinic_users r ON r.id = p.removed_by LEFT JOIN expenses e ON e.id = p.expense_id
      WHERE p.clinic_id = $1 ORDER BY p.paid_on DESC, p.created_at DESC`,
    [clinic.id],
  );
  return rows.map(payoutJson);
}
const paidTo = (payouts) => r2(payouts.reduce((s, p) => s + (p.removed ? 0 : p.amount), 0));
/** Up to today: earned, paid to the lab, what is left of the earnings (below zero: paid ahead), and the most that can still be paid. */
function balanceOf(tests, payouts) {
  const { earned, payable } = sumsOf(tests);
  const paid = paidTo(payouts);
  return { earned, paid, owed: r2(earned - paid), most: Math.max(0, r2(payable - paid)) };
}

/** POST /lab/finance/payouts { amount, paidOn, method, reference, note }. */
export async function recordPayout(ctx, body) {
  const { clinic, user, ip } = ctx;
  allowed(clinic, user);
  if (!mayPay(user)) throw deny('recording payments to the lab');
  const errors = {};
  const amount = numberOf(body?.amount, 'amount', errors, { min: 0.01, max: 1_000_000_000, empty: undefined, msg: 'Enter the amount' });
  const paidOn = String(body?.paidOn ?? '');
  if (!isDay(paidOn)) errors.paidOn = 'Choose a date';
  else if (paidOn > clinicToday(clinic)) errors.paidOn = 'Choose today or an earlier day';
  const method = Object.hasOwn(PAYOUT_METHODS, body?.method) ? body.method : null;
  if (!method) errors.method = 'Choose how it was paid';
  const reference = textOf(body?.reference, 60, 'reference', errors, method && method !== 'cash' ? 'Enter the reference number' : null);
  const note = textOf(body?.note, 300, 'note', errors);
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    // One at a time for a clinic, so two people can't both pay the same balance.
    await t.query('SELECT 1 FROM clinics WHERE id = $1 FOR NO KEY UPDATE', [clinic.id]);
    const { most } = balanceOf(await chargedTests(clinic), await payoutsOf(clinic));
    if (amount > most) throw validationError({ amount: most > 0 ? `At most ${most}: that is all the lab is still due` : 'The lab isn’t due anything more' });
    const { rows: [p] } = await t.query(
      'INSERT INTO lab_payouts (clinic_id, number, amount, paid_on, method, reference, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, number',
      [clinic.id, await nextNo(t, clinic, 'lab_payout', 'LP'), amount, paidOn, method, reference, note, user.id],
    );
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'lab.payout_recorded', clinicId: clinic.id, targetType: 'lab_payout', targetId: p.id, ip, meta: { number: p.number, amount, reference } }, t);
    const expense = await addLabExpense(t, ctx, { number: p.number, amount, paidOn, methodLabel: PAYOUT_METHODS[method], reference, note });
    if (expense) await t.query('UPDATE lab_payouts SET expense_id = $2 WHERE id = $1', [p.id, expense.id]);
    return { ...p, expense: expense && { number: expense.number, status: expense.status } };
  });
}

/** POST /lab/finance/payouts/:id/remove { reason }: one entered by mistake. It stays in the list, crossed out. */
export async function removePayout(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  allowed(clinic, user);
  if (!mayPay(user)) throw deny('recording payments to the lab');
  const errors = {};
  const reason = textOf(body?.reason, 300, 'reason', errors, 'Say why it is removed');
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    const p = isUuid(id) && (await t.query('SELECT * FROM lab_payouts WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id])).rows[0];
    if (!p) throw missing('payment');
    if (p.removed_at) throw new HttpError(409, 'WRONG_STATUS', 'This payment was already removed. Refresh the page.');
    await t.query('UPDATE lab_payouts SET removed_at = now(), removed_by = $2, remove_reason = $3 WHERE id = $1', [p.id, user.id, reason]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'lab.payout_removed', clinicId: clinic.id, targetType: 'lab_payout', targetId: p.id, ip, meta: { number: p.number, amount: Number(p.amount), note: reason } }, t);
    if (p.expense_id) await dropLabExpense(t, ctx, p.expense_id, `${p.number} was removed: ${reason}`);
    return { ok: true };
  });
}

/** GET /lab/finance?period=month|last|year|all|dates&from=&to= (tests by the day they were charged, payments by the day paid). */
export async function labFinance(clinic, user, q = {}) {
  allowed(clinic, user);
  const range = rangeOf(clinic, q);
  const within = (day) => !range.from || (day >= range.from && day <= range.to);
  const [every, allPayouts, head] = await Promise.all([chargedTests(clinic), payoutsOf(clinic), letterhead(clinic)]);
  const list = every.filter((r) => within(r.date));
  const payouts = allPayouts.filter((p) => within(p.paidOn));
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
    // Whether it is approved as an expense is for whoever records them, not for the lab.
    payouts: mayPay(user) ? payouts : payouts.map((p) => ({ ...p, expense: null })), paidToLab: paidTo(payouts), balance: balanceOf(every, allPayouts), canPay: mayPay(user), payoutMethods: Object.entries(PAYOUT_METHODS).map(([key, label]) => ({ key, label })),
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
