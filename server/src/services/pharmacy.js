// Prescriptions and dispensing. Signing a visit's note turns its prescription into a record here, which is never edited:
// the practitioner replaces it (a new one, the old kept as "replaced") or cancels it with a reason. The pharmacy hands
// medicines out from batches on the shelf: never expired ones, never more than there are, a different medicine only
// with a reason. Each hand-out moves stock (stock.js) and makes a charge to bill (charges.js).
//
// Who: pharmacy.dispense sees every prescription and dispenses; those who may read a patient's clinical record see
// that patient's prescriptions; writing and changing them needs clinical.write.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { can, deny, isUuid, likeOf, missing, moduleOn, nextNo, numberOf, perm, r2, requireModule, textOf } from '../lib/records.js';
import { ownIds } from './ownScope.js';
import { addCharge } from './charges.js';
import { letterhead } from './letters.js';
import { notify } from './notifications.js';
import { prescriptionSigned, stockWentOut } from './notifyEvents.js';
import { patientCard } from './patients.js';
import { batchJson, moveStock } from './stock.js';
import { clinicToday } from './staff.js';

const DISPENSE = { waiting: 'To dispense', partial: 'Partly dispensed', dispensed: 'Dispensed', closed: 'Not dispensed here' };
const RX_STATUS = { active: 'In force', cancelled: 'Cancelled', replaced: 'Replaced' };
export const ROUTES = ['By mouth', 'On the skin', 'In the eye', 'In the ear', 'In the nose', 'Inhaled', 'Injection', 'Under the tongue', 'Rectal', 'Vaginal'];

const dispenses = (user) => perm(user, 'pharmacy.dispense') === true;
const log = (db, { clinic, user, ip }, action, rx, meta = {}) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action, clinicId: clinic.id, targetType: 'patient', targetId: rx.patient_id, ip, meta: { number: rx.number, prescription: rx.id, ...meta } }, db);

// ---------------------------------------------------------------- writing one
const RX_TEXT = { medicine: 120, dose: 120, route: 60, frequency: 120, duration: 120, instructions: 300 };
/** The prescription rows of a note, checked. Empty rows are dropped; errors are under prescription.<row>.<field>. */
export function checkRx(list, errors, at = 'prescription') {
  const rows = (Array.isArray(list) ? list : []).map((r, i) => {
    const row = {};
    for (const [k, max] of Object.entries(RX_TEXT)) row[k] = textOf(r?.[k], max, `${at}.${i}.${k}`, errors);
    const quantity = numberOf(r?.quantity, `${at}.${i}.quantity`, errors, { min: 0.01, max: 100_000, msg: 'Enter a number' });
    // Only what was written: notes made before these fields existed keep their shape.
    for (const k of ['route', 'instructions']) if (!row[k]) delete row[k];
    if (quantity != null) row.quantity = quantity;
    if (isUuid(r?.medicineId)) row.medicineId = r.medicineId;
    const used = Object.entries(row).some(([k, v]) => k !== 'medicineId' && v);
    // Checked here, by its place on the page: empty rows above it are dropped below.
    if (used && !row.medicine) errors[`${at}.${i}.medicine`] = 'Enter the medicine';
    return used ? row : null;
  }).filter(Boolean);
  if (rows.length > 30) errors[at] = 'Up to 30 medicines';
  return rows;
}

