// Clinic expenses (rent, supplies, repairs...) with their bill and approval, the approvals inbox, and the finance
// summary. finance.expenses: "submit" records and sees one's own, "all" sees everyone's; finance.approve decides.
// Nobody decides on their own expense except the owner. Only approved expenses count in the summary, which compares
// them with money collected: a cash view, not the clinic's profit.
// A payment to the lab (labFinance.js) adds its own expense. That one is changed only through Lab finance.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { discardDocument, readDocument, scanDocument, sniffDocument, storeDocument } from '../lib/documentStore.js';
import { HttpError, validationError } from '../lib/http.js';
import { can, deny, isDay, isUuid, likeOf, missing, moduleOn, nextNo, numberOf, perm, r2, requireModule, staffWho, textOf } from '../lib/records.js';
import { addDays } from '../lib/zonedTime.js';
import { notify } from './notifications.js';
import { reports } from './reports.js';
import { clinicToday } from './staff.js';
import { listPurchaseOrders, ownApproval } from './stock.js';

export const CATEGORIES = ['Rent', 'Salaries', 'Medicines and supplies', 'Equipment', 'Repairs and maintenance', 'Utilities', 'Lab and outside services', 'Marketing', 'Travel', 'Taxes and fees', 'Other'];
const METHODS = ['Cash', 'Card', 'UPI', 'Bank transfer', 'Not paid yet'];
export const EXPENSE_STATUS = { submitted: 'Waiting for approval', clarify: 'Question to answer', approved: 'Approved', rejected: 'Rejected' };

const level = (user) => perm(user, 'finance.expenses') ?? 'none';
const mayApprove = (user) => perm(user, 'finance.approve') === true;
function needExpenses(clinic, user) {
  requireModule(clinic, 'expenses');
  if (level(user) === 'none' && !mayApprove(user)) throw deny('expenses');
}
const seesAll = (user) => level(user) === 'all' || mayApprove(user);
const log = (db, { clinic, user, ip }, action, e, meta = {}) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action, clinicId: clinic.id, targetType: 'expense', targetId: e.id, ip, meta: { number: e.number, ...meta } }, db);

const SELECT = `SELECT e.*, coalesce(s.display_name, s.name) AS submitted_name, coalesce(d.display_name, d.name) AS decided_name, lp.number AS lab_payout FROM expenses e
  LEFT JOIN lab_payouts lp ON lp.expense_id = e.id
  LEFT JOIN clinic_users s ON s.id = e.submitted_by LEFT JOIN clinic_users d ON d.id = e.decided_by`;
const json = (e, user) => ({
  id: e.id, number: e.number, category: e.category, vendor: e.vendor, description: e.description, amount: Number(e.amount), tax: Number(e.tax), spentOn: e.spent_on, method: e.method,
  status: e.status, statusLabel: EXPENSE_STATUS[e.status], submittedBy: e.submitted_name, submittedAt: e.submitted_at, decidedBy: e.decided_name, decidedAt: e.decided_at, decisionNote: e.decision_note,
  file: e.file ? { name: e.file.fileName, size: e.file.size } : null,
  labPayout: e.lab_payout ?? null,
  canEdit: !e.lab_payout && ['submitted', 'clarify'].includes(e.status) && (e.submitted_by === user.id || level(user) === 'all'), canDecide: e.status === 'submitted' && mayApprove(user) && !ownApproval(user, e.submitted_by),
});

