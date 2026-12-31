// The medicine list, stock by batch, suppliers and purchase orders (pharmacy.stock; approving an order: finance.approve).
// A batch's quantity only changes through moveStock(), which locks the batch, refuses to go below zero and writes the
// movement with what was left after it, so the history always adds up to what is on the shelf.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { can, deny, isDay, isUuid, likeOf, missing, nextNo, numberOf, perm, r2, requireModule, staffWho, textOf } from '../lib/records.js';
import { checkPhone } from '../lib/phone.js';
import { addDays } from '../lib/zonedTime.js';
import { WORLD_COUNTRY_BY_CODE } from '../worldCountries.js';
import { checkPrice, taxOptions } from './charges.js';
import { notify } from './notifications.js';
import { stockWentOut } from './notifyEvents.js';
import { clinicToday } from './staff.js';

export const EXPIRY_SOON_DAYS = 60;
export const FORMS = ['Tablet', 'Capsule', 'Syrup', 'Drops', 'Injection', 'Cream', 'Ointment', 'Gel', 'Inhaler', 'Consumable', 'Other'];
export const ADJUST_REASONS = ['Stock count', 'Damaged', 'Expired', 'Lost', 'Returned to supplier', 'Entered wrong'];
const MOVE = { received: 'Received', dispensed: 'Dispensed', returned: 'Returned', adjusted: 'Adjusted' };
const PO_STATUS = { draft: 'Draft', submitted: 'Waiting for approval', approved: 'Ordered', part_received: 'Part received', received: 'Received', rejected: 'Rejected', cancelled: 'Cancelled' };

function needStock(clinic, user) {
  requireModule(clinic, 'pharmacy');
  if (perm(user, 'pharmacy.stock') !== true) throw deny('stock and suppliers');
}
const log = (db, { clinic, user, ip }, action, targetType, targetId, meta = {}) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action, clinicId: clinic.id, targetType, targetId, ip, meta }, db);