/** Makes the record of a signed prescription. `a`: the visit's appointment. Does nothing when there is none, or it is made already. */
export async function recordPrescription(t, ctx, { a, visitId, rows, replaces = null }) {
  const { clinic, user } = ctx;
  if (!rows?.length) return null;
  if ((await t.query(`SELECT 1 FROM prescriptions WHERE visit_id = $1 AND status = 'active'`, [visitId])).rowCount) return null;
  const known = new Set((await t.query('SELECT id FROM medicines WHERE clinic_id = $1 AND id = ANY($2)', [clinic.id, rows.map((r) => r.medicineId).filter(isUuid)])).rows.map((r) => r.id));
  const pharmacy = moduleOn(clinic, 'pharmacy');
  const rx = (await t.query(
    `INSERT INTO prescriptions (clinic_id, number, patient_id, visit_id, practitioner_id, signed_by, replaces_id, dispense_status, close_reason) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [clinic.id, await nextNo(t, clinic, 'prescription', 'RX'), a.patient_id, visitId, a.practitioner_id, user.id, replaces, pharmacy ? 'waiting' : 'closed', pharmacy ? '' : 'No pharmacy in this clinic'],
  )).rows[0];
  for (const [i, r] of rows.entries()) {
    await t.query(
      `INSERT INTO prescription_items (prescription_id, medicine_id, medicine, dose, route, frequency, duration, quantity, instructions, closed, sort) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [rx.id, known.has(r.medicineId) ? r.medicineId : null, r.medicine, r.dose ?? '', r.route ?? '', r.frequency ?? '', r.duration ?? '', r.quantity ?? null, r.instructions ?? '', !pharmacy, i],
    );
  }
  await log(t, ctx, 'prescription.signed', rx, { medicines: rows.map((r) => r.medicine) });
  if (pharmacy) await prescriptionSigned(t, clinic, rx, { medicines: rows.map((r) => r.medicine), replaced: !!replaces, actorId: user.id });
  return rx;
}

/** The prescription in force of a visit, locked, or null. */
export const activeRx = async (t, visitId) => (await t.query(`SELECT * FROM prescriptions WHERE visit_id = $1 AND status = 'active' FOR UPDATE`, [visitId])).rows[0] ?? null;
const handedOut = async (t, rx) => Number((await t.query('SELECT coalesce(sum(dispensed), 0) AS n FROM prescription_items WHERE prescription_id = $1', [rx.id])).rows[0].n);

/** Takes a prescription out of force. Medicines already handed out stay on the record. */
export async function retirePrescription(t, ctx, rx, status, reason) {
  const given = await handedOut(t, rx);
  await t.query(
    `UPDATE prescriptions SET status = $2, cancel_reason = $3, cancelled_at = now(), cancelled_by = $4, dispense_status = CASE WHEN dispense_status = 'waiting' THEN 'closed' ELSE dispense_status END, updated_at = now() WHERE id = $1`,
    [rx.id, status, reason, ctx.user.id],
  );
  await log(t, ctx, `prescription.${status}`, rx, { reason });
  if (given) {
    // Whoever handed it out should know it was changed.
    const by = (await t.query('SELECT DISTINCT dispensed_by FROM dispenses WHERE prescription_id = $1', [rx.id])).rows.map((r) => r.dispensed_by);
    await notify(t, ctx.clinic.id, by, { kind: 'pharmacy', title: `${rx.number} was ${status} after medicines were handed out`, body: reason, path: `prescriptions/${rx.id}` }, ctx.user.id);
  }
}

// ---------------------------------------------------------------- reading
async function rxScope(user) {
  if (dispenses(user)) return null;
  const view = perm(user, 'clinical.view');
  if (view === 'all') return null;
  if (view === 'own') return ownIds(user);
  throw deny('prescriptions');
}
const RX_SELECT = `SELECT x.*, p.name AS patient, p.patient_no, to_char(p.date_of_birth, 'YYYY-MM-DD') AS dob, v.appointment_id, coalesce(d.display_name, d.name) AS practitioner
  FROM prescriptions x JOIN patients p ON p.id = x.patient_id LEFT JOIN visits v ON v.id = x.visit_id LEFT JOIN clinic_users d ON d.id = x.practitioner_id`;
const TABS = { waiting: ['waiting', 'partial'], done: ['dispensed', 'closed'], all: ['waiting', 'partial', 'dispensed', 'closed'] };
const headJson = (x) => ({
  id: x.id, number: x.number, status: x.status, statusLabel: RX_STATUS[x.status], dispenseStatus: x.dispense_status, dispenseLabel: DISPENSE[x.dispense_status], closeReason: x.close_reason,
  signedAt: x.signed_at, patient: { id: x.patient_id, name: x.patient, patientNo: x.patient_no, dateOfBirth: x.dob }, practitioner: x.practitioner, appointmentId: x.appointment_id, cancelReason: x.cancel_reason,
});

