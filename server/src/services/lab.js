// Lab and diagnostics: the clinic's test list, and orders from asking for a test to the reviewed result.
//
//   ordered → accepted → collected → entered (waiting to be checked) → released → reviewed by the practitioner
//   and rejected (by the lab, with a reason) or cancelled (by whoever ordered it).
//
// Who: a practitioner orders (clinical.write), reviews and shares with the patient (records.share); lab.orders
// "collect" takes samples, "full" also accepts and enters results; lab.verify releases, sends back and corrects them.
// Results are seen by the lab, and once released by those who may read that patient's clinical record. A released
// result is never overwritten silently: a correction keeps the version before it, with the reason.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { can, deny, isUuid, likeOf, missing, moduleOn, nextNo, numberOf, perm, requireModule, textOf } from '../lib/records.js';
import { readDocument } from '../lib/documentStore.js';
import { ownIds } from './ownScope.js';
import { addCharge, checkPrice, dropCharges, taxOptions } from './charges.js';
import { documentAccess, saveDocument } from './documents.js';
import { letterhead } from './letters.js';
import { notify } from './notifications.js';
import { labOrdered, labToCheck, recordShared } from './notifyEvents.js';
import { loadPatient } from './patients.js';
import { clinicToday } from './staff.js';

export const LAB_STATUS = {
  ordered: 'Ordered', accepted: 'To collect', collected: 'Ready for results', entered: 'To check', released: 'Released', rejected: 'Rejected', cancelled: 'Cancelled',
};
const FLAGS = { low: 'Low', high: 'High', critical: 'Critical', abnormal: 'Abnormal', normal: 'Normal' };
export const REJECT_SAMPLE_REASONS = ['Haemolysed', 'Not enough sample', 'Wrong container', 'Label missing or wrong', 'Too old', 'Other'];

const level = (user) => perm(user, 'lab.orders') ?? 'none';
/** Works in the lab: sees every order, and results before their release. */
const isLab = (user) => level(user) === 'full' || perm(user, 'lab.verify') === true;
const needFull = (user, what) => { if (level(user) !== 'full') throw deny(what); };
const log = (db, { clinic, user, ip }, action, o, meta = {}) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action, clinicId: clinic.id, targetType: 'patient', targetId: o.patient_id, ip, meta: { number: o.number, order: o.id, ...meta } }, db);

// ---------------------------------------------------------------- the test list
const testJson = (r, user) => ({
  id: r.id, name: r.name, category: r.category, sampleType: r.sample_type, preparation: r.preparation, price: r.price == null ? null : Number(r.price),
  taxRateId: r.tax_rate_id, components: r.components, isActive: r.is_active,
  // What the clinic owes the lab for it: only for those who may see the lab's money or set prices.
  ...(seesLabMoney(user) ? { labAmount: r.lab_amount == null ? null : Number(r.lab_amount) } : {}),
});
const seesLabMoney = (user) => can(user, 'lab.finance') || can(user, 'setup.manage');

/** GET /lab/tests: everyone who orders, runs or prices tests. */
export async function listTests(clinic, user) {
  requireModule(clinic, 'lab');
  if (!isLab(user) && !can(user, 'clinical.write') && !can(user, 'setup.manage')) throw deny('the test list');
  const { rows } = await query('SELECT * FROM lab_tests WHERE clinic_id = $1 ORDER BY is_active DESC, lower(name)', [clinic.id]);
  return { tests: rows.map((r) => testJson(r, user)), canEdit: mayEditTests(user), seesLabAmount: seesLabMoney(user), canSetLabAmount: can(user, 'setup.manage'), taxRates: mayEditTests(user) ? await taxOptions(clinic) : [] };
}
const mayEditTests = (user) => level(user) === 'full' || can(user, 'setup.manage');

function checkComponents(list, errors) {
  const seen = new Set();
  const num = (v, at) => {
    if (v === '' || v == null) return null;
    const n = Number(v);
    if (!Number.isFinite(n)) { errors[at] = 'Enter a number'; return null; }
    return n;
  };
  const rows = (Array.isArray(list) ? list : []).slice(0, 60);
  return rows.map((c, i) => {
    const at = `components.${i}`;
    const name = textOf(c?.name, 80, `${at}.name`, errors, 'Enter what is measured');
    if (name && seen.has(name.toLowerCase())) errors[`${at}.name`] = 'This is on the list already';
    seen.add(name.toLowerCase());
    const row = {
      key: /^[a-z0-9]{1,12}$/.test(String(c?.key ?? '')) ? c.key : null, name, unit: textOf(c?.unit, 20, `${at}.unit`, errors), normal: textOf(c?.normal, 80, `${at}.normal`, errors),
      low: num(c?.low, `${at}.low`), high: num(c?.high, `${at}.high`), criticalLow: num(c?.criticalLow, `${at}.criticalLow`), criticalHigh: num(c?.criticalHigh, `${at}.criticalHigh`),
    };
    if (row.low != null && row.high != null && row.low > row.high) errors[`${at}.high`] = 'The highest is below the lowest';
    if (row.criticalLow != null && row.low != null && row.criticalLow > row.low) errors[`${at}.criticalLow`] = 'Must be below the normal range';
    if (row.criticalHigh != null && row.high != null && row.criticalHigh < row.high) errors[`${at}.criticalHigh`] = 'Must be above the normal range';
    return row;
  }).map((c, i, all) => {
    // Every component keeps its key for good: results are stored by it.
    if (c.key && all.findIndex((x) => x.key === c.key) === i) return c;
    let n = 1;
    while (all.some((x) => x.key === `c${n}`)) n += 1;
    c.key = `c${n}`;
    return c;
  });
}