/** Adds `qty` (negative: takes out) to a batch and writes the movement. */
export async function moveStock(t, clinic, batchId, qty, { kind, reason = '', refKind = null, refId = null, refLabel = '', by }) {
  const b = (await t.query('SELECT * FROM stock_batches WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [batchId, clinic.id])).rows[0];
  if (!b) throw missing('batch');
  const left = r2(Number(b.qty) + qty);
  if (left < 0) throw new HttpError(409, 'NOT_ENOUGH', `Only ${Number(b.qty)} left of batch ${b.batch_no}. Someone may have just taken from it.`);
  await t.query('UPDATE stock_batches SET qty = $2 WHERE id = $1', [b.id, left]);
  await t.query(
    `INSERT INTO stock_moves (clinic_id, medicine_id, batch_id, kind, qty, balance, reason, ref_kind, ref_id, ref_label, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [clinic.id, b.medicine_id, b.id, kind, qty, left, reason, refKind, refId, refLabel, by],
  );
  return { batch: b, left };
}

// ---------------------------------------------------------------- the medicine list
/** $2 is the clinic's today: expired batches don't count as stock that can be used. */
const MED_SELECT = `SELECT m.*, coalesce(s.usable, 0) AS on_hand, coalesce(s.expired, 0) AS expired, s.next_expiry, coalesce(s.soon, 0) AS soon
  FROM medicines m LEFT JOIN LATERAL (
    SELECT sum(b.qty) FILTER (WHERE b.expires_on IS NULL OR b.expires_on >= $2::date) AS usable, sum(b.qty) FILTER (WHERE b.expires_on < $2::date) AS expired,
           to_char(min(b.expires_on) FILTER (WHERE b.expires_on >= $2::date), 'YYYY-MM-DD') AS next_expiry,
           sum(b.qty) FILTER (WHERE b.expires_on >= $2::date AND b.expires_on < $2::date + ${EXPIRY_SOON_DAYS}) AS soon
      FROM stock_batches b WHERE b.medicine_id = m.id AND b.qty > 0) s ON true`;
const medJson = (m) => ({
  id: m.id, name: m.name, genericName: m.generic_name, form: m.form, unit: m.unit, price: m.price == null ? null : Number(m.price), taxRateId: m.tax_rate_id,
  reorderLevel: Number(m.reorder_level), isActive: m.is_active, onHand: Number(m.on_hand ?? 0), expired: Number(m.expired ?? 0), expiringSoon: Number(m.soon ?? 0), nextExpiry: m.next_expiry ?? null,
  low: m.is_active && Number(m.reorder_level) > 0 && Number(m.on_hand ?? 0) <= Number(m.reorder_level),
});

/** GET /medicines/search?q=: for writing a prescription and for dispensing. */
export async function searchMedicines(clinic, user, q) {
  requireModule(clinic, 'pharmacy');
  if (!can(user, 'clinical.write') && !can(user, 'pharmacy.dispense') && !can(user, 'pharmacy.stock')) throw deny('the medicine list');
  const s = String(q ?? '').trim().slice(0, 60);
  if (s.length < 2) return { medicines: [] };
  const { rows } = await query(
    `${MED_SELECT} WHERE m.clinic_id = $1 AND m.is_active AND (m.name ILIKE $3 OR m.generic_name ILIKE $3) ORDER BY (m.name ILIKE $4) DESC, lower(m.name) LIMIT 12`,
    [clinic.id, clinicToday(clinic), likeOf(s), likeOf(s).slice(1)],
  );
  return { medicines: rows.map(medJson).map(({ id, name, genericName, unit, onHand }) => ({ id, name, genericName, unit, onHand })) };
}

/** GET /stock?show=&q=: every medicine with what is on the shelf. */
export async function stockList(clinic, user, q = {}) {
  needStock(clinic, user);
  const today = clinicToday(clinic);
  const { rows } = await query(`${MED_SELECT} WHERE m.clinic_id = $1 ORDER BY lower(m.name) LIMIT 2000`, [clinic.id, today]);
  const all = rows.map(medJson);
  const SHOW = { all: (m) => m.isActive, low: (m) => m.low, expiring: (m) => m.expiringSoon > 0, expired: (m) => m.expired > 0, inactive: (m) => !m.isActive };
  const show = Object.hasOwn(SHOW, q.show) ? q.show : 'all';
  const s = String(q.q ?? '').trim().toLowerCase();
  const value = (await query('SELECT coalesce(sum(qty * cost), 0) AS v FROM stock_batches WHERE clinic_id = $1 AND qty > 0', [clinic.id])).rows[0].v;
  return {
    show, counts: Object.fromEntries(Object.entries(SHOW).map(([k, f]) => [k, all.filter(f).length])), value: r2(value),
    medicines: all.filter(SHOW[show]).filter((m) => !s || m.name.toLowerCase().includes(s) || m.genericName.toLowerCase().includes(s)),
    forms: FORMS, taxRates: await taxOptions(clinic),
  };
}

export async function saveMedicine(ctx, id, body) {
  const { clinic, user } = ctx;
  needStock(clinic, user);
  const errors = {};
  const name = textOf(body?.name, 120, 'name', errors, 'Enter the medicine, with its strength');
  const generic = textOf(body?.genericName, 120, 'genericName', errors);
  const form = textOf(body?.form, 40, 'form', errors);
  const unit = textOf(body?.unit, 20, 'unit', errors) || 'unit';
  const reorder = numberOf(body?.reorderLevel, 'reorderLevel', errors, { empty: 0, msg: 'Enter 0 or more' });
  const { price, taxRateId } = await checkPrice(clinic, body, errors);
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    const clash = (await t.query('SELECT 1 FROM medicines WHERE clinic_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3', [clinic.id, name, id])).rowCount;
    if (clash) throw validationError({ name: 'This medicine is on the list already' });
    const v = [name, generic, form, unit, price, taxRateId, reorder, body?.isActive !== false];
    const row = id
      ? (await t.query(`UPDATE medicines SET name = $3, generic_name = $4, form = $5, unit = $6, price = $7, tax_rate_id = $8, reorder_level = $9, is_active = $10, updated_at = now() WHERE id = $1 AND clinic_id = $2 RETURNING *`, [id, clinic.id, ...v])).rows[0]
      : (await t.query(`INSERT INTO medicines (clinic_id, name, generic_name, form, unit, price, tax_rate_id, reorder_level, is_active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`, [clinic.id, ...v])).rows[0];
    if (!row) throw missing('medicine');
    await log(t, ctx, id ? 'medicine.updated' : 'medicine.added', 'medicine', row.id, { name, price });
    return { id: row.id };
  });
}

/** GET /stock/:id: one medicine, its batches and its movements. */
export async function medicineDetail(clinic, user, id) {
  needStock(clinic, user);
  const today = clinicToday(clinic);
  const m = (await query(`${MED_SELECT} WHERE m.clinic_id = $1 AND m.id = $3`, [clinic.id, today, id])).rows[0];
  if (!m) throw missing('medicine');
  const [batches, moves, sup] = await Promise.all([
    query(`SELECT b.*, s.name AS supplier FROM stock_batches b LEFT JOIN suppliers s ON s.id = b.supplier_id WHERE b.medicine_id = $1 ORDER BY (b.qty > 0) DESC, b.expires_on NULLS LAST, b.created_at LIMIT 200`, [id]),
    query(
      `SELECT v.*, b.batch_no, coalesce(u.display_name, u.name) AS by_name FROM stock_moves v JOIN stock_batches b ON b.id = v.batch_id LEFT JOIN clinic_users u ON u.id = v.created_by
        WHERE v.medicine_id = $1 ORDER BY v.created_at DESC, v.balance LIMIT 100`,
      [id],
    ),
    query('SELECT id, name FROM suppliers WHERE clinic_id = $1 AND is_active ORDER BY lower(name)', [clinic.id]),
  ]);
  return {
    medicine: medJson(m), today, adjustReasons: ADJUST_REASONS, forms: FORMS, taxRates: await taxOptions(clinic), suppliers: sup.rows,
    batches: batches.rows.map((b) => batchJson(b, today)),
    moves: moves.rows.map((v) => ({ id: v.id, at: v.created_at, kind: v.kind, label: MOVE[v.kind], qty: Number(v.qty), balance: Number(v.balance), batchNo: v.batch_no, reason: v.reason, ref: v.ref_label, by: v.by_name })),
  };
}
export const batchJson = (b, today) => ({
  id: b.id, batchNo: b.batch_no, expiresOn: b.expires_on, qty: Number(b.qty), cost: Number(b.cost), supplier: b.supplier ?? null,
  expired: !!b.expires_on && b.expires_on < today, expiresSoon: !!b.expires_on && b.expires_on >= today && b.expires_on < addDays(today, EXPIRY_SOON_DAYS),
});

/** The batch with this number and expiry, made when it is new. */
async function batchFor(t, clinic, { medicineId, batchNo, expiresOn, cost, supplierId = null }) {
  const old = (await t.query(
    'SELECT id FROM stock_batches WHERE clinic_id = $1 AND medicine_id = $2 AND lower(batch_no) = lower($3) AND expires_on IS NOT DISTINCT FROM $4::date FOR UPDATE',
    [clinic.id, medicineId, batchNo, expiresOn],
  )).rows[0];
  if (old) return old.id;
  return (await t.query(
    'INSERT INTO stock_batches (clinic_id, medicine_id, batch_no, expires_on, cost, supplier_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
    [clinic.id, medicineId, batchNo, expiresOn, cost, supplierId],
  )).rows[0].id;
}
function checkBatch(b, at, errors, today) {
  const batchNo = textOf(b?.batchNo, 40, `${at}batchNo`, errors, 'Enter the batch number');
  const expiresOn = b?.expiresOn || null;
  if (expiresOn && !isDay(expiresOn)) errors[`${at}expiresOn`] = 'Choose a date';
  else if (expiresOn && expiresOn < today) errors[`${at}expiresOn`] = 'This has expired already';
  return { batchNo, expiresOn };
}

/** POST /stock/:id/batches { batchNo, expiresOn, qty, cost, supplierId, reason }: stock that didn't come from a purchase order. */
export async function addBatch(ctx, id, body) {
  const { clinic, user } = ctx;
  needStock(clinic, user);
  const errors = {};
  const { batchNo, expiresOn } = checkBatch(body, '', errors, clinicToday(clinic));
  const qty = numberOf(body?.qty, 'qty', errors, { min: 0.01, empty: undefined, msg: 'Enter how many' });
  const cost = numberOf(body?.cost, 'cost', errors, { empty: 0, msg: 'Enter the cost' });
  const reason = textOf(body?.reason, 200, 'reason', errors) || 'Opening stock';
  return tx(async (t) => {
    const m = (await t.query('SELECT id, name FROM medicines WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id])).rows[0];
    if (!m) throw missing('medicine');
    const supplierId = body?.supplierId ? (isUuid(body.supplierId) && (await t.query('SELECT id FROM suppliers WHERE id = $1 AND clinic_id = $2', [body.supplierId, clinic.id])).rows[0]?.id) || undefined : null;
    if (supplierId === undefined) errors.supplierId = 'Choose a supplier';
    if (Object.keys(errors).length) throw validationError(errors);
    const batch = await batchFor(t, clinic, { medicineId: m.id, batchNo, expiresOn, cost, supplierId });
    await moveStock(t, clinic, batch, qty, { kind: 'received', reason, by: user.id });
    await log(t, ctx, 'stock.received', 'medicine', m.id, { name: m.name, batch: batchNo, qty, reason });
    return { ok: true };
  });
}

/** POST /stock/batches/:batchId/adjust { counted, reason }: what is really on the shelf. */
export async function adjustBatch(ctx, batchId, body) {
  const { clinic, user } = ctx;
  needStock(clinic, user);
  const errors = {};
  const counted = numberOf(body?.counted, 'counted', errors, { empty: undefined, msg: 'Enter how many there are now' });
  const reason = textOf(body?.reason, 200, 'reason', errors, 'Say why');
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    const b = (await t.query('SELECT b.*, m.name FROM stock_batches b JOIN medicines m ON m.id = b.medicine_id WHERE b.id = $1 AND b.clinic_id = $2 FOR UPDATE OF b', [batchId, clinic.id])).rows[0];
    if (!b) throw missing('batch');
    const diff = r2(counted - Number(b.qty));
    if (!diff) throw validationError({ counted: 'That is what is recorded already' });
    await moveStock(t, clinic, b.id, diff, { kind: 'adjusted', reason, by: user.id });
    if (diff < 0) await stockWentOut(t, clinic, b.medicine_id, -diff);
    await log(t, ctx, 'stock.adjusted', 'medicine', b.medicine_id, { name: b.name, batch: b.batch_no, from: Number(b.qty), to: counted, reason });
    return { ok: true };
  });
}

// ---------------------------------------------------------------- suppliers
export async function listSuppliers(clinic, user) {
  needStock(clinic, user);
  const { rows } = await query(
    `SELECT s.*, (SELECT count(*)::int FROM purchase_orders p WHERE p.supplier_id = s.id AND p.status IN ('submitted', 'approved', 'part_received')) AS open_orders FROM suppliers s
      WHERE s.clinic_id = $1 ORDER BY s.is_active DESC, lower(s.name)`,
    [clinic.id],
  );
  return { suppliers: rows.map((s) => ({ id: s.id, name: s.name, contact: s.contact, phone: s.phone, email: s.email, taxId: s.tax_id, address: s.address, isActive: s.is_active, openOrders: s.open_orders })) };
}
export async function saveSupplier(ctx, id, body) {
  const { clinic, user } = ctx;
  needStock(clinic, user);
  const errors = {};
  const v = {
    name: textOf(body?.name, 120, 'name', errors, 'Enter the supplier’s name'), contact: textOf(body?.contact, 80, 'contact', errors, 'Enter who to ask for'),
    phone: textOf(body?.phone, 30, 'phone', errors, 'Enter the phone number'), email: textOf(body?.email, 120, 'email', errors, 'Enter the email address'),
    taxId: textOf(body?.taxId, 30, 'taxId', errors), address: textOf(body?.address, 300, 'address', errors, 'Enter the address'),
  };
  if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) errors.email = 'Enter a valid email address';
  if (v.phone && !errors.phone) {
    // Against the country picked for its code, else the country the code belongs to.
    const picked = WORLD_COUNTRY_BY_CODE[body?.phoneCountry];
    const { phone, error } = checkPhone(v.phone, { country: picked && v.phone.startsWith(picked.dialCode) ? picked : undefined });
    if (error) errors.phone = error; else v.phone = phone;
  }
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    if ((await t.query('SELECT 1 FROM suppliers WHERE clinic_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3', [clinic.id, v.name, id])).rowCount) throw validationError({ name: 'This supplier is on the list already' });
    const p = [v.name, v.contact, v.phone, v.email, v.taxId, v.address, body?.isActive !== false];
    const row = id
      ? (await t.query('UPDATE suppliers SET name = $3, contact = $4, phone = $5, email = $6, tax_id = $7, address = $8, is_active = $9, updated_at = now() WHERE id = $1 AND clinic_id = $2 RETURNING id', [id, clinic.id, ...p])).rows[0]
      : (await t.query('INSERT INTO suppliers (clinic_id, name, contact, phone, email, tax_id, address, is_active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id', [clinic.id, ...p])).rows[0];
    if (!row) throw missing('supplier');
    await log(t, ctx, id ? 'supplier.updated' : 'supplier.added', 'supplier', row.id, { name: v.name });
    return { id: row.id };
  });
}

// ---------------------------------------------------------------- purchase orders
const PO_TABS = { open: ['draft', 'submitted', 'approved', 'part_received'], submitted: ['submitted'], incoming: ['approved', 'part_received'], done: ['received', 'rejected', 'cancelled'] };
const mayApprove = (user) => perm(user, 'finance.approve') === true;
function needOrders(clinic, user) {
  requireModule(clinic, 'pharmacy');
  if (perm(user, 'pharmacy.stock') !== true && !mayApprove(user)) throw deny('purchase orders');
}
const PO_SELECT = `SELECT p.*, s.name AS supplier, s.phone AS supplier_phone, s.email AS supplier_email, coalesce(c.display_name, c.name) AS created_by_name, coalesce(d.display_name, d.name) AS decided_by_name,
    (SELECT count(*)::int FROM purchase_order_items i WHERE i.purchase_order_id = p.id) AS lines
  FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN clinic_users c ON c.id = p.created_by LEFT JOIN clinic_users d ON d.id = p.decided_by`;
const poHead = (p) => ({
  id: p.id, number: p.number, supplier: p.supplier, supplierId: p.supplier_id, status: p.status, statusLabel: PO_STATUS[p.status], note: p.note, expectedOn: p.expected_on, total: Number(p.total), lines: p.lines,
  createdBy: p.created_by_name, createdById: p.created_by, createdAt: p.created_at, submittedAt: p.submitted_at, decidedAt: p.decided_at, decidedBy: p.decided_by_name, decisionNote: p.decision_note,
});

export async function listPurchaseOrders(clinic, user, q = {}) {
  needOrders(clinic, user);
  const tab = Object.hasOwn(PO_TABS, q.tab) ? q.tab : 'open';
  const s = String(q.q ?? '').trim().slice(0, 60);
  const [list, counts] = await Promise.all([
    // A search (the top bar's) looks at every order, by its number or supplier.
    s ? query(`${PO_SELECT} WHERE p.clinic_id = $1 AND (p.number ILIKE $2 OR s.name ILIKE $2) ORDER BY p.created_at DESC LIMIT 20`, [clinic.id, likeOf(s)])
      : query(`${PO_SELECT} WHERE p.clinic_id = $1 AND p.status = ANY($2) ORDER BY p.created_at DESC LIMIT 200`, [clinic.id, PO_TABS[tab]]),
    query('SELECT status, count(*)::int AS n FROM purchase_orders WHERE clinic_id = $1 GROUP BY 1', [clinic.id]),
  ]);
  const by = Object.fromEntries(counts.rows.map((r) => [r.status, r.n]));
  return { tab, counts: Object.fromEntries(Object.entries(PO_TABS).map(([k, l]) => [k, l.reduce((s, x) => s + (by[x] ?? 0), 0)])), orders: list.rows.map(poHead), canCreate: perm(user, 'pharmacy.stock') === true };
}

async function loadPo(t, clinic, id, lock = false) {
  if (lock && isUuid(id)) await t.query('SELECT 1 FROM purchase_orders WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id]);
  const p = isUuid(id) && (await t.query(`${PO_SELECT} WHERE p.id = $1 AND p.clinic_id = $2`, [id, clinic.id])).rows[0];
  if (!p) throw missing('purchase order');
  return p;
}
/** Nobody approves their own spending, except the owner. */
export const ownApproval = (user, by) => by === user.id && user.role !== 'owner';

/** GET /purchase-orders/form: suppliers and medicines, with what is low ticked first. */
export async function poForm(clinic, user) {
  needStock(clinic, user);
  const [sup, meds] = await Promise.all([
    query('SELECT id, name FROM suppliers WHERE clinic_id = $1 AND is_active ORDER BY lower(name)', [clinic.id]),
    query(`${MED_SELECT} WHERE m.clinic_id = $1 AND m.is_active ORDER BY lower(m.name)`, [clinic.id, clinicToday(clinic)]),
  ]);
  const costs = new Map((await query('SELECT DISTINCT ON (medicine_id) medicine_id, cost FROM stock_batches WHERE clinic_id = $1 ORDER BY medicine_id, created_at DESC', [clinic.id])).rows.map((r) => [r.medicine_id, Number(r.cost)]));
  return { suppliers: sup.rows, medicines: meds.rows.map(medJson).map((m) => ({ id: m.id, name: m.name, unit: m.unit, onHand: m.onHand, reorderLevel: m.reorderLevel, low: m.low, cost: costs.get(m.id) ?? null })), today: clinicToday(clinic) };
}

export async function getPurchaseOrder(clinic, user, id) {
  needOrders(clinic, user);
  const p = await loadPo({ query }, clinic, id);
  const [items, receipts] = await Promise.all([
    query('SELECT i.*, m.name, m.unit FROM purchase_order_items i JOIN medicines m ON m.id = i.medicine_id WHERE i.purchase_order_id = $1 ORDER BY i.sort', [p.id]),
    query('SELECT g.*, coalesce(u.display_name, u.name) AS by_name FROM goods_receipts g LEFT JOIN clinic_users u ON u.id = g.received_by WHERE g.purchase_order_id = $1 ORDER BY g.received_at', [p.id]),
  ]);
  const stock = perm(user, 'pharmacy.stock') === true;
  return {
    order: { ...poHead(p), supplierPhone: p.supplier_phone, supplierEmail: p.supplier_email }, today: clinicToday(clinic),
    items: items.rows.map((i) => ({ id: i.id, medicineId: i.medicine_id, name: i.name, unit: i.unit, qty: Number(i.qty), cost: Number(i.cost), received: Number(i.received), left: Math.max(0, r2(Number(i.qty) - Number(i.received))), amount: r2(i.qty * i.cost) })),
    receipts: receipts.rows.map((g) => ({ id: g.id, at: g.received_at, by: g.by_name, reference: g.reference, note: g.note, lines: g.lines })),
    can: {
      edit: stock && p.status === 'draft', submit: stock && p.status === 'draft', cancel: stock && ['draft', 'submitted', 'approved'].includes(p.status),
      decide: mayApprove(user) && p.status === 'submitted' && !ownApproval(user, p.created_by), receive: stock && ['approved', 'part_received'].includes(p.status), finish: stock && p.status === 'part_received',
    },
  };
}

/** POST /purchase-orders and PUT /purchase-orders/:id { supplierId, expectedOn, note, items: [{ medicineId, qty, cost }], submit }. */
export async function savePurchaseOrder(ctx, id, body) {
  const { clinic, user } = ctx;
  needStock(clinic, user);
  const errors = {};
  const note = textOf(body?.note, 500, 'note', errors);
  const expectedOn = body?.expectedOn || null;
  if (expectedOn && !isDay(expectedOn)) errors.expectedOn = 'Choose a date';
  const sent = (Array.isArray(body?.items) ? body.items : []).slice(0, 100);
  return tx(async (t) => {
    const p = id ? await loadPo(t, clinic, id, true) : null;
    if (p && p.status !== 'draft') throw new HttpError(409, 'WRONG_STATUS', 'Only a draft can be changed.');
    const supplier = isUuid(body?.supplierId) && (await t.query('SELECT id, name FROM suppliers WHERE id = $1 AND clinic_id = $2 AND is_active', [body.supplierId, clinic.id])).rows[0];
    if (!supplier) errors.supplierId = 'Choose a supplier';
    const meds = new Set((await t.query('SELECT id FROM medicines WHERE clinic_id = $1 AND is_active', [clinic.id])).rows.map((r) => r.id));
    const seen = new Set();
    const items = sent.map((it, i) => {
      if (!meds.has(it?.medicineId)) errors[`items.${i}.medicineId`] = 'Choose a medicine';
      else if (seen.has(it.medicineId)) errors[`items.${i}.medicineId`] = 'This is on the order already';
      seen.add(it?.medicineId);
      return { medicineId: it?.medicineId, qty: numberOf(it?.qty, `items.${i}.qty`, errors, { min: 0.01, empty: undefined, msg: 'Enter how many' }), cost: numberOf(it?.cost, `items.${i}.cost`, errors, { empty: 0, msg: 'Enter the cost' }) };
    });
    if (!items.length) errors.items = 'Add a medicine';
    if (Object.keys(errors).length) throw validationError(errors);
    const total = r2(items.reduce((s, i) => s + r2(i.qty * i.cost), 0));
    const row = p
      ? (await t.query('UPDATE purchase_orders SET supplier_id = $2, note = $3, expected_on = $4, total = $5, updated_at = now() WHERE id = $1 RETURNING *', [p.id, supplier.id, note, expectedOn, total])).rows[0]
      : (await t.query('INSERT INTO purchase_orders (clinic_id, number, supplier_id, note, expected_on, total, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *', [clinic.id, await nextNo(t, clinic, 'purchase_order', 'PO'), supplier.id, note, expectedOn, total, user.id])).rows[0];
    await t.query('DELETE FROM purchase_order_items WHERE purchase_order_id = $1', [row.id]);
    for (const [i, it] of items.entries()) await t.query('INSERT INTO purchase_order_items (purchase_order_id, medicine_id, qty, cost, sort) VALUES ($1, $2, $3, $4, $5)', [row.id, it.medicineId, it.qty, it.cost, i]);
    if (body?.submit === true) await submit(t, ctx, { ...row, supplier: supplier.name });
    else await log(t, ctx, 'purchase_order.saved', 'purchase_order', row.id, { number: row.number, supplier: supplier.name, total });
    return { id: row.id, number: row.number };
  });
}
async function submit(t, ctx, p) {
  const { clinic, user } = ctx;
  await t.query(`UPDATE purchase_orders SET status = 'submitted', submitted_at = now(), updated_at = now() WHERE id = $1`, [p.id]);
  await log(t, ctx, 'purchase_order.submitted', 'purchase_order', p.id, { number: p.number, supplier: p.supplier, total: Number(p.total) });
  const who = await staffWho(clinic.id, (s) => s['finance.approve'] === true, t);
  await notify(t, clinic.id, who, { kind: 'approval', title: `Purchase order ${p.number} to approve`, body: p.supplier, path: 'approvals' }, user.id);
}

/** POST /purchase-orders/:id/act { action: submit | approve | reject | cancel | finish, note }. */
export async function actOnPurchaseOrder(ctx, id, body) {
  const { clinic, user } = ctx;
  needOrders(clinic, user);
  const action = body?.action;
  const errors = {};
  const note = textOf(body?.note, 300, 'note', errors, { reject: 'Say why it is rejected', cancel: 'Say why it is cancelled', finish: 'Say what isn’t coming' }[action] ?? null);
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    const p = await loadPo(t, clinic, id, true);
    const need = (list) => { if (!list.includes(p.status)) throw new HttpError(409, 'WRONG_STATUS', `This order is ${PO_STATUS[p.status].toLowerCase()} now. Refresh the page.`); };
    const stock = () => { if (perm(user, 'pharmacy.stock') !== true) throw deny('stock and suppliers'); };
    if (action === 'submit') {
      stock(); need(['draft']);
      await submit(t, ctx, p);
      return { ok: true };
    }
    if (action === 'approve' || action === 'reject') {
      if (!mayApprove(user)) throw deny('approving purchase orders');
      need(['submitted']);
      if (ownApproval(user, p.created_by)) throw new HttpError(403, 'OWN_REQUEST', 'You made this order, so someone else approves it.');
      const to = action === 'approve' ? 'approved' : 'rejected';
      await t.query('UPDATE purchase_orders SET status = $2, decided_at = now(), decided_by = $3, decision_note = $4, updated_at = now() WHERE id = $1', [p.id, to, user.id, note]);
      await log(t, ctx, `purchase_order.${to}`, 'purchase_order', p.id, { number: p.number, total: Number(p.total), ...(note ? { note } : {}) });
      await notify(t, clinic.id, [p.created_by], { kind: 'approval', title: `Purchase order ${p.number} was ${to}`, body: note || p.supplier, path: `purchase-orders/${p.id}` }, user.id);
      return { ok: true };
    }
    if (action === 'cancel' || action === 'finish') {
      stock(); need(action === 'cancel' ? ['draft', 'submitted', 'approved'] : ['part_received']);
      const to = action === 'cancel' ? 'cancelled' : 'received';
      await t.query('UPDATE purchase_orders SET status = $2, decision_note = $3, updated_at = now() WHERE id = $1', [p.id, to, note]);
      await log(t, ctx, action === 'cancel' ? 'purchase_order.cancelled' : 'purchase_order.finished', 'purchase_order', p.id, { number: p.number, note });
      return { ok: true };
    }
    throw validationError({ action: 'Choose what to do' });
  });
}

/** POST /purchase-orders/:id/receive { reference, note, items: [{ id, batchNo, expiresOn, qty, damaged }] }: good stock goes on the shelf. */
export async function receiveGoods(ctx, id, body) {
  const { clinic, user } = ctx;
  needStock(clinic, user);
  const errors = {};
  const reference = textOf(body?.reference, 60, 'reference', errors);
  const note = textOf(body?.note, 500, 'note', errors);
  const today = clinicToday(clinic);
  return tx(async (t) => {
    const p = await loadPo(t, clinic, id, true);
    if (!['approved', 'part_received'].includes(p.status)) throw new HttpError(409, 'WRONG_STATUS', 'Only an approved order can be received.');
    const items = new Map((await t.query('SELECT i.*, m.name FROM purchase_order_items i JOIN medicines m ON m.id = i.medicine_id WHERE i.purchase_order_id = $1', [p.id])).rows.map((r) => [r.id, r]));
    const taken = new Map();
    const lines = (Array.isArray(body?.items) ? body.items : []).slice(0, 200).map((l, i) => {
      const item = items.get(l?.id);
      const at = `items.${i}.`;
      if (!item) { errors[`${at}id`] = 'That line isn’t on this order'; return null; }
      const qty = numberOf(l?.qty, `${at}qty`, errors, { empty: 0, msg: 'Enter how many arrived' }) ?? 0;
      const damaged = numberOf(l?.damaged, `${at}damaged`, errors, { empty: 0, msg: 'Enter how many' }) ?? 0;
      if (!qty && !damaged) return null;
      const b = qty ? checkBatch(l, at, errors, today) : { batchNo: '', expiresOn: null };
      const so = r2((taken.get(item.id) ?? 0) + qty);
      taken.set(item.id, so);
      if (so > r2(Number(item.qty) - Number(item.received))) errors[`${at}qty`] = `Only ${r2(Number(item.qty) - Number(item.received))} still to come`;
      return { item, qty, damaged, ...b };
    }).filter(Boolean);
    if (!lines.length && !Object.keys(errors).length) errors.items = 'Enter what arrived';
    if (Object.keys(errors).length) throw validationError(errors);
    const g = (await t.query('INSERT INTO goods_receipts (purchase_order_id, reference, note, lines, received_by) VALUES ($1, $2, $3, $4, $5) RETURNING id', [
      p.id, reference, note, JSON.stringify(lines.map((l) => ({ medicine: l.item.name, batchNo: l.batchNo, expiresOn: l.expiresOn, qty: l.qty, damaged: l.damaged }))), user.id,
    ])).rows[0];
    for (const l of lines.filter((x) => x.qty > 0)) {
      const batch = await batchFor(t, clinic, { medicineId: l.item.medicine_id, batchNo: l.batchNo, expiresOn: l.expiresOn, cost: l.item.cost, supplierId: p.supplier_id });
      await moveStock(t, clinic, batch, l.qty, { kind: 'received', reason: reference ? `Delivery ${reference}` : 'Delivery', refKind: 'purchase_order', refId: p.id, refLabel: p.number, by: user.id });
      await t.query('UPDATE purchase_order_items SET received = received + $2 WHERE id = $1', [l.item.id, l.qty]);
    }
    const left = Number((await t.query('SELECT count(*) AS n FROM purchase_order_items WHERE purchase_order_id = $1 AND received < qty', [p.id])).rows[0].n);
    const any = Number((await t.query('SELECT coalesce(sum(received), 0) AS n FROM purchase_order_items WHERE purchase_order_id = $1', [p.id])).rows[0].n);
    await t.query('UPDATE purchase_orders SET status = $2, updated_at = now() WHERE id = $1', [p.id, left ? (any ? 'part_received' : p.status) : 'received']);
    await log(t, ctx, 'purchase_order.goods_received', 'purchase_order', p.id, { number: p.number, receipt: g.id, lines: lines.map((l) => `${l.item.name}: ${l.qty}${l.damaged ? ` (${l.damaged} damaged)` : ''}`) });
    return { ok: true, complete: !left };
  });
}