/** GET /prescriptions?tab=&q=&patient=. */
export async function listPrescriptions(clinic, user, q = {}) {
  const scope = await rxScope(user);
  const patient = isUuid(q.patient) ? q.patient : null;
  const tab = patient ? 'all' : Object.hasOwn(TABS, q.tab) ? q.tab : 'waiting';
  const params = [clinic.id, scope];
  const where = ['x.clinic_id = $1', '($2::uuid[] IS NULL OR x.practitioner_id = ANY($2))'];
  if (patient) { params.push(patient); where.push(`x.patient_id = $${params.length}`); }
  const s = String(q.q ?? '').trim().slice(0, 80);
  if (s) { params.push(likeOf(s)); const n = `$${params.length}`; where.push(`(x.number ILIKE ${n} OR p.name ILIKE ${n} OR p.patient_no ILIKE ${n})`); }
  const live = tab === 'waiting' ? `AND x.status = 'active'` : '';
  const [list, counts] = await Promise.all([
    query(`${RX_SELECT} WHERE ${where.join(' AND ')} AND x.dispense_status = ANY($${params.length + 1}) ${live} ORDER BY x.signed_at ${tab === 'waiting' ? '' : 'DESC'} LIMIT 200`, [...params, TABS[tab]]),
    query(`SELECT count(*) FILTER (WHERE x.status = 'active' AND x.dispense_status IN ('waiting', 'partial'))::int AS waiting, count(*) FILTER (WHERE x.dispense_status IN ('dispensed', 'closed'))::int AS done, count(*)::int AS all
             FROM prescriptions x JOIN patients p ON p.id = x.patient_id WHERE ${where.join(' AND ')}`, params),
  ]);
  const ids = list.rows.map((r) => r.id);
  const items = ids.length ? (await query('SELECT prescription_id, medicine, dose, frequency, duration FROM prescription_items WHERE prescription_id = ANY($1) ORDER BY sort', [ids])).rows : [];
  return {
    tab, counts: counts.rows[0], canDispense: dispenses(user) && moduleOn(clinic, 'pharmacy'),
    prescriptions: list.rows.map((x) => ({ ...headJson(x), items: items.filter((i) => i.prescription_id === x.id).map((i) => ({ medicine: i.medicine, line: [i.dose, i.frequency, i.duration].filter(Boolean).join(' · ') })) })),
  };
}