/** GET /expenses?status=&category=&from=&to=&q=. The totals follow the dates and category, not the status picked. */
export async function listExpenses(clinic, user, q = {}) {
  needExpenses(clinic, user);
  const today = clinicToday(clinic);
  const from = isDay(q.from) ? q.from : `${today.slice(0, 8)}01`;
  const to = isDay(q.to) ? q.to : today;
  if (from > to) throw validationError({ to: 'Choose an end on or after the start' });
  const params = [clinic.id, from, to];
  const where = ['e.clinic_id = $1', 'e.spent_on >= $2', 'e.spent_on <= $3'];
  if (!seesAll(user)) { params.push(user.id); where.push(`e.submitted_by = $${params.length}`); }
  if (CATEGORIES.includes(q.category)) { params.push(q.category); where.push(`e.category = $${params.length}`); }
  const s = String(q.q ?? '').trim().slice(0, 80);
  if (s) { params.push(likeOf(s)); const n = `$${params.length}`; where.push(`(e.vendor ILIKE ${n} OR e.description ILIKE ${n} OR e.number ILIKE ${n})`); }
  const { rows } = await query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY e.spent_on DESC, e.submitted_at DESC LIMIT 1000`, params);
  const status = Object.hasOwn(EXPENSE_STATUS, q.status) ? q.status : 'all';
  const sum = (st) => r2(rows.filter((e) => e.status === st).reduce((n, e) => n + Number(e.amount), 0));
  return {
    range: { from, to, today }, status, categories: CATEGORIES, methods: METHODS, canAdd: level(user) !== 'none', own: !seesAll(user),
    counts: { all: rows.length, ...Object.fromEntries(Object.keys(EXPENSE_STATUS).map((k) => [k, rows.filter((e) => e.status === k).length])) },
    totals: { approved: sum('approved'), waiting: r2(sum('submitted') + sum('clarify')) },
    expenses: rows.filter((e) => status === 'all' || e.status === status).map((e) => json(e, user)),
  };
}

async function load(t, clinic, user, id, lock = false) {
  needExpenses(clinic, user);
  if (lock && isUuid(id)) await t.query('SELECT 1 FROM expenses WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id]);
  const e = isUuid(id) && (await t.query(`${SELECT} WHERE e.id = $1 AND e.clinic_id = $2`, [id, clinic.id])).rows[0];
  if (!e || (!seesAll(user) && e.submitted_by !== user.id)) throw missing('expense');
  return e;
}

/** POST /expenses and PUT /expenses/:id. Changing one sends it to be approved again. */
export async function saveExpense(ctx, id, body) {
  const { clinic, user } = ctx;
  needExpenses(clinic, user);
  if (level(user) === 'none') throw deny('recording expenses');
  const errors = {};
  if (!CATEGORIES.includes(body?.category)) errors.category = 'Choose a category';
  const vendor = textOf(body?.vendor, 120, 'vendor', errors, 'Enter who was paid');
  const description = textOf(body?.description, 500, 'description', errors);
  const amount = numberOf(body?.amount, 'amount', errors, { min: 0.01, max: 1_000_000_000, empty: undefined, msg: 'Enter the amount' });
  const tax = numberOf(body?.tax, 'tax', errors, { empty: 0, msg: 'Enter the tax' });
  if (amount != null && tax > amount) errors.tax = 'The tax is more than the amount';
  const spentOn = String(body?.spentOn ?? '');
  if (!isDay(spentOn)) errors.spentOn = 'Choose a date';
  else if (spentOn > clinicToday(clinic)) errors.spentOn = 'Choose today or an earlier day';
  const method = METHODS.includes(body?.method) ? body.method : '';
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    let e;
    const v = [body.category, vendor, description, amount, tax, spentOn, method];
    if (id) {
      const old = await load(t, clinic, user, id, true);
      if (old.lab_payout) throw new HttpError(409, 'LAB_PAYMENT', `This is the payment ${old.lab_payout} to the lab. Change it in Lab finance.`);
      if (!json(old, user).canEdit) throw new HttpError(409, 'WRONG_STATUS', `This expense is ${EXPENSE_STATUS[old.status].toLowerCase()}, so it can’t be changed.`);
      e = (await t.query(`UPDATE expenses SET category = $2, vendor = $3, description = $4, amount = $5, tax = $6, spent_on = $7, method = $8, status = 'submitted', updated_at = now() WHERE id = $1 RETURNING *`, [id, ...v])).rows[0];
      await log(t, ctx, 'expense.updated', e, { from: Number(old.amount), amount, vendor });
    } else {
      e = (await t.query(
        `INSERT INTO expenses (clinic_id, number, category, vendor, description, amount, tax, spent_on, method, submitted_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [clinic.id, await nextNo(t, clinic, 'expense', 'EXP'), ...v, user.id],
      )).rows[0];
      await log(t, ctx, 'expense.submitted', e, { amount, vendor, category: e.category });
    }
    const who = await staffWho(clinic.id, (s) => s['finance.approve'] === true, t);
    await notify(t, clinic.id, who, { kind: 'approval', title: `Expense ${e.number} to approve`, body: `${vendor} · ${e.category}`, path: 'approvals' }, user.id);
    return { id: e.id, number: e.number };
  });
}