/** POST /lab/tests and PUT /lab/tests/:id. Orders already made keep the test as it was. */
export async function saveTest(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  requireModule(clinic, 'lab');
  if (!mayEditTests(user)) throw deny('changing the test list');
  const errors = {};
  const name = textOf(body?.name, 120, 'name', errors, 'Enter the test’s name');
  const category = ['lab', 'imaging'].includes(body?.category) ? body.category : 'lab';
  const sampleType = category === 'imaging' ? '' : textOf(body?.sampleType, 60, 'sampleType', errors, 'Enter the sample (e.g. Blood)');
  const preparation = textOf(body?.preparation, 300, 'preparation', errors);
  const components = checkComponents(body?.components, errors);
  const { price, taxRateId } = await checkPrice(clinic, body, errors);
  // What the lab is due is agreed by whoever runs the clinic, never by the lab itself.
  const setsAmount = can(user, 'setup.manage');
  const labAmount = setsAmount ? numberOf(body?.labAmount, 'labAmount', errors, { empty: null, msg: 'Enter an amount' })
    : id ? numberOf((await query('SELECT lab_amount FROM lab_tests WHERE id = $1 AND clinic_id = $2', [id, clinic.id])).rows[0]?.lab_amount, 'labAmount', errors, { empty: null }) : null;
  if (labAmount != null && !errors.price && labAmount > (price ?? 0)) {
    if (setsAmount) errors.labAmount = price == null ? 'Enter the price first' : 'More than the price';
    else errors.price = `The lab is due ${labAmount} for this test, so the price can’t be lower. Ask the clinic manager to change that first.`;
  }
  if (Object.keys(errors).length) throw validationError(errors);
  const isActive = body?.isActive !== false;
  return tx(async (t) => {
    const clash = (await t.query('SELECT 1 FROM lab_tests WHERE clinic_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3', [clinic.id, name, id])).rowCount;
    if (clash) throw validationError({ name: 'A test with this name is on the list already' });
    const values = [name, category, sampleType, preparation, price, taxRateId, JSON.stringify(components), isActive, labAmount];
    const row = id
      ? (await t.query(
        `UPDATE lab_tests SET name = $3, category = $4, sample_type = $5, preparation = $6, price = $7, tax_rate_id = $8, components = $9, is_active = $10, lab_amount = $11, updated_at = now()
          WHERE id = $1 AND clinic_id = $2 RETURNING *`,
        [id, clinic.id, ...values],
      )).rows[0]
      : (await t.query(
        `INSERT INTO lab_tests (clinic_id, name, category, sample_type, preparation, price, tax_rate_id, components, is_active, lab_amount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [clinic.id, ...values],
      )).rows[0];
    if (!row) throw missing('test');
    await audit({ actorType: 'clinic_user', actorId: user.id, action: id ? 'lab_test.updated' : 'lab_test.added', clinicId: clinic.id, targetType: 'lab_test', targetId: row.id, ip, meta: { name, price, labAmount } }, t);
    return { test: testJson(row, user) };
  });
}

// ---------------------------------------------------------------- who may see an order
/** null: every order; else the practitioners whose patients' orders this person may see ([] = none). */
async function orderScope(user) {
  if (isLab(user)) return null;
  const view = perm(user, 'clinical.view');
  if (view === 'all') return null;
  if (view === 'own') return ownIds(user);
  if (level(user) === 'collect') return null; // takes samples only: orders, never results
  throw deny('lab orders');
}
const ORDER_SELECT = `SELECT o.*, p.name AS patient, p.patient_no, to_char(p.date_of_birth, 'YYYY-MM-DD') AS dob, p.gender, v.appointment_id,
    coalesce(d.display_name, d.name) AS practitioner, coalesce(b.display_name, b.name) AS ordered_by_name
  FROM lab_orders o JOIN patients p ON p.id = o.patient_id LEFT JOIN visits v ON v.id = o.visit_id
  LEFT JOIN clinic_users d ON d.id = o.practitioner_id LEFT JOIN clinic_users b ON b.id = o.ordered_by`;

async function loadOrder(clinic, user, id, db = { query }, lock = false) {
  requireModule(clinic, 'lab');
  const scope = await orderScope(user);
  if (lock && isUuid(id)) await db.query('SELECT 1 FROM lab_orders WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id]);
  const o = isUuid(id) && (await db.query(`${ORDER_SELECT} WHERE o.id = $1 AND o.clinic_id = $2`, [id, clinic.id])).rows[0];
  if (!o || (scope && !scope.includes(o.practitioner_id))) throw missing('order');
  return o;
}
const inOrder = (ctx, id, fn) => tx(async (t) => fn(t, await loadOrder(ctx.clinic, ctx.user, id, t, true)));
const setStatus = (t, o, status, reason = '') =>
  t.query('UPDATE lab_orders SET status = $2, status_reason = $3, updated_at = now() WHERE id = $1', [o.id, status, reason]);
const wrong = (o, message) => new HttpError(409, 'WRONG_STATUS', message ?? `This order is ${(LAB_STATUS[o.status] ?? o.status).toLowerCase()} now. Refresh the page.`);

// ---------------------------------------------------------------- ordering
/** GET /patients/:id/lab-form: the tests that can be ordered. */
export async function orderForm(clinic, user, patientId) {
  requireModule(clinic, 'lab');
  if (!can(user, 'clinical.write')) throw deny('ordering tests');
  await loadPatient(clinic, user, patientId);
  const { rows } = await query('SELECT * FROM lab_tests WHERE clinic_id = $1 AND is_active ORDER BY category DESC, lower(name)', [clinic.id]);
  return { tests: rows.map(testJson).map(({ id, name, category, sampleType, preparation, price }) => ({ id, name, category, sampleType, preparation, price })), canAddTests: mayEditTests(user) };
}

/** POST /patients/:id/lab-orders { tests: [id], priority, note, appointmentId? }. */
export async function createOrder(ctx, patientId, body) {
  const { clinic, user } = ctx;
  requireModule(clinic, 'lab');
  if (!can(user, 'clinical.write')) throw deny('ordering tests');
  await loadPatient(clinic, user, patientId);
  const access = await documentAccess(clinic, user, patientId);
  if (!access.view) throw deny('this patient’s clinical record');
  const errors = {};
  const ids = [...new Set((Array.isArray(body?.tests) ? body.tests : []).filter(isUuid))].slice(0, 30);
  if (!ids.length) errors.tests = 'Choose at least one test';
  const note = textOf(body?.note, 500, 'note', errors);
  const priority = body?.priority === 'urgent' ? 'urgent' : 'routine';
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    const tests = (await t.query('SELECT * FROM lab_tests WHERE clinic_id = $1 AND id = ANY($2) AND is_active', [clinic.id, ids])).rows;
    if (tests.length !== ids.length) throw validationError({ tests: 'One of these tests isn’t offered any more. Choose again.' });
    let visit = null;
    if (body?.appointmentId) {
      visit = isUuid(body.appointmentId) && (await t.query(
        `SELECT v.id, a.practitioner_id FROM visits v JOIN appointments a ON a.id = v.appointment_id WHERE v.appointment_id = $1 AND v.clinic_id = $2 AND v.patient_id = $3`,
        [body.appointmentId, clinic.id, patientId],
      )).rows[0];
      if (!visit) throw validationError({ appointmentId: 'That visit isn’t on this record' });
    }
    const number = await nextNo(t, clinic, 'lab', 'LAB');
    const o = (await t.query(
      `INSERT INTO lab_orders (clinic_id, number, patient_id, visit_id, practitioner_id, ordered_by, priority, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [clinic.id, number, patientId, visit?.id ?? null, visit?.practitioner_id ?? user.id, user.id, priority, note],
    )).rows[0];
    for (const [i, id] of ids.entries()) {
      const x = tests.find((r) => r.id === id);
      await t.query(
        `INSERT INTO lab_order_items (order_id, test_id, name, category, sample_type, price, tax_rate_id, components, sort, lab_amount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [o.id, x.id, x.name, x.category, x.sample_type, x.price, x.tax_rate_id, JSON.stringify(x.components), i, x.lab_amount],
      );
    }
    await log(t, ctx, 'lab.ordered', o, { tests: ids.map((id) => tests.find((r) => r.id === id).name), priority });
    await labOrdered(t, clinic, o, { tests: tests.map((x) => x.name), actorId: user.id });
    return { id: o.id, number };
  });
}

// ---------------------------------------------------------------- reading
const TABS = {
  open: ['ordered', 'accepted', 'collected', 'entered'], new: ['ordered'], collect: ['ordered', 'accepted'], results: ['collected'], check: ['entered'],
  released: ['released'], review: ['released'], closed: ['rejected', 'cancelled'], all: Object.keys(LAB_STATUS),
};

/** GET /lab/orders?tab=&q=&patient=. With `patient` and `results=1`, the newest released orders carry their results and report files. */
export async function listOrders(clinic, user, q = {}, ip = null) {
  requireModule(clinic, 'lab');
  const scope = await orderScope(user);
  const patient = isUuid(q.patient) ? q.patient : null;
  const tab = patient ? 'all' : Object.hasOwn(TABS, q.tab) ? q.tab : 'open';
  const params = [clinic.id, scope];
  const where = ['o.clinic_id = $1', '($2::uuid[] IS NULL OR o.practitioner_id = ANY($2))'];
  if (patient) { params.push(patient); where.push(`o.patient_id = $${params.length}`); }
  const search = String(q.q ?? '').trim().slice(0, 80);
  if (search) {
    params.push(likeOf(search));
    const n = `$${params.length}`;
    where.push(`(o.number ILIKE ${n} OR p.name ILIKE ${n} OR p.patient_no ILIKE ${n} OR EXISTS (SELECT 1 FROM lab_order_items x WHERE x.order_id = o.id AND x.name ILIKE ${n})
      OR EXISTS (SELECT 1 FROM lab_samples s WHERE s.order_id = o.id AND s.code ILIKE ${n}))`);
  }
  const review = tab === 'review' ? 'AND o.reviewed_at IS NULL' : '';
  const [list, counts] = await Promise.all([
    query(
      `${ORDER_SELECT} WHERE ${where.join(' AND ')} AND o.status = ANY($${params.length + 1}) ${review}
        ORDER BY ${TABS[tab].includes('released') || tab === 'closed' ? 'coalesce(o.released_at, o.updated_at) DESC' : `(o.priority = 'urgent') DESC, o.created_at`} LIMIT 200`,
      [...params, TABS[tab]],
    ),
    query(
      `SELECT o.status, count(*)::int AS n, count(*) FILTER (WHERE o.status = 'released' AND o.reviewed_at IS NULL)::int AS review
         FROM lab_orders o JOIN patients p ON p.id = o.patient_id WHERE ${where.join(' AND ')} GROUP BY 1`,
      params,
    ),
  ]);
  const ids = list.rows.map((o) => o.id);
  const items = ids.length ? (await query('SELECT order_id, name, results FROM lab_order_items WHERE order_id = ANY($1) ORDER BY sort', [ids])).rows : [];
  const shown = patient && q.results === '1' ? list.rows.filter((o) => o.status === 'released' && seesResults(user, o)).slice(0, RESULTS_SHOWN) : [];
  const results = await resultsOf({ clinic, user, ip }, shown);
  const by = Object.fromEntries(counts.rows.map((r) => [r.status, r.n]));
  const countOf = (k) => TABS[k].reduce((s, x) => s + (by[x] ?? 0), 0);
  return {
    tab, lab: isLab(user),
    counts: { ...Object.fromEntries(Object.keys(TABS).map((k) => [k, countOf(k)])), review: counts.rows.reduce((s, r) => s + r.review, 0) },
    orders: list.rows.map((o) => {
      const mine = items.filter((i) => i.order_id === o.id);
      return { ...headJson(o), tests: mine.map((i) => i.name), flags: seesResults(user, o) ? worstOf(mine) : null, ...results[o.id] };
    }),
  };
}
/** Results before their release are the lab's working copy. */
const seesResults = (user, o) => isLab(user) || (o.status === 'released' && can(user, 'clinical.view'));
const worstOf = (items) => {
  const flags = items.flatMap((i) => Object.values(i.results ?? {}).map((r) => r.flag));
  const f = ['critical', 'high', 'low', 'abnormal'].find((k) => flags.includes(k));
  return f ? { flag: f, label: f === 'critical' ? 'Critical' : 'Out of range' } : null;
};
/**
 * What released orders say, for the patient's record and the visit: { [order id]: { results, reports } }. The first time
 * someone is shown a result (or its correction) is logged, not each refresh of the page.
 */
const RESULTS_SHOWN = 10;
async function resultsOf(ctx, orders) {
  if (!orders.length) return {};
  const ids = orders.map((o) => o.id);
  const [items, docs, seen] = await Promise.all([
    query('SELECT * FROM lab_order_items WHERE order_id = ANY($1) ORDER BY sort', [ids]),
    query('SELECT id, title, lab_order_id FROM patient_documents WHERE lab_order_id = ANY($1) AND removed_at IS NULL ORDER BY created_at', [ids]),
    query(
      `SELECT DISTINCT o.id FROM lab_orders o JOIN audit_log l ON l.target_type = 'patient' AND l.target_id = o.patient_id::text AND l.action = 'lab.viewed' AND l.actor_id = $2
         AND l.meta->>'order' = o.id::text AND l.created_at >= greatest(o.released_at, o.amended_at) WHERE o.id = ANY($1)`,
      [ids, ctx.user.id],
    ),
  ]);
  for (const o of orders) if (!seen.rows.some((r) => r.id === o.id)) await log(undefined, ctx, 'lab.viewed', o);
  return Object.fromEntries(orders.map((o) => [o.id, {
    results: items.rows.filter((i) => i.order_id === o.id).map((i) => ({
      id: i.id, name: i.name, comment: i.comment ?? '',
      components: i.components.filter((c) => i.results?.[c.key]?.value).map((c) => {
        const r = i.results[c.key];
        return { key: c.key, name: c.name, unit: c.unit, range: rangeOf(c), value: r.value, flag: r.flag ?? null, flagLabel: FLAGS[r.flag] ?? null };
      }),
    })),
    reports: docs.rows.filter((d) => d.lab_order_id === o.id).map((d) => ({ id: d.id, title: d.title })),
  }]));
}
const headJson = (o) => ({
  id: o.id, number: o.number, status: o.status, statusLabel: LAB_STATUS[o.status], priority: o.priority, patient: { id: o.patient_id, name: o.patient, patientNo: o.patient_no, dateOfBirth: o.dob, gender: o.gender ?? '' },
  practitioner: o.practitioner, orderedBy: o.ordered_by_name, orderedAt: o.created_at, releasedAt: o.released_at, reviewedAt: o.reviewed_at, amendedAt: o.amended_at, shared: !!o.shared_at,
  appointmentId: o.appointment_id, reason: o.status_reason,
});

/** GET /lab/orders/:id: everything the order's page shows. */
export async function getOrder({ clinic, user, ip }, id) {
  const o = await loadOrder(clinic, user, id);
  const [items, samples, versions, docs, people] = await Promise.all([
    query('SELECT * FROM lab_order_items WHERE order_id = $1 ORDER BY sort', [o.id]),
    query(`SELECT s.*, coalesce(u.display_name, u.name) AS by_name FROM lab_samples s LEFT JOIN clinic_users u ON u.id = s.collected_by WHERE s.order_id = $1 ORDER BY s.collected_at, s.code`, [o.id]),
    query(
      `SELECT r.*, coalesce(u.display_name, u.name) AS by_name FROM lab_result_versions r JOIN lab_order_items i ON i.id = r.item_id LEFT JOIN clinic_users u ON u.id = r.replaced_by
        WHERE i.order_id = $1 ORDER BY r.replaced_at DESC`,
      [o.id],
    ),
    query('SELECT id, title, file_name, mime, size_bytes, created_at FROM patient_documents WHERE lab_order_id = $1 AND removed_at IS NULL ORDER BY created_at', [o.id]),
    query('SELECT id, coalesce(display_name, name) AS name FROM clinic_users WHERE id = ANY($1)', [[o.accepted_by, o.entered_by, o.released_by, o.reviewed_by].filter(Boolean)]),
  ]);
  const nameOf = (uid) => people.rows.find((p) => p.id === uid)?.name ?? null;
  const results = seesResults(user, o);
  const access = await documentAccess(clinic, user, o.patient_id);
  const full = level(user) === 'full';
  const verify = perm(user, 'lab.verify') === true;
  const write = can(user, 'clinical.write') && access.view;
  if (results && o.status === 'released') await log(undefined, { clinic, user, ip }, 'lab.viewed', o);
  const types = [...new Set(items.rows.map((i) => i.sample_type).filter(Boolean))];
  const have = samples.rows.filter((s) => s.status === 'collected').map((s) => s.sample_type);
  return {
    order: {
      ...headJson(o), note: o.note, acceptedAt: o.accepted_at, acceptedBy: nameOf(o.accepted_by), enteredAt: o.entered_at, enteredBy: nameOf(o.entered_by),
      releasedBy: nameOf(o.released_by), reviewedBy: nameOf(o.reviewed_by), reviewNote: o.review_note, sharedAt: o.shared_at,
    },
    items: items.rows.map((i) => ({
      id: i.id, name: i.name, category: i.category, sampleType: i.sample_type, version: i.version, comment: results ? i.comment : '',
      components: i.components.map((c) => ({ ...c, range: rangeOf(c), ...(results ? { value: i.results?.[c.key]?.value ?? '', flag: i.results?.[c.key]?.flag ?? null, flagLabel: FLAGS[i.results?.[c.key]?.flag] ?? null } : {}) })),
      earlier: results ? versions.rows.filter((v) => v.item_id === i.id).map((v) => ({
        version: v.version, reason: v.reason, at: v.replaced_at, by: v.by_name, comment: v.comment,
        values: i.components.filter((c) => v.results?.[c.key]).map((c) => ({ name: c.name, unit: c.unit, value: v.results[c.key].value })),
      })) : [],
    })),
    samples: samples.rows.map((s) => ({ id: s.id, code: s.code, sampleType: s.sample_type, status: s.status, note: s.note, at: s.collected_at, by: s.by_name, rejectReason: s.reject_reason })),
    toCollect: types.filter((x) => !have.includes(x)),
    reports: results ? docs.rows.map((d) => ({ id: d.id, title: d.title, fileName: d.file_name, size: d.size_bytes, at: d.created_at })) : [],
    rejectSampleReasons: REJECT_SAMPLE_REASONS,
    // For the printed report: only once released, and only for those who see the results.
    letterhead: results && o.status === 'released' ? await letterhead(clinic, o.practitioner_id) : null,
    can: {
      accept: full && o.status === 'ordered', reject: full && ['ordered', 'accepted', 'collected'].includes(o.status),
      collect: level(user) !== 'none' && ['ordered', 'accepted'].includes(o.status) && types.some((x) => !have.includes(x)),
      rejectSample: full && ['accepted', 'collected'].includes(o.status), enter: full && o.status === 'collected',
      check: verify && o.status === 'entered', amend: verify && o.status === 'released', cancel: write && ['ordered', 'accepted'].includes(o.status),
      review: write && o.status === 'released' && !o.reviewed_at, share: access.share && o.status === 'released', record: can(user, 'patients.view'),
    },
  };
}
const rangeOf = (c) => {
  if (c.low != null && c.high != null) return `${c.low} – ${c.high}`;
  if (c.low != null) return `${c.low} or more`;
  if (c.high != null) return `${c.high} or less`;
  return c.normal || '';
};

// ---------------------------------------------------------------- the lab's steps
async function accept(t, ctx, o) {
  const { clinic, user } = ctx;
  await t.query('UPDATE lab_orders SET accepted_at = now(), accepted_by = $2 WHERE id = $1', [o.id, user.id]);
  const items = (await t.query('SELECT * FROM lab_order_items WHERE order_id = $1', [o.id])).rows;
  // Accepted work is charged; rejecting or cancelling it takes the charge back.
  for (const i of items) await addCharge(t, clinic, { patientId: o.patient_id, visitId: o.visit_id, kind: 'lab', sourceId: i.id, name: i.name, amount: i.price, taxRateId: i.tax_rate_id, by: user.id });
  return items;
}

export async function acceptOrder(ctx, id) {
  needFull(ctx.user, 'accepting lab orders');
  return inOrder(ctx, id, async (t, o) => {
    if (o.status !== 'ordered') throw wrong(o);
    const items = await accept(t, ctx, o);
    await setStatus(t, o, items.some((i) => i.sample_type) ? 'accepted' : 'collected'); // a scan has nothing to collect
    await log(t, ctx, 'lab.accepted', o);
    return { ok: true };
  });
}

/** The lab turns an order down; whoever ordered it is told why. */
export async function rejectOrder(ctx, id, body) {
  needFull(ctx.user, 'rejecting lab orders');
  return close(ctx, id, body, { from: ['ordered', 'accepted', 'collected'], to: 'rejected', action: 'lab.rejected', ask: 'Say why the order is rejected' });
}
export async function cancelOrder(ctx, id, body) {
  if (!can(ctx.user, 'clinical.write')) throw deny('cancelling lab orders');
  return close(ctx, id, body, { from: ['ordered', 'accepted'], to: 'cancelled', action: 'lab.cancelled', ask: 'Say why the order is cancelled' });
}
async function close(ctx, id, body, { from, to, action, ask }) {
  const errors = {};
  const reason = textOf(body?.reason, 200, 'reason', errors, ask);
  if (Object.keys(errors).length) throw validationError(errors);
  return inOrder(ctx, id, async (t, o) => {
    if (!from.includes(o.status)) throw wrong(o);
    const items = (await t.query('SELECT id FROM lab_order_items WHERE order_id = $1', [o.id])).rows.map((r) => r.id);
    const billed = await dropCharges(t, 'lab', items);
    if (billed.length) throw new HttpError(409, 'BILLED', `${billed.join(', ')} ${billed.length === 1 ? 'is' : 'are'} on an invoice already. Take ${billed.length === 1 ? 'it' : 'them'} off the invoice, or refund it, first.`);
    await setStatus(t, o, to, reason);
    await log(t, ctx, action, o, { reason });
    if (to === 'rejected') await tell(t, ctx, o, { title: `Lab order ${o.number} was rejected`, body: reason });
    return { ok: true };
  });
}
const tell = (t, { clinic, user }, o, note) => notify(t, clinic.id, [o.ordered_by, o.practitioner_id], { kind: 'lab', path: `lab/orders/${o.id}`, ...note }, user.id);

/** POST /lab/orders/:id/samples { samples: [{ sampleType, note }] }: collected now. */
export async function collectSamples(ctx, id, body) {
  const { user } = ctx;
  if (level(user) === 'none') throw deny('collecting samples');
  return inOrder(ctx, id, async (t, o) => {
    if (!['ordered', 'accepted'].includes(o.status)) throw wrong(o);
    if (o.status === 'ordered') await accept(t, ctx, o); // collecting is taking the order on
    const types = [...new Set((await t.query('SELECT sample_type FROM lab_order_items WHERE order_id = $1', [o.id])).rows.map((r) => r.sample_type).filter(Boolean))];
    const existing = (await t.query('SELECT sample_type, status FROM lab_samples WHERE order_id = $1', [o.id])).rows;
    const have = new Set(existing.filter((s) => s.status === 'collected').map((s) => s.sample_type));
    const errors = {};
    const wanted = (Array.isArray(body?.samples) ? body.samples : []).slice(0, 20).map((s, i) => {
      if (!types.includes(s?.sampleType) || have.has(s.sampleType)) errors[`samples.${i}.sampleType`] = 'That sample isn’t needed';
      have.add(s?.sampleType);
      return { type: s?.sampleType, note: textOf(s?.note, 200, `samples.${i}.note`, errors) };
    });
    if (!wanted.length) errors.samples = 'Tick the samples you collected';
    if (Object.keys(errors).length) throw validationError(errors);
    let n = existing.length;
    const codes = [];
    for (const s of wanted) {
      n += 1;
      const code = `${o.number}-${n}`;
      codes.push(code);
      await t.query('INSERT INTO lab_samples (order_id, code, sample_type, note, collected_by) VALUES ($1, $2, $3, $4, $5)', [o.id, code, s.type, s.note, user.id]);
    }
    await setStatus(t, o, types.every((x) => have.has(x)) ? 'collected' : 'accepted');
    await log(t, ctx, 'lab.collected', o, { samples: codes });
    return { ok: true, codes };
  });
}

/** A sample that can't be used: it is collected again. */
export async function rejectSample(ctx, id, sampleId, body) {
  needFull(ctx.user, 'rejecting samples');
  const errors = {};
  const reason = textOf(body?.reason, 200, 'reason', errors, 'Say what is wrong with the sample');
  if (Object.keys(errors).length) throw validationError(errors);
  return inOrder(ctx, id, async (t, o) => {
    if (!['accepted', 'collected'].includes(o.status)) throw wrong(o);
    const s = isUuid(sampleId) && (await t.query(
      `UPDATE lab_samples SET status = 'rejected', reject_reason = $3, rejected_at = now(), rejected_by = $4 WHERE id = $1 AND order_id = $2 AND status = 'collected' RETURNING code, sample_type, collected_by`,
      [sampleId, o.id, reason, ctx.user.id],
    )).rows[0];
    if (!s) throw missing('sample');
    await setStatus(t, o, 'accepted', `Sample ${s.code} rejected: ${reason}`);
    await log(t, ctx, 'lab.sample_rejected', o, { sample: s.code, reason });
    await notify(t, ctx.clinic.id, [o.ordered_by, s.collected_by], { kind: 'lab', title: `Collect a new ${s.sample_type.toLowerCase()} sample`, body: `${o.number}: ${reason}`, path: `lab/orders/${o.id}` }, ctx.user.id);
    return { ok: true };
  });
}

/** Low, high or critical against the test's own range; text results against what is normal. */
export function flagOf(c, value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  const n = /^[<>]?\s*-?\d+(\.\d+)?$/.test(s) ? Number(s.replace(/[<>\s]/g, '')) : null;
  if (n != null && [c.low, c.high, c.criticalLow, c.criticalHigh].some((x) => x != null)) {
    if ((c.criticalLow != null && n <= c.criticalLow) || (c.criticalHigh != null && n >= c.criticalHigh)) return 'critical';
    if (c.low != null && n < c.low) return 'low';
    if (c.high != null && n > c.high) return 'high';
    return 'normal';
  }
  if (c.normal) return s.toLowerCase() === c.normal.toLowerCase() ? 'normal' : 'abnormal';
  return null;
}
/** The values sent for the order's tests, checked and flagged. */
function checkResults(items, sent, errors) {
  const list = Array.isArray(sent) ? sent : [];
  return items.map((i) => {
    const s = list.find((x) => x?.id === i.id);
    if (!s) return { item: i, results: i.results, comment: i.comment, touched: false };
    const results = {};
    for (const c of i.components) {
      const at = `${i.id}.${c.key}`;
      const value = textOf(s.values?.[c.key], 200, at, errors);
      if (!value) continue;
      const ranged = [c.low, c.high, c.criticalLow, c.criticalHigh].some((x) => x != null);
      if (ranged && !/^[<>]?\s*-?\d+(\.\d+)?$/.test(value)) errors[at] = 'Enter a number';
      results[c.key] = { value, flag: flagOf(c, value) };
    }
    return { item: i, results, comment: textOf(s.comment, 1000, `${i.id}.comment`, errors), touched: true };
  });
}
const reportCount = async (t, o) => Number((await t.query('SELECT count(*) AS n FROM patient_documents WHERE lab_order_id = $1 AND removed_at IS NULL', [o.id])).rows[0].n);

/** POST /lab/orders/:id/results { items: [{ id, values, comment }], submit }: saves them; submit sends them to be checked. */
export async function enterResults(ctx, id, body) {
  needFull(ctx.user, 'entering results');
  return inOrder(ctx, id, async (t, o) => {
    if (o.status !== 'collected') throw wrong(o);
    const items = (await t.query('SELECT * FROM lab_order_items WHERE order_id = $1 ORDER BY sort', [o.id])).rows;
    const errors = {};
    const rows = checkResults(items, body?.items, errors);
    if (body?.submit === true) {
      const files = await reportCount(t, o);
      for (const r of rows) {
        if (r.item.components.length ? r.item.components.some((c) => !r.results?.[c.key]) && !(files && !Object.keys(r.results ?? {}).length) : !r.comment && !files) {
          const c = r.item.components.find((x) => !r.results?.[x.key]);
          errors[c ? `${r.item.id}.${c.key}` : `${r.item.id}.comment`] = c ? 'Enter the result' : 'Write the finding, or attach the report';
        }
      }
    }
    if (Object.keys(errors).length) throw validationError(errors);
    for (const r of rows.filter((x) => x.touched)) await t.query('UPDATE lab_order_items SET results = $2, comment = $3 WHERE id = $1', [r.item.id, JSON.stringify(r.results), r.comment]);
    if (body?.submit === true) {
      await t.query('UPDATE lab_orders SET entered_at = now(), entered_by = $2 WHERE id = $1', [o.id, ctx.user.id]);
      await setStatus(t, o, 'entered');
      await log(t, ctx, 'lab.results_entered', o);
      await labToCheck(t, ctx.clinic, o, ctx.user.id);
    }
    return { ok: true };
  });
}

/** POST /lab/orders/:id/check { action: 'release' | 'return', reason }. */
export async function checkOrder(ctx, id, body) {
  const { user } = ctx;
  if (perm(user, 'lab.verify') !== true) throw deny('checking and releasing results');
  return inOrder(ctx, id, async (t, o) => {
    if (o.status !== 'entered') throw wrong(o);
    if (body?.action === 'return') {
      const errors = {};
      const reason = textOf(body?.reason, 200, 'reason', errors, 'Say what to check again');
      if (Object.keys(errors).length) throw validationError(errors);
      await setStatus(t, o, 'collected', reason);
      await log(t, ctx, 'lab.returned', o, { reason });
      await notify(t, ctx.clinic.id, [o.entered_by], { kind: 'lab', title: `Check the results of ${o.number} again`, body: reason, path: `lab/orders/${o.id}` }, user.id);
      return { ok: true };
    }
    if (body?.action !== 'release') throw validationError({ action: 'Choose what to do' });
    await t.query('UPDATE lab_orders SET released_at = now(), released_by = $2 WHERE id = $1', [o.id, user.id]);
    await setStatus(t, o, 'released');
    const items = (await t.query('SELECT name, results FROM lab_order_items WHERE order_id = $1 ORDER BY sort', [o.id])).rows;
    const worst = worstOf(items);
    await log(t, ctx, 'lab.released', o, worst ? { flag: worst.label } : {});
    await tell(t, ctx, o, { title: `${worst?.flag === 'critical' ? 'Critical result' : 'Results ready'}: ${o.patient}`, body: `${items.map((i) => i.name).join(', ')} (${o.number})`, priority: worst?.flag === 'critical' ? 'urgent' : 'high' });
    return { ok: true };
  });
}

/** POST /lab/orders/:id/amend { items, reason }: corrects released results; what they said before is kept. */
export async function amendOrder(ctx, id, body) {
  const { user } = ctx;
  if (perm(user, 'lab.verify') !== true) throw deny('correcting released results');
  const errors = {};
  const reason = textOf(body?.reason, 300, 'reason', errors, 'Say why the result is corrected');
  return inOrder(ctx, id, async (t, o) => {
    if (o.status !== 'released') throw wrong(o);
    const items = (await t.query('SELECT * FROM lab_order_items WHERE order_id = $1 ORDER BY sort', [o.id])).rows;
    const rows = checkResults(items, body?.items, errors);
    if (Object.keys(errors).length) throw validationError(errors);
    const same = (a, b) => JSON.stringify(Object.entries(a ?? {}).map(([k, v]) => [k, v.value]).sort()) === JSON.stringify(Object.entries(b ?? {}).map(([k, v]) => [k, v.value]).sort());
    const changed = rows.filter((r) => r.touched && !(same(r.results, r.item.results) && r.comment === r.item.comment));
    if (!changed.length) throw new HttpError(409, 'NO_CHANGE', 'Nothing was changed.');
    for (const r of changed) {
      await t.query('INSERT INTO lab_result_versions (item_id, version, results, comment, reason, replaced_by) VALUES ($1, $2, $3, $4, $5, $6)', [r.item.id, r.item.version, JSON.stringify(r.item.results), r.item.comment, reason, user.id]);
      await t.query('UPDATE lab_order_items SET results = $2, comment = $3, version = version + 1 WHERE id = $1', [r.item.id, JSON.stringify(r.results), r.comment]);
    }
    // The practitioner looks at it again.
    await t.query(`UPDATE lab_orders SET amended_at = now(), reviewed_at = NULL, reviewed_by = NULL, updated_at = now() WHERE id = $1`, [o.id]);
    await log(t, ctx, 'lab.amended', o, { tests: changed.map((r) => r.item.name), reason });
    await tell(t, ctx, o, { title: `Corrected result: ${o.patient}`, body: `${changed.map((r) => r.item.name).join(', ')} (${o.number}): ${reason}` });
    return { ok: true };
  });
}

// ---------------------------------------------------------------- the practitioner's steps
export async function reviewOrder(ctx, id, body) {
  const { clinic, user } = ctx;
  const errors = {};
  const note = textOf(body?.note, 1000, 'note', errors);
  if (Object.keys(errors).length) throw validationError(errors);
  return inOrder(ctx, id, async (t, o) => {
    if (!can(user, 'clinical.write') || !(await documentAccess(clinic, user, o.patient_id)).view) throw deny('reviewing results');
    if (o.status !== 'released') throw wrong(o);
    await t.query('UPDATE lab_orders SET reviewed_at = now(), reviewed_by = $2, review_note = $3, updated_at = now() WHERE id = $1', [o.id, user.id, note]);
    await log(t, ctx, 'lab.reviewed', o);
    return { ok: true };
  });
}

/** POST /lab/orders/:id/share { shared }: the released result, with its report files, in or out of the patient portal. */
export async function shareOrder(ctx, id, body) {
  const { clinic, user } = ctx;
  const shared = body?.shared === true;
  return inOrder(ctx, id, async (t, o) => {
    if (!(await documentAccess(clinic, user, o.patient_id)).share) throw deny('sharing records with this patient');
    if (o.status !== 'released') throw wrong(o, 'Only released results can be shared.');
    if (shared === !!o.shared_at) return { shared };
    const set = `shared_at = CASE WHEN $2 THEN now() END, shared_by = CASE WHEN $2 THEN $3::uuid END`;
    await t.query(`UPDATE lab_orders SET ${set}, updated_at = now() WHERE id = $1`, [o.id, shared, user.id]);
    await t.query(`UPDATE patient_documents SET ${set} WHERE lab_order_id = $1 AND removed_at IS NULL`, [o.id, shared, user.id]);
    await log(t, ctx, shared ? 'lab.shared' : 'lab.unshared', o);
    if (shared) await recordShared(t, clinic, o.patient_id, 'lab', o.id);
    return { shared };
  });
}

// ---------------------------------------------------------------- report files
export async function addReport(ctx, id, file, body) {
  const { clinic, user } = ctx;
  needFull(user, 'attaching reports');
  const o = await loadOrder(clinic, user, id);
  if (o.status !== 'collected') throw wrong(o, 'Attach the report while the results are being entered.');
  return saveDocument(ctx, o.patient_id, file, { title: body?.title || `${o.number} report`, visitId: o.visit_id, labOrderId: o.id });
}
async function reportOf({ clinic, user }, id, documentId) {
  const o = await loadOrder(clinic, user, id);
  if (!seesResults(user, o)) throw missing('report');
  const d = isUuid(documentId) && (await query('SELECT * FROM patient_documents WHERE id = $1 AND lab_order_id = $2 AND removed_at IS NULL', [documentId, o.id])).rows[0];
  if (!d) throw missing('report');
  return { o, d };
}
export async function openReport(ctx, id, documentId) {
  const { o, d } = await reportOf(ctx, id, documentId);
  const buf = readDocument(d);
  await log(undefined, ctx, 'lab.report_opened', o, { title: d.title });
  return { d, buf };
}
export async function removeReport(ctx, id, documentId) {
  needFull(ctx.user, 'removing reports');
  const { o, d } = await reportOf(ctx, id, documentId);
  if (o.status !== 'collected') throw wrong(o, 'A report that was sent to be checked stays with the order.');
  await query('UPDATE patient_documents SET removed_at = now(), removed_by = $2 WHERE id = $1', [d.id, ctx.user.id]);
  await log(undefined, ctx, 'lab.report_removed', o, { title: d.title });
  return { ok: true };
}

// ---------------------------------------------------------------- dashboard and the patient portal
/** Released results of a practitioner's patients they haven't reviewed yet, for their Dashboard. */
export async function countToReview(clinic, user) {
  if (!moduleOn(clinic, 'lab') || !can(user, 'clinical.view') || !can(user, 'clinical.write')) return 0;
  return (await query(`SELECT count(*)::int AS n FROM lab_orders WHERE clinic_id = $1 AND practitioner_id = $2 AND status = 'released' AND reviewed_at IS NULL`, [clinic.id, user.id])).rows[0].n;
}

/** The lab's own Dashboard: what waits at each step, and orders released per day over 14 days. */
export async function labCounts(clinic, user) {
  const tz = clinic.timezone || 'UTC';
  const today = clinicToday(clinic);
  const { counts } = await listOrders(clinic, user, { tab: 'open' });
  const r = (await query(
    `SELECT count(*) FILTER (WHERE priority = 'urgent' AND status IN ('ordered', 'accepted', 'collected', 'entered'))::int AS urgent,
            count(*) FILTER (WHERE status = 'released' AND to_char(released_at AT TIME ZONE $2, 'YYYY-MM-DD') = $3)::int AS released_today
       FROM lab_orders WHERE clinic_id = $1`,
    [clinic.id, tz, today],
  )).rows[0];
  return { ...counts, urgent: r.urgent, releasedToday: r.released_today };
}

/** The tests ordered in a visit, for its printed report: the results of those released, only the name of the others. */
export async function visitLabs(visitId) {
  const { rows } = await query(
    `SELECT i.*, o.number, o.status FROM lab_order_items i JOIN lab_orders o ON o.id = i.order_id WHERE o.visit_id = $1 AND o.status NOT IN ('rejected', 'cancelled') ORDER BY o.created_at, i.sort`, [visitId],
  );
  return rows.map((i) => {
    const released = i.status === 'released';
    return {
      id: i.id, name: i.name, number: i.number, released, comment: released ? i.comment ?? '' : '',
      components: released ? i.components.filter((c) => i.results?.[c.key]?.value).map((c) => ({ key: c.key, name: c.name, unit: c.unit, range: rangeOf(c), value: i.results[c.key].value, flag: i.results[c.key].flag ?? null, flagLabel: FLAGS[i.results[c.key].flag] ?? null })) : [],
    };
  });
}

/** The report a patient prints of results shared with them: what the clinic's own copy shows, and nothing else. The caller has checked it is theirs. */
export async function patientReport(id) {
  const o = (await query(`${ORDER_SELECT} WHERE o.id = $1 AND o.shared_at IS NOT NULL AND o.status = 'released'`, [id])).rows[0];
  if (!o) return null;
  const [clinic, items, samples, people] = await Promise.all([
    query('SELECT * FROM clinics WHERE id = $1', [o.clinic_id]),
    query('SELECT * FROM lab_order_items WHERE order_id = $1 ORDER BY sort', [o.id]),
    query(`SELECT code, status, collected_at FROM lab_samples WHERE order_id = $1 AND status = 'collected' ORDER BY collected_at, code`, [o.id]),
    query('SELECT id, coalesce(display_name, name) AS name FROM clinic_users WHERE id = ANY($1)', [[o.entered_by, o.released_by].filter(Boolean)]),
  ]);
  const nameOf = (uid) => people.rows.find((p) => p.id === uid)?.name ?? null;
  return {
    timezone: clinic.rows[0].timezone,
    letterhead: await letterhead(clinic.rows[0], o.practitioner_id),
    order: {
      number: o.number, patient: { name: o.patient, patientNo: o.patient_no, dateOfBirth: o.dob, gender: o.gender ?? '' }, practitioner: o.practitioner,
      orderedAt: o.created_at, releasedAt: o.released_at, amendedAt: o.amended_at, enteredBy: nameOf(o.entered_by), releasedBy: nameOf(o.released_by),
    },
    items: items.rows.map((i) => ({
      id: i.id, name: i.name, sampleType: i.sample_type, version: i.version, comment: i.comment,
      components: i.components.map((c) => ({ key: c.key, name: c.name, unit: c.unit, range: rangeOf(c), value: i.results?.[c.key]?.value ?? '', flag: i.results?.[c.key]?.flag ?? null, flagLabel: FLAGS[i.results?.[c.key]?.flag] ?? null })),
    })),
    samples: samples.rows.map((s) => ({ code: s.code, status: s.status, at: s.collected_at })),
  };
}

/** Results shared with a patient, as the portal shows them. `where` limits them to the signed-in account. */
export async function portalResults(where, params) {
  const orders = (await query(
    `SELECT o.id, o.number, o.patient_id, o.released_at, o.amended_at, o.shared_at, o.clinic_id, c.timezone, c.phone AS clinic_phone, c.display_name AS clinic, p.name AS patient FROM lab_orders o
       JOIN clinics c ON c.id = o.clinic_id JOIN patients p ON p.id = o.patient_id
      WHERE o.shared_at IS NOT NULL AND o.status = 'released' AND ${where} ORDER BY o.released_at DESC LIMIT 100`,
    params,
  )).rows;
  if (!orders.length) return [];
  const items = (await query('SELECT * FROM lab_order_items WHERE order_id = ANY($1) ORDER BY sort', [orders.map((o) => o.id)])).rows;
  return orders.map((o) => ({
    id: o.id, number: o.number, patientId: o.patient_id, patient: o.patient, clinicId: o.clinic_id, clinic: o.clinic, phone: o.clinic_phone, timezone: o.timezone, releasedAt: o.released_at, correctedAt: o.amended_at,
    tests: items.filter((i) => i.order_id === o.id).map((i) => ({
      name: i.name, comment: i.comment,
      results: i.components.filter((c) => i.results?.[c.key]).map((c) => ({ name: c.name, unit: c.unit, range: rangeOf(c), value: i.results[c.key].value, flag: i.results[c.key].flag, flagLabel: FLAGS[i.results[c.key].flag] ?? null })),
    })),
  }));
}