async function loadRx(clinic, user, id, db = { query }, lock = false) {
  const scope = await rxScope(user);
  if (lock && isUuid(id)) await db.query('SELECT 1 FROM prescriptions WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id]);
  const x = isUuid(id) && (await db.query(`${RX_SELECT} WHERE x.id = $1 AND x.clinic_id = $2`, [id, clinic.id])).rows[0];
  if (!x || (scope && !scope.includes(x.practitioner_id))) throw missing('prescription');
  return x;
}

/** GET /prescriptions/:id: with the patient's allergies, and for the pharmacy the batches that can be handed out. */
export async function getPrescription(ctx, id) {
  const { clinic, user } = ctx;
  const x = await loadRx(clinic, user, id);
  const today = clinicToday(clinic);
  const give = dispenses(user) && moduleOn(clinic, 'pharmacy') && x.status === 'active' && ['waiting', 'partial'].includes(x.dispense_status);
  const [items, outs, patient] = await Promise.all([
    query('SELECT i.*, m.name AS listed, m.generic_name, m.unit FROM prescription_items i LEFT JOIN medicines m ON m.id = i.medicine_id WHERE i.prescription_id = $1 ORDER BY i.sort', [x.id]),
    query(
      `SELECT di.*, d.dispensed_at, d.note, coalesce(u.display_name, u.name) AS by_name, m.name, m.unit, b.batch_no, b.expires_on FROM dispense_items di JOIN dispenses d ON d.id = di.dispense_id
         JOIN medicines m ON m.id = di.medicine_id JOIN stock_batches b ON b.id = di.batch_id LEFT JOIN clinic_users u ON u.id = d.dispensed_by WHERE d.prescription_id = $1 ORDER BY d.dispensed_at, m.name`,
      [x.id],
    ),
    patientCard(clinic, x.patient_id),
  ]);
  // A medicine typed by hand is matched to the list by its exact name.
  const names = items.rows.filter((i) => !i.medicine_id).map((i) => i.medicine.toLowerCase());
  const byName = give && names.length ? (await query('SELECT id, name, generic_name AS "genericName", unit FROM medicines WHERE clinic_id = $1 AND is_active AND lower(name) = ANY($2)', [clinic.id, names])).rows : [];
  const chosen = (i) => (i.medicine_id ? { id: i.medicine_id, name: i.listed, genericName: i.generic_name, unit: i.unit } : byName.find((m) => m.name.toLowerCase() === i.medicine.toLowerCase()) ?? null);
  const batches = give ? await batchesOf(clinic, items.rows.map((i) => chosen(i)?.id).filter(Boolean), today) : [];
  await log(undefined, ctx, 'prescription.viewed', x);
  return {
    prescription: { ...headJson(x), patient: { ...headJson(x).patient, age: patient.age, alerts: patient.alerts, gender: patient.gender } },
    letterhead: await letterhead(clinic, x.practitioner_id),
    items: items.rows.map((i) => {
      const m = chosen(i);
      return {
        id: i.id, medicine: i.medicine, dose: i.dose, route: i.route, frequency: i.frequency, duration: i.duration, instructions: i.instructions, quantity: i.quantity == null ? null : Number(i.quantity),
        dispensed: Number(i.dispensed), closed: i.closed, listed: m, batches: m ? batches.filter((b) => b.medicineId === m.id) : [],
      };
    }),
    dispensed: outs.rows.map((o) => ({ id: o.id, itemId: o.prescription_item_id, at: o.dispensed_at, by: o.by_name, name: o.name, unit: o.unit, batchNo: o.batch_no, qty: Number(o.qty), returned: Number(o.returned), substituteReason: o.substitute_reason, note: o.note })),
    can: { dispense: give, close: give, takeBack: dispenses(user) && moduleOn(clinic, 'pharmacy'), cancel: can(user, 'clinical.write') && x.status === 'active' && (x.practitioner_id === user.id || x.signed_by === user.id || perm(user, 'appointments.manage') === 'all') },
  };
}
/** What can be handed out of these medicines: in stock and not expired, the first to expire first. */
export async function batchesOf(clinic, medicineIds, today = clinicToday(clinic)) {
  if (!medicineIds.length) return [];
  return (await query(
    `SELECT * FROM stock_batches WHERE clinic_id = $1 AND medicine_id = ANY($2) AND qty > 0 AND (expires_on IS NULL OR expires_on >= $3::date) ORDER BY expires_on NULLS LAST, created_at`,
    [clinic.id, medicineIds, today],
  )).rows.map((b) => ({ ...batchJson(b, today), medicineId: b.medicine_id }));
}
/** GET /medicines/:id/batches, when another medicine is chosen while dispensing. */
export async function batchesFor(clinic, user, id) {
  requireModule(clinic, 'pharmacy');
  if (!dispenses(user)) throw deny('dispensing');
  return { batches: await batchesOf(clinic, [id]) };
}

// ---------------------------------------------------------------- dispensing
/**
 * POST /prescriptions/:id/dispense { lines: [{ itemId, batchId, qty, substituteReason }], finish: [itemId], note }.
 * A line is complete when its quantity has been handed out, or when it is in `finish`. When something stays open, or is
 * finished short, the note says why.
 */
export async function dispense(ctx, id, body) {
  const { clinic, user } = ctx;
  requireModule(clinic, 'pharmacy');
  if (!dispenses(user)) throw deny('dispensing');
  const errors = {};
  const note = textOf(body?.note, 300, 'note', errors);
  const today = clinicToday(clinic);
  return tx(async (t) => {
    const x = await loadRx(clinic, user, id, t, true);
    if (x.status !== 'active') throw new HttpError(409, 'WRONG_STATUS', `This prescription was ${RX_STATUS[x.status].toLowerCase()}. Don’t hand it out.`);
    if (!['waiting', 'partial'].includes(x.dispense_status)) throw new HttpError(409, 'WRONG_STATUS', 'This prescription was dispensed already. Refresh the page.');
    const items = new Map((await t.query('SELECT * FROM prescription_items WHERE prescription_id = $1', [x.id])).rows.map((r) => [r.id, r]));
    const lines = [];
    for (const [i, l] of (Array.isArray(body?.lines) ? body.lines : []).slice(0, 60).entries()) {
      const at = `lines.${i}`;
      const item = items.get(l?.itemId);
      if (!item || item.closed) { errors[`${at}.itemId`] = 'This medicine isn’t open any more'; continue; }
      const b = isUuid(l?.batchId) && (await t.query('SELECT b.*, m.name, m.price, m.tax_rate_id FROM stock_batches b JOIN medicines m ON m.id = b.medicine_id WHERE b.id = $1 AND b.clinic_id = $2', [l.batchId, clinic.id])).rows[0];
      if (!b) { errors[`${at}.batchId`] = 'Choose a batch'; continue; }
      if (b.expires_on && b.expires_on < today) errors[`${at}.batchId`] = 'This batch has expired';
      const qty = numberOf(l?.qty, `${at}.qty`, errors, { min: 0.01, empty: undefined, msg: 'Enter how many' });
      if (qty != null && qty > Number(b.qty)) errors[`${at}.qty`] = `Only ${Number(b.qty)} left in this batch`;
      const already = Number(item.dispensed) + lines.filter((y) => y.item.id === item.id).reduce((s, y) => s + y.qty, 0);
      if (qty != null && item.quantity != null && r2(already + qty) > Number(item.quantity)) errors[`${at}.qty`] = `${r2(Number(item.quantity) - already)} still to hand out`;
      const other = item.medicine_id ? item.medicine_id !== b.medicine_id : item.medicine.toLowerCase() !== b.name.toLowerCase();
      const why = textOf(l?.substituteReason, 200, `${at}.substituteReason`, errors, other ? 'Say why a different medicine is given' : null);
      lines.push({ item, b, qty, why: other ? why : '' });
    }
    const finish = new Set((Array.isArray(body?.finish) ? body.finish : []).filter((k) => items.has(k)));
    if (!lines.length && !finish.size && !Object.keys(errors).length) errors.lines = 'Enter what you hand out';
    if (Object.keys(errors).length) throw validationError(errors);

    if (lines.length) {
      const d = (await t.query('INSERT INTO dispenses (clinic_id, prescription_id, note, dispensed_by) VALUES ($1, $2, $3, $4) RETURNING id', [clinic.id, x.id, note, user.id])).rows[0];
      // Batches are locked in one order, so two people dispensing at once can't block each other.
      for (const l of [...lines].sort((a, b) => a.b.id.localeCompare(b.b.id))) {
        await moveStock(t, clinic, l.b.id, -l.qty, { kind: 'dispensed', refKind: 'prescription', refId: x.id, refLabel: x.number, by: user.id });
        const di = (await t.query(
          'INSERT INTO dispense_items (dispense_id, prescription_item_id, medicine_id, batch_id, qty, substitute_reason) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [d.id, l.item.id, l.b.medicine_id, l.b.id, l.qty, l.why],
        )).rows[0];
        await t.query('UPDATE prescription_items SET dispensed = dispensed + $2 WHERE id = $1', [l.item.id, l.qty]);
        await addCharge(t, clinic, { patientId: x.patient_id, visitId: x.visit_id, kind: 'pharmacy', sourceId: di.id, name: `${l.b.name} × ${l.qty}`, amount: r2(Number(l.b.price ?? 0) * l.qty), taxRateId: l.b.tax_rate_id, by: user.id });
      }
    }
    for (const id of new Set(lines.map((l) => l.b.medicine_id))) await stockWentOut(t, clinic, id, r2(lines.filter((l) => l.b.medicine_id === id).reduce((s, l) => s + l.qty, 0)));
    await t.query('UPDATE prescription_items SET closed = true WHERE prescription_id = $1 AND (id = ANY($2) OR (quantity IS NOT NULL AND dispensed >= quantity))', [x.id, [...finish]]);
    const after = (await t.query('SELECT * FROM prescription_items WHERE prescription_id = $1', [x.id])).rows;
    const open = after.filter((i) => !i.closed);
    const short = after.filter((i) => finish.has(i.id) && (Number(i.dispensed) === 0 || (i.quantity != null && Number(i.dispensed) < Number(i.quantity))));
    if ((open.length || short.length) && !note) throw validationError({ note: 'Not everything is handed out: say why' });
    const status = open.length ? 'partial' : after.some((i) => Number(i.dispensed) > 0) ? 'dispensed' : 'closed';
    await t.query('UPDATE prescriptions SET dispense_status = $2, close_reason = $3, updated_at = now() WHERE id = $1', [x.id, status, status === 'closed' ? note : '']);
    await log(t, ctx, 'prescription.dispensed', x, { medicines: lines.map((l) => `${l.b.name} × ${l.qty} (batch ${l.b.batch_no})`), ...(note ? { note } : {}), result: DISPENSE[status] });
    const swapped = lines.filter((l) => l.why);
    if (swapped.length) await notify(t, clinic.id, [x.practitioner_id], { kind: 'pharmacy', title: `Different medicine given to ${x.patient}`, body: swapped.map((l) => `${l.item.medicine} → ${l.b.name}: ${l.why}`).join('; '), path: `prescriptions/${x.id}` }, user.id);
    return { status, statusLabel: DISPENSE[status] };
  });
}

/** POST /prescriptions/:id/close { reason }: the patient gets it elsewhere, or doesn't need it. */
export async function closePrescription(ctx, id, body) {
  const { clinic, user } = ctx;
  requireModule(clinic, 'pharmacy');
  if (!dispenses(user)) throw deny('dispensing');
  const errors = {};
  const reason = textOf(body?.reason, 200, 'reason', errors, 'Say why it isn’t dispensed here');
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    const x = await loadRx(clinic, user, id, t, true);
    if (x.status !== 'active' || !['waiting', 'partial'].includes(x.dispense_status)) throw new HttpError(409, 'WRONG_STATUS', 'This prescription isn’t waiting any more. Refresh the page.');
    await t.query('UPDATE prescription_items SET closed = true WHERE prescription_id = $1', [x.id]);
    await t.query('UPDATE prescriptions SET dispense_status = $2, close_reason = $3, updated_at = now() WHERE id = $1', [x.id, (await handedOut(t, x)) ? 'dispensed' : 'closed', reason]);
    await log(t, ctx, 'prescription.closed', x, { reason });
    return { ok: true };
  });
}