/** The expense of a payment to the lab, inside its transaction. Approved at once only for someone who may approve their own. */
export async function addLabExpense(t, ctx, { number, amount, paidOn, methodLabel, reference, note }) {
  const { clinic, user } = ctx;
  if (!moduleOn(clinic, 'expenses')) return null;
  const approved = mayApprove(user) && !ownApproval(user, user.id);
  const { rows: [e] } = await t.query(
    `INSERT INTO expenses (clinic_id, number, category, vendor, description, amount, spent_on, method, submitted_by, status, decided_by, decided_at)
     VALUES ($1, $2, 'Lab and outside services', 'Laboratory', $3, $4, $5, $6, $7, $8, $9, CASE WHEN $9::uuid IS NULL THEN NULL ELSE now() END) RETURNING *`,
    [clinic.id, await nextNo(t, clinic, 'expense', 'EXP'), [`Payment ${number}`, reference, note].filter(Boolean).join(' · '), amount, paidOn, methodLabel, user.id, approved ? 'approved' : 'submitted', approved ? user.id : null],
  );
  await log(t, ctx, 'expense.submitted', e, { amount, vendor: e.vendor, category: e.category });
  if (!approved) {
    const who = await staffWho(clinic.id, (s) => s['finance.approve'] === true, t);
    await notify(t, clinic.id, who, { kind: 'approval', title: `Expense ${e.number} to approve`, body: `${e.vendor} · ${e.category}`, path: 'approvals' }, user.id);
  }
  return { id: e.id, number: e.number, status: e.status };
}
/** The payment to the lab was removed: its expense stops counting, and says why. */
export async function dropLabExpense(t, ctx, id, note) {
  const { rows: [e] } = await t.query(`UPDATE expenses SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3, updated_at = now() WHERE id = $1 AND status <> 'rejected' RETURNING *`, [id, ctx.user.id, note]);
  if (e) await log(t, ctx, 'expense.rejected', e, { amount: Number(e.amount), vendor: e.vendor, note });
}

/** POST /expenses/:id/decide { action: approve | reject | clarify, note }. */
export async function decideExpense(ctx, id, body) {
  const { clinic, user } = ctx;
  if (!mayApprove(user)) throw deny('approving expenses');
  const to = { approve: 'approved', reject: 'rejected', clarify: 'clarify' }[body?.action];
  if (!to) throw validationError({ action: 'Choose what to do' });
  const errors = {};
  const note = textOf(body?.note, 300, 'note', errors, { rejected: 'Say why it is rejected', clarify: 'Write what you need to know' }[to] ?? null);
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    const e = await load(t, clinic, user, id, true);
    if (e.status !== 'submitted') throw new HttpError(409, 'WRONG_STATUS', 'This expense isn’t waiting for approval any more. Refresh the page.');
    if (ownApproval(user, e.submitted_by)) throw new HttpError(403, 'OWN_REQUEST', 'You submitted this expense, so someone else approves it.');
    if (e.lab_payout && to === 'clarify') throw new HttpError(409, 'LAB_PAYMENT', 'A payment to the lab is approved or rejected.');
    await t.query('UPDATE expenses SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, updated_at = now() WHERE id = $1', [e.id, to, user.id, note]);
    await log(t, ctx, `expense.${to}`, e, { amount: Number(e.amount), vendor: e.vendor, ...(note ? { note } : {}) });
    await notify(t, clinic.id, [e.submitted_by], { kind: 'approval', title: to === 'clarify' ? `Question about expense ${e.number}` : `Expense ${e.number} was ${to}`, body: note || e.vendor, path: e.lab_payout ? 'lab/finance' : 'expenses' }, user.id);
    return { ok: true, status: to };
  });
}