/**
 * POST /prescriptions/:id/take-back { dispenseItemId, qty, reason, restock }: medicine given back. Unopened stock goes
 * back on the shelf; the rest is only recorded. A charge not billed yet shrinks; a billed one is refunded at the desk.
 */
export async function takeBack(ctx, id, body) {
  const { clinic, user } = ctx;
  requireModule(clinic, 'pharmacy');
  if (!dispenses(user)) throw deny('dispensing');
  const errors = {};
  const reason = textOf(body?.reason, 200, 'reason', errors, 'Say why it comes back');
  const qty = numberOf(body?.qty, 'qty', errors, { min: 0.01, empty: undefined, msg: 'Enter how many' });
  if (Object.keys(errors).length) throw validationError(errors);
  return tx(async (t) => {
    const x = await loadRx(clinic, user, id, t, true);
    const d = isUuid(body?.dispenseItemId) && (await t.query(
      'SELECT di.*, m.name, m.price FROM dispense_items di JOIN dispenses o ON o.id = di.dispense_id JOIN medicines m ON m.id = di.medicine_id WHERE di.id = $1 AND o.prescription_id = $2 FOR UPDATE OF di',
      [body.dispenseItemId, x.id],
    )).rows[0];
    if (!d) throw missing('medicine');
    const out = r2(Number(d.qty) - Number(d.returned));
    if (qty > out) throw validationError({ qty: out ? `Only ${out} still out` : 'All of it came back already' });
    await t.query('UPDATE dispense_items SET returned = returned + $2 WHERE id = $1', [d.id, qty]);
    if (body?.restock === true) await moveStock(t, clinic, d.batch_id, qty, { kind: 'returned', reason, refKind: 'prescription', refId: x.id, refLabel: x.number, by: user.id });
    const charge = (await t.query(`SELECT * FROM patient_charges WHERE kind = 'pharmacy' AND source_id = $1 FOR UPDATE`, [d.id])).rows[0];
    if (charge && !charge.invoice_item_id) {
      const left = r2(out - qty);
      if (left) await t.query('UPDATE patient_charges SET name = $2, amount = $3 WHERE id = $1', [charge.id, `${d.name} × ${left}`, r2((Number(charge.amount) / out) * left)]);
      else await t.query('DELETE FROM patient_charges WHERE id = $1', [charge.id]);
    }
    await log(t, ctx, 'prescription.returned', x, { medicine: d.name, qty, reason, restocked: body?.restock === true });
    return { ok: true, billed: !!charge?.invoice_item_id };
  });
}

/** POST /prescriptions/:id/cancel { reason }: by its practitioner. */
export async function cancelPrescription(ctx, id, body) {
  const errors = {};
  const reason = textOf(body?.reason, 200, 'reason', errors, 'Say why it is cancelled');
  if (Object.keys(errors).length) throw validationError(errors);
  const full = await getPrescriptionAccess(ctx, id);
  if (!full) throw deny('cancelling this prescription');
  return tx(async (t) => {
    const x = await loadRx(ctx.clinic, ctx.user, id, t, true);
    if (x.status !== 'active') throw new HttpError(409, 'WRONG_STATUS', 'This prescription isn’t in force any more.');
    await retirePrescription(t, ctx, x, 'cancelled', reason);
    return { ok: true };
  });
}
async function getPrescriptionAccess({ clinic, user }, id) {
  const x = await loadRx(clinic, user, id);
  return can(user, 'clinical.write') && (x.practitioner_id === user.id || x.signed_by === user.id || perm(user, 'appointments.manage') === 'all');
}

/** The pharmacy's own Dashboard. */
export async function pharmacyCounts(clinic) {
  const today = clinicToday(clinic);
  const tz = clinic.timezone || 'UTC';
  const [rx, meds, po] = await Promise.all([
    query(
      `SELECT count(*) FILTER (WHERE status = 'active' AND dispense_status = 'waiting')::int AS waiting, count(*) FILTER (WHERE status = 'active' AND dispense_status = 'partial')::int AS partial,
              (SELECT count(DISTINCT d.prescription_id)::int FROM dispenses d WHERE d.clinic_id = $1 AND to_char(d.dispensed_at AT TIME ZONE $2, 'YYYY-MM-DD') = $3) AS today
         FROM prescriptions WHERE clinic_id = $1`,
      [clinic.id, tz, today],
    ),
    query(
      `SELECT count(*) FILTER (WHERE m.reorder_level > 0 AND coalesce(s.q, 0) <= m.reorder_level)::int AS low, count(*) FILTER (WHERE coalesce(s.soon, 0) > 0)::int AS expiring, count(*) FILTER (WHERE coalesce(s.gone, 0) > 0)::int AS expired
         FROM medicines m LEFT JOIN LATERAL (SELECT sum(qty) FILTER (WHERE expires_on IS NULL OR expires_on >= $2::date) AS q, sum(qty) FILTER (WHERE expires_on >= $2::date AND expires_on < $2::date + 60) AS soon,
                sum(qty) FILTER (WHERE expires_on < $2::date) AS gone FROM stock_batches b WHERE b.medicine_id = m.id AND b.qty > 0) s ON true
        WHERE m.clinic_id = $1 AND m.is_active`,
      [clinic.id, today],
    ),
    query(`SELECT count(*) FILTER (WHERE status = 'submitted')::int AS submitted, count(*) FILTER (WHERE status IN ('approved', 'part_received'))::int AS incoming FROM purchase_orders WHERE clinic_id = $1`, [clinic.id]),
  ]);
  return { ...rx.rows[0], ...meds.rows[0], ...po.rows[0] };
}