/** POST /expenses/:id/file: the bill or receipt, checked, scanned and encrypted. A new one replaces the old. */
export async function attachFile(ctx, id, file) {
  const { clinic, user } = ctx;
  const before = await load({ query }, clinic, user, id);
  if (!json(before, user).canEdit) throw new HttpError(409, 'WRONG_STATUS', 'This expense can’t be changed any more.');
  if (!file?.buffer?.length) throw validationError({ file: 'Choose a file' });
  const type = sniffDocument(file.buffer);
  if (!type) throw validationError({ file: 'Upload a PDF, JPG, PNG or WebP file' });
  await scanDocument(file.buffer);
  const stored = storeDocument(file.buffer);
  const base = String(file.originalname ?? '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 100) || 'receipt';
  try {
    const old = await tx(async (t) => {
      const e = await load(t, clinic, user, id, true);
      if (!json(e, user).canEdit) throw new HttpError(409, 'WRONG_STATUS', 'This expense can’t be changed any more.');
      await t.query('UPDATE expenses SET file = $2, updated_at = now() WHERE id = $1', [e.id, JSON.stringify({ fileName: `${base}.${type.ext}`, mime: type.mime, size: file.buffer.length, ...stored })]);
      await log(t, ctx, 'expense.file_added', e, { file: `${base}.${type.ext}` });
      return e.file;
    });
    if (old?.storageKey) discardDocument(old.storageKey);
    return { file: { name: `${base}.${type.ext}`, size: file.buffer.length } };
  } catch (err) {
    discardDocument(stored.storageKey);
    throw err;
  }
}
export async function openFile({ clinic, user }, id) {
  const e = await load({ query }, clinic, user, id);
  if (!e.file) throw missing('file');
  return { d: { file_name: e.file.fileName, mime: e.file.mime }, buf: readDocument({ iv: e.file.iv, auth_tag: e.file.authTag, storage_key: e.file.storageKey }) };
}

// ---------------------------------------------------------------- approvals
/** GET /approvals: everything waiting for this person's decision, in one place. Refunds open on their own page. */
export async function approvals(clinic, user) {
  const out = { expenses: [], orders: [], refunds: 0 };
  if (mayApprove(user) && moduleOn(clinic, 'expenses')) {
    out.expenses = (await query(`${SELECT} WHERE e.clinic_id = $1 AND e.status = 'submitted' ORDER BY e.submitted_at LIMIT 200`, [clinic.id])).rows.map((e) => json(e, user));
  }
  if (mayApprove(user) && moduleOn(clinic, 'pharmacy')) {
    out.orders = (await listPurchaseOrders(clinic, user, { tab: 'submitted' })).orders.map((o) => ({ ...o, canDecide: !ownApproval(user, o.createdById) }));
  }
  if (can(user, 'billing.refunds')) out.refunds = (await query(`SELECT count(*)::int AS n FROM credit_notes WHERE clinic_id = $1 AND status = 'pending'`, [clinic.id])).rows[0].n;
  out.total = out.expenses.filter((e) => e.canDecide).length + out.orders.filter((o) => o.canDecide).length + out.refunds;
  return out;
}
/** How many expenses and purchase orders wait for this person (the top bar's alert; refunds have their own). */
export async function approvalsWaiting(clinic, user) {
  if (!mayApprove(user)) return 0;
  const notOwn = user.role === 'owner' ? '' : ' AND %s IS DISTINCT FROM $2';
  const params = user.role === 'owner' ? [clinic.id] : [clinic.id, user.id];
  const [e, p] = await Promise.all([
    moduleOn(clinic, 'expenses') ? query(`SELECT count(*)::int AS n FROM expenses WHERE clinic_id = $1 AND status = 'submitted'${notOwn.replace('%s', 'submitted_by')}`, params) : null,
    moduleOn(clinic, 'pharmacy') ? query(`SELECT count(*)::int AS n FROM purchase_orders WHERE clinic_id = $1 AND status = 'submitted'${notOwn.replace('%s', 'created_by')}`, params) : null,
  ]);
  return (e?.rows[0].n ?? 0) + (p?.rows[0].n ?? 0);
}

// ---------------------------------------------------------------- finance summary
/** GET /finance/summary?from=&to=: money collected (as Reports counts it) against approved expenses, by month and category. */
export async function financeSummary(clinic, user, q = {}) {
  requireModule(clinic, 'expenses');
  if (perm(user, 'reports.view') !== 'all' || !seesAll(user)) throw deny('the finance summary');
  const today = clinicToday(clinic);
  const from = isDay(q.from) ? q.from : `${today.slice(0, 8)}01`;
  const to = isDay(q.to) ? q.to : today;
  const [money, spent, waiting] = await Promise.all([
    reports(clinic, user, { from, to }), // checks the range too
    query(`SELECT category, to_char(spent_on, 'YYYY-MM-DD') AS day, sum(amount) AS n FROM expenses WHERE clinic_id = $1 AND status = 'approved' AND spent_on >= $2 AND spent_on <= $3 GROUP BY 1, 2`, [clinic.id, from, to]),
    query(`SELECT count(*)::int AS n, coalesce(sum(amount), 0) AS total FROM expenses WHERE clinic_id = $1 AND status IN ('submitted', 'clarify') AND spent_on >= $2 AND spent_on <= $3`, [clinic.id, from, to]),
  ]);
  const months = new Map();
  for (let d = from; d <= to; d = addDays(d, 1)) if (!months.has(d.slice(0, 7))) months.set(d.slice(0, 7), { month: d.slice(0, 7), collected: 0, refunds: 0, expenses: 0 });
  for (const d of money.daily.rows) { const m = months.get(d.date.slice(0, 7)); m.collected = r2(m.collected + d.collected); m.refunds = r2(m.refunds + d.refunds); }
  const byCategory = new Map();
  for (const r of spent.rows) {
    const m = months.get(r.day.slice(0, 7));
    m.expenses = r2(m.expenses + Number(r.n));
    byCategory.set(r.category, r2((byCategory.get(r.category) ?? 0) + Number(r.n)));
  }
  const collected = r2(money.daily.totals.collected);
  const refunds = r2(money.daily.totals.refunds);
  const expenses = r2([...byCategory.values()].reduce((a, b) => a + b, 0));
  return {
    range: { from, to, today }, collected, refunds, expenses, result: r2(collected - refunds - expenses), receivables: money.receivables.total, openInvoices: money.receivables.count,
    unreconciled: money.overview.reconciledShare, waiting: { count: waiting.rows[0].n, total: r2(waiting.rows[0].total) },
    months: [...months.values()].map((m) => ({ ...m, result: r2(m.collected - m.refunds - m.expenses) })),
    categories: [...byCategory].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount),
    methods: ['cash', 'upi', 'card', 'bank', 'online'].map((k) => ({ key: k, label: { cash: 'Cash', upi: 'UPI', card: 'Card', bank: 'Bank transfer', online: 'Online' }[k], amount: r2(money.daily.totals[k]) })),
  };
}
