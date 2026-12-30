// P09 Bills & records in the patient portal: the account's bills (for everyone on it), paying what is owed through
// the same hosted checkout as deposits, receipts, treatment plans waiting for the patient to accept, and the signed
// forms on file. Only a verified gateway event marks a bill paid (settleBalance, called from paymentEvent).
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { patientReport, portalResults } from './lab.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { localParts } from '../lib/zonedTime.js';
import { readDocument } from '../lib/documentStore.js';
import { dueOf, PAYMENT_STATE, paymentStateOf } from './billing.js';
import { onlinePaymentsOn } from './clinicPayments.js';
import { myQuestions } from './questions.js';
import { invoicingOf, nextNumber } from './taxInvoices.js';
import { sendChosen } from './messages.js';
import { signedFormJson } from './clinicForms.js';
import { letterhead } from './letters.js';
import { paymentReceived } from './notifyEvents.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const dayOf = (at, tz) => (at ? localParts(at, tz || 'UTC').date : null);
const PROVIDER = 'test'; // see booking.js: only the test provider exists so far
const CHANGED = 'Your bill changed while you were paying. The full amount is being refunded.';

/** A visit the patient may read: signed, shared by the clinic, and not a restricted note. */
const SHARED_VISIT = 'v.share_summary AND NOT v.restricted AND v.signed_at IS NOT NULL';

/** The people on the account (self first), and which of them to show. */
async function peopleOf(account, patient) {
  const ppl = (await query(
    `SELECT id, name, relation FROM patients WHERE account_id = $1 AND removed_at IS NULL ORDER BY relation <> 'self', created_at`,
    [account.id],
  )).rows;
  const ids = isUuid(patient) && ppl.some((p) => p.id === patient) ? [patient] : ppl.map((p) => p.id);
  return { ppl, ids };
}

const BILL_SELECT = `
  SELECT i.*, c.display_name AS clinic, c.slug, c.currency, c.timezone, c.settings AS clinic_settings, c.phone AS clinic_phone, p.name AS patient,
         (SELECT string_agg(it.name || CASE WHEN it.qty <> 1 THEN ' ×' || trim(to_char(it.qty, 'FM999990.##')) ELSE '' END, ', ' ORDER BY it.sort)
            FROM invoice_items it WHERE it.invoice_id = i.id) AS items
    FROM invoices i JOIN clinics c ON c.id = i.clinic_id JOIN patients p ON p.id = i.patient_id`;

/** Open bills at one clinic for these people, locked when a transaction is passed. */
async function openBills(db, clinicId, ids, lock = false) {
  return (await db.query(
    `SELECT * FROM invoices WHERE clinic_id = $1 AND patient_id = ANY($2) AND status = 'issued' ORDER BY issued_at${lock ? ' FOR UPDATE' : ''}`,
    [clinicId, ids],
  )).rows.filter((i) => dueOf(i) > 0.005);
}

/** GET /portal/bills?patient=…: balance due per clinic, bills, plans waiting, signed forms. */
export async function bills(account, q = {}) {
  const { ppl, ids } = await peopleOf(account, q.patient);
  if (!ids.length) return { people: [], balances: [], bills: [], plans: [], records: [] };
  const [inv, rec, pending, plans, forms, docs, visits, labs, letters, places] = await Promise.all([
    query(`${BILL_SELECT} WHERE i.patient_id = ANY($1) AND i.status IN ('issued', 'cancelled') ORDER BY i.issued_at DESC LIMIT 200`, [ids]),
    query(
      `SELECT r.id, r.invoice_id, r.number, r.total, r.created_at FROM receipts r JOIN invoices i ON i.id = r.invoice_id
        WHERE i.patient_id = ANY($1) ORDER BY r.created_at`,
      [ids],
    ),
    query(`SELECT clinic_id, allocations FROM patient_payments WHERE account_id = $1 AND kind = 'balance' AND status = 'pending'`, [account.id]),
    query(
      `SELECT tp.id, tp.title, tp.version, tp.created_at, c.display_name AS clinic, c.currency, c.phone AS clinic_phone, p.name AS patient,
              (SELECT count(DISTINCT stage) FROM treatment_plan_items WHERE plan_id = tp.id AND status <> 'cancelled') AS stages,
              (SELECT coalesce(sum(price), 0) FROM treatment_plan_items WHERE plan_id = tp.id AND status <> 'cancelled') AS estimate
         FROM treatment_plans tp JOIN clinics c ON c.id = tp.clinic_id JOIN patients p ON p.id = tp.patient_id
        WHERE tp.patient_id = ANY($1) AND tp.status = 'proposed' ORDER BY tp.created_at DESC`,
      [ids],
    ),
    query(
      `SELECT r.id, r.title, r.kind, r.signed_at, c.display_name AS clinic, c.timezone, p.name AS patient
         FROM patient_form_responses r JOIN clinics c ON c.id = r.clinic_id JOIN patients p ON p.id = r.patient_id
        WHERE r.patient_id = ANY($1) ORDER BY r.signed_at DESC LIMIT 50`,
      [ids],
    ),
    // What the clinic chose to share: documents, and summaries of signed visits.
    query(
      `SELECT d.id, d.title, d.shared_at, d.from_patient, c.display_name AS clinic, c.timezone, p.name AS patient
         FROM patient_documents d JOIN clinics c ON c.id = d.clinic_id JOIN patients p ON p.id = d.patient_id
        WHERE d.patient_id = ANY($1) AND d.shared_at IS NOT NULL AND d.removed_at IS NULL AND d.lab_order_id IS NULL ORDER BY d.shared_at DESC LIMIT 50`,
      [ids],
    ),
    query(
      `SELECT v.id, a.starts_at, coalesce(a.service_label, s.name) AS service, c.display_name AS clinic, c.timezone, p.name AS patient
         FROM visits v JOIN appointments a ON a.id = v.appointment_id JOIN clinic_services s ON s.id = a.service_id
         JOIN clinics c ON c.id = v.clinic_id JOIN patients p ON p.id = v.patient_id
        WHERE v.patient_id = ANY($1) AND ${SHARED_VISIT} ORDER BY a.starts_at DESC LIMIT 50`,
      [ids],
    ),
    portalResults('o.patient_id = ANY($1)', [ids]),
    query(
      `SELECT l.id, l.title, l.created_at, c.display_name AS clinic, c.timezone, p.name AS patient
         FROM patient_letters l JOIN clinics c ON c.id = l.clinic_id JOIN patients p ON p.id = l.patient_id
        WHERE l.patient_id = ANY($1) AND l.shared_at IS NOT NULL AND l.withdrawn_at IS NULL ORDER BY l.created_at DESC LIMIT 50`,
      [ids],
    ),
    // Where the patient can send a report to: the clinics they (or the person shown) are a patient of.
    query(
      `SELECT c.slug, c.display_name AS clinic, p.id AS patient_id, p.name AS patient FROM clinic_patients cp JOIN clinics c ON c.id = cp.clinic_id JOIN patients p ON p.id = cp.patient_id
        WHERE cp.patient_id = ANY($1) AND c.status = 'active' ORDER BY p.relation <> 'self', p.created_at, c.display_name`,
      [ids],
    ),
  ]);
  const pendingInvoices = new Set(pending.rows.flatMap((p) => (p.allocations ?? []).map((a) => a.invoiceId)));
  const list = inv.rows.map((i) => {
    const due = Math.max(0, dueOf(i));
    return {
      id: i.id, number: i.number, date: dayOf(i.issued_at, i.timezone), clinic: i.clinic, clinicSlug: i.slug, patient: i.patient, items: i.items ?? '',
      currency: i.currency, total: Number(i.total), due, state: i.status === 'cancelled' ? 'cancelled' : i.payment_state, stateLabel: i.status === 'cancelled' ? 'Cancelled' : PAYMENT_STATE[i.payment_state] ?? i.payment_state,
      paying: pendingInvoices.has(i.id),
      receipts: rec.rows.filter((r) => r.invoice_id === i.id).map((r) => ({ id: r.id, number: r.number, amount: Number(r.total), date: dayOf(r.created_at, i.timezone) })),
    };
  });
  // Balance due, per clinic (one checkout pays one clinic).
  const byClinic = new Map();
  for (const i of inv.rows) {
    const due = dueOf(i);
    if (due <= 0.005) continue;
    const b = byClinic.get(i.clinic_id) ?? {
      clinic: i.clinic, slug: i.slug, currency: i.currency, phone: i.clinic_phone, due: 0, count: 0, oldest: null,
      canPayOnline: onlinePaymentsOn({ settings: i.clinic_settings }), pending: false,
    };
    b.due = r2(b.due + due);
    b.count += 1;
    const d = dayOf(i.issued_at, i.timezone);
    if (!b.oldest || d < b.oldest) b.oldest = d;
    if (pendingInvoices.has(i.id)) b.pending = true;
    byClinic.set(i.clinic_id, b);
  }
  return {
    people: ppl.length > 1 ? ppl.map((p) => ({ id: p.id, name: p.name, self: p.relation === 'self' })) : [],
    balances: [...byClinic.values()],
    bills: list,
    plans: plans.rows.map((p) => ({
      id: p.id, title: p.title, clinic: p.clinic, patient: p.patient, phone: p.clinic_phone, currency: p.currency, stages: Number(p.stages), estimate: Number(p.estimate),
    })),
    records: [
      ...forms.rows.map((f) => ({ id: f.id, type: 'form', title: f.title, kind: f.kind, date: dayOf(f.signed_at, f.timezone), clinic: f.clinic, patient: f.patient })),
      ...letters.rows.map((l) => ({ id: l.id, type: 'letter', title: l.title, date: dayOf(l.created_at, l.timezone), clinic: l.clinic, patient: l.patient })),
      ...docs.rows.map((d) => ({ id: d.id, type: 'document', ...(d.from_patient ? { mine: true } : {}), title: d.title, date: dayOf(d.shared_at, d.timezone), clinic: d.clinic, patient: d.patient })),
      ...visits.rows.map((v) => ({ id: v.id, type: 'visit', title: `Visit summary: ${v.service}`, date: dayOf(v.starts_at, v.timezone), clinic: v.clinic, patient: v.patient })),
      ...labs.map((o) => ({ id: o.id, type: 'lab', title: `Results: ${o.tests.map((x) => x.name).join(', ')}`, date: dayOf(o.releasedAt, o.timezone), clinic: o.clinic, patient: o.patient })),
    ].sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0)),
    sendTo: places.rows.map((p) => ({ slug: p.slug, clinic: p.clinic, patientId: p.patient_id, patient: p.patient })),
    maxMb: config.documentMaxMb,
  };
}

/** "Pay ₹X online": one hosted checkout for everything owed at that clinic (for the people shown). */
export async function payBalance(account, body = {}) {
  const slug = String(body.clinic ?? '');
  const clinic = (await query('SELECT * FROM clinics WHERE slug = $1', [slug])).rows[0];
  if (!clinic) throw validationError({ clinic: 'Choose the clinic to pay' });
  if (!onlinePaymentsOn(clinic)) throw new HttpError(409, 'NO_ONLINE_PAYMENTS', 'The clinic isn’t taking payments online right now. Pay at the clinic.');
  const { ids } = await peopleOf(account, body.patient);
  return tx(async (t) => {
    const open = await openBills(t, clinic.id, ids, true);
    if (!open.length) throw new HttpError(409, 'NOTHING_DUE', 'There is nothing to pay at this clinic.');
    const busy = (await t.query(
      `SELECT 1 FROM patient_payments WHERE account_id = $1 AND clinic_id = $2 AND kind = 'balance' AND status = 'pending' LIMIT 1`,
      [account.id, clinic.id],
    )).rows[0];
    if (busy) throw new HttpError(409, 'PAYMENT_PENDING', 'Your bank is still confirming your last payment. Try again once it’s done.');
    const allocations = open.map((i) => ({ invoiceId: i.id, amount: dueOf(i) }));
    const amount = r2(allocations.reduce((s, a) => s + a.amount, 0));
    const p = (await t.query(
      `INSERT INTO patient_payments (clinic_id, account_id, kind, amount, currency, provider, allocations) VALUES ($1, $2, 'balance', $3, $4, $5, $6) RETURNING id`,
      [clinic.id, account.id, amount, clinic.currency, PROVIDER, JSON.stringify(allocations)],
    )).rows[0];
    return { url: `/pay/test/${p.id}`, amount };
  });
}

/**
 * The gateway's verified event for a balance payment, inside paymentEvent's transaction. Paid: each bill gets a
 * receipt and an online payment. If a bill changed meanwhile (paid at the desk, refunded), the whole amount goes back.
 */
export async function settleBalance(t, p, outcome, providerRef) {
  if (outcome === 'failed' || outcome === 'pending') {
    await t.query(`UPDATE patient_payments SET status = $2, provider_ref = coalesce($3, provider_ref), updated_at = now() WHERE id = $1`, [p.id, outcome, providerRef]);
    return { status: outcome };
  }
  const clinic = (await t.query('SELECT * FROM clinics WHERE id = $1', [p.clinic_id])).rows[0];
  const allocations = p.allocations ?? [];
  const invoices = (await t.query(
    `SELECT * FROM invoices WHERE id = ANY($1) AND clinic_id = $2 ORDER BY issued_at FOR UPDATE`,
    [allocations.map((a) => a.invoiceId), clinic.id],
  )).rows;
  const fits = allocations.length > 0 && allocations.every((a) => {
    const inv = invoices.find((i) => i.id === a.invoiceId);
    return inv && inv.status === 'issued' && dueOf(inv) + 0.005 >= Number(a.amount);
  });
  if (!fits) {
    await t.query(
      `UPDATE patient_payments SET status = 'refunded', paid_at = now(), refunded_at = now(), refund_reason = $2, provider_ref = coalesce($3, provider_ref), updated_at = now() WHERE id = $1`,
      [p.id, CHANGED, providerRef],
    );
    return { status: 'refunded' };
  }
  const numbers = [];
  const receipts = [];
  for (const a of allocations) {
    const inv = invoices.find((i) => i.id === a.invoiceId);
    const amount = r2(a.amount);
    const paid = r2(Number(inv.paid) + amount);
    const receipt = (await t.query(
      'INSERT INTO receipts (clinic_id, invoice_id, number, total, balance) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [clinic.id, inv.id, await nextNumber(t, clinic, 'receipt'), amount, Math.max(0, dueOf({ ...inv, paid }))],
    )).rows[0];
    numbers.push(receipt.number);
    receipts.push({ number: receipt.number, invoice: inv.number, amount, balance: Number(receipt.balance) });
    await t.query(
      `INSERT INTO invoice_payments (clinic_id, invoice_id, receipt_id, patient_payment_id, method, amount, reference, state, collected_at)
       VALUES ($1, $2, $3, $4, 'online', $5, $6, 'gateway_verified', $7)`,
      [clinic.id, inv.id, receipt.id, p.id, amount, providerRef ?? '', receipt.created_at],
    );
    await t.query('UPDATE invoices SET paid = $2, payment_state = $3, updated_at = now() WHERE id = $1', [inv.id, paid, paymentStateOf({ ...inv, paid })]);
  }
  await t.query(
    `UPDATE patient_payments SET status = 'paid', paid_at = now(), receipt_no = $2, provider_ref = coalesce($3, provider_ref), updated_at = now() WHERE id = $1`,
    [p.id, numbers[0], providerRef],
  );
  await audit({
    actorType: 'system', action: 'payment.online', clinicId: clinic.id, targetType: 'invoice', targetId: allocations[0].invoiceId,
    meta: { amount: Number(p.amount), invoices: invoices.map((i) => i.number), receipts: numbers },
  }, t);
  for (const [i, r] of receipts.entries()) {
    await paymentReceived(t, clinic, { invoiceId: allocations[i].invoiceId, patientId: invoices[0].patient_id, amount: r.amount, receipt: r.number, forWhat: r.invoice, online: true });
  }
  return { status: 'paid', receipts: { clinic, patientId: invoices[0].patient_id, list: receipts } };
}

/** After an online balance payment: the patient gets each receipt by email, or by SMS when there is no email. Never throws. */
export async function sendBalanceReceipts({ clinic, patientId, list }) {
  const cur = clinic.currency || 'INR';
  for (const r of list) {
    const vars = {
      receipt_number: r.number, invoice_number: r.invoice, amount: `${cur} ${r.amount.toFixed(2)}`,
      amount_due: r.balance > 0 ? `Balance due: ${cur} ${r.balance.toFixed(2)}.` : 'Paid in full. Thank you.',
    };
    for (const channel of ['email', 'sms']) {
      try {
        await sendChosen(clinic, 'receipt', { patientId, channel, vars, sentBy: null });
        break;
      } catch {
        // No address on this channel (or the send failed): try the next one.
      }
    }
  }
}

/** GET /portal/receipts/:id: a receipt (desk or online) for one of the account's bills, to print or save as PDF. */
export async function portalReceipt(account, id) {
  const r = isUuid(id) && (await query(
    `SELECT r.*, i.number AS invoice_no, i.total AS invoice_total, p.name AS patient, c.display_name AS clinic, c.address_line, c.city, c.tax_id,
            c.currency, c.timezone, c.settings
       FROM receipts r JOIN invoices i ON i.id = r.invoice_id JOIN patients p ON p.id = i.patient_id JOIN clinics c ON c.id = r.clinic_id
      WHERE r.id = $1 AND p.account_id = $2`,
    [id, account.id],
  )).rows[0];
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'That receipt couldn’t be found.');
  const pays = (await query(`SELECT method, amount, reference FROM invoice_payments WHERE receipt_id = $1 ORDER BY seq`, [r.id])).rows;
  const tz = r.timezone || 'UTC';
  const at = localParts(r.created_at, tz);
  return {
    receipt: {
      number: r.number, date: at.date, time: at.time, patient: r.patient, invoice: r.invoice_no, invoiceTotal: Number(r.invoice_total),
      amount: Number(r.total), balance: Number(r.balance), currency: r.currency,
      payments: pays.map((x) => ({ method: x.method, amount: Number(x.amount), reference: x.reference })),
      clinic: { name: r.clinic, address: [r.address_line, r.city].filter(Boolean).join(', '), taxId: r.tax_id ?? '' },
      footer: invoicingOf({ display_name: r.clinic, tax_id: r.tax_id, settings: r.settings }).footer ?? '',
    },
  };
}

// ---------------------------------------------------------------- treatment plans
async function ownPlan(db, account, id, lock = false) {
  const p = isUuid(id) && (await db.query(
    `SELECT tp.*, c.display_name AS clinic, c.currency, c.phone AS clinic_phone, pt.name AS patient
       FROM treatment_plans tp JOIN patients pt ON pt.id = tp.patient_id JOIN clinics c ON c.id = tp.clinic_id
      WHERE tp.id = $1 AND pt.account_id = $2${lock ? ' FOR UPDATE OF tp' : ''}`,
    [id, account.id],
  )).rows[0];
  if (!p || p.status === 'draft') throw new HttpError(404, 'NOT_FOUND', 'That treatment plan couldn’t be found.');
  return p;
}

/** GET /portal/plans/:id: the stages, what each costs, and the estimate. */
export async function portalPlan(account, id) {
  const p = await ownPlan({ query }, account, id);
  const items = (await query(
    `SELECT i.stage, i.name, i.area, i.price, coalesce(u.display_name, u.name) AS practitioner FROM treatment_plan_items i
       LEFT JOIN clinic_users u ON u.id = i.practitioner_id WHERE i.plan_id = $1 AND i.status <> 'cancelled' ORDER BY i.stage, i.sort, i.created_at`,
    [p.id],
  )).rows;
  const stages = (p.stages ?? []).map((s) => ({
    no: s.no, title: s.title, target: s.target ?? '',
    items: items.filter((i) => i.stage === s.no).map((i) => ({ name: i.name, area: i.area, price: Number(i.price), practitioner: i.practitioner })),
  })).filter((s) => s.items.length);
  return {
    plan: {
      id: p.id, title: p.title, version: p.version, status: p.status, clinic: p.clinic, phone: p.clinic_phone, patient: p.patient, currency: p.currency,
      stages, estimate: r2(items.reduce((s, i) => s + Number(i.price), 0)),
      acceptedAt: p.accepted_at, acceptedName: p.accepted_name, declinedReason: p.declined_reason,
    },
  };
}

/** POST /portal/plans/:id {decision: accept | decline, reason}. Accepting records who and when on the plan. */
export async function decidePlan(account, id, body = {}, ip = null) {
  return tx(async (t) => {
    const p = await ownPlan(t, account, id, true);
    if (p.status !== 'proposed') throw new HttpError(409, 'WRONG_STATUS', 'This plan isn’t waiting for an answer any more.');
    const who = (await t.query(`SELECT name FROM patients WHERE account_id = $1 AND relation = 'self' AND removed_at IS NULL LIMIT 1`, [account.id])).rows[0]?.name ?? p.patient;
    let action;
    if (body.decision === 'accept') {
      await t.query(
        `UPDATE treatment_plans SET status = 'accepted', accepted_at = now(), accepted_how = 'portal', accepted_name = $2, recorded_by = NULL, updated_at = now() WHERE id = $1`,
        [p.id, who],
      );
      action = 'plan.accept';
    } else if (body.decision === 'decline') {
      const reason = String(body.reason ?? '').trim();
      if (!reason) throw validationError({ reason: 'Tell the clinic why, so they can help' });
      if (reason.length > 300) throw validationError({ reason: 'Use at most 300 characters' });
      await t.query(`UPDATE treatment_plans SET status = 'declined', declined_reason = $2, updated_at = now() WHERE id = $1`, [p.id, reason]);
      await t.query(`UPDATE treatment_plan_items SET status = 'cancelled' WHERE plan_id = $1 AND status IN ('planned', 'today')`, [p.id]);
      action = 'plan.decline';
    } else {
      throw validationError({ decision: 'Choose accept or decline' });
    }
    await audit({
      actorType: 'patient', actorId: account.id, action, clinicId: p.clinic_id, targetType: 'patient', targetId: p.patient_id, ip,
      meta: { title: p.title, version: p.version, how: 'portal', by: who, ...(action === 'plan.decline' ? { reason: String(body.reason).trim() } : {}) },
    }, t);
    return { ok: true, status: action === 'plan.accept' ? 'accepted' : 'declined' };
  });
}

// ---------------------------------------------------------------- signed forms
/** GET /portal/records/forms/:id: a signed form as it was signed. */
export async function signedForm(account, id) {
  const { capturedBy, ...form } = await signedFormJson(id, 'p.account_id = $2', [account.id]);
  return { form };
}

// ---------------------------------------------------------------- what the clinic shared
/** GET /portal/records/documents/:id: a document the clinic shared, decrypted, logged. */
export async function sharedDocument(account, id, ip) {
  const d = isUuid(id) && (await query(
    `SELECT d.* FROM patient_documents d JOIN patients p ON p.id = d.patient_id
      WHERE d.id = $1 AND p.account_id = $2 AND p.removed_at IS NULL AND d.shared_at IS NOT NULL AND d.removed_at IS NULL`,
    [id, account.id],
  )).rows[0];
  if (!d) throw new HttpError(404, 'NOT_FOUND', 'That document couldn’t be found.');
  const buf = readDocument(d);
  await audit({ actorType: 'patient', actorId: account.id, action: 'document.viewed', clinicId: d.clinic_id, targetType: 'patient', targetId: d.patient_id, ip, meta: { title: d.title, document: d.id, by: 'patient' } });
  return { d, buf };
}

/** GET /portal/records/visits/:id: the summary of a visit the clinic shared (never the clinical notes). */
export async function visitSummary(account, id) {
  const v = isUuid(id) && (await query(
    `SELECT v.id, v.clinic_id, a.practitioner_id, to_char(p.date_of_birth, 'YYYY-MM-DD') AS dob, p.patient_no, p.gender, v.diagnoses, v.prescription, a.starts_at, coalesce(a.service_label, s.name) AS service, coalesce(u.display_name, u.name) AS practitioner,
            c.display_name AS clinic, c.phone AS clinic_phone, c.timezone, p.name AS patient
       FROM visits v JOIN appointments a ON a.id = v.appointment_id JOIN clinic_services s ON s.id = a.service_id
       JOIN clinic_users u ON u.id = a.practitioner_id JOIN clinics c ON c.id = v.clinic_id JOIN patients p ON p.id = v.patient_id
      WHERE v.id = $1 AND p.account_id = $2 AND p.removed_at IS NULL AND ${SHARED_VISIT}`,
    [id, account.id],
  )).rows[0];
  if (!v) throw new HttpError(404, 'NOT_FOUND', 'That visit summary couldn’t be found.');
  const done = (await query('SELECT name, area FROM visit_procedures WHERE visit_id = $1 AND done ORDER BY sort', [v.id])).rows;
  // The prescription in force: a replaced or cancelled one is never shown as what to take.
  const rx = (await query('SELECT id, status, number FROM prescriptions WHERE visit_id = $1 ORDER BY signed_at DESC', [v.id])).rows;
  const now = rx.find((x) => x.status === 'active');
  const items = now ? (await query('SELECT medicine, dose, route, frequency, duration, quantity::float AS quantity, instructions FROM prescription_items WHERE prescription_id = $1 ORDER BY sort', [now.id])).rows : [];
  const at = localParts(v.starts_at, v.timezone || 'UTC');
  const clinic = (await query('SELECT * FROM clinics WHERE id = $1', [v.clinic_id])).rows[0];
  return {
    letterhead: await letterhead(clinic, v.practitioner_id),
    summary: {
      dateOfBirth: v.dob, patientNo: v.patient_no, gender: v.gender ?? '', prescriptionNo: now?.number ?? null,
      service: v.service, practitioner: v.practitioner, clinic: v.clinic, phone: v.clinic_phone, patient: v.patient, date: at.date, time: at.time,
      diagnoses: v.diagnoses ?? [], procedures: done.map((p) => (p.area ? `${p.name} (${p.area})` : p.name)), prescription: rx.length ? items : v.prescription ?? [],
    },
  };
}

/** GET /portal/records/lab/:id: a result the clinic released and shared, with its files and the report to print. Logged. */
export async function sharedResult(account, id, ip) {
  const r = isUuid(id) && (await portalResults('o.id = $1 AND p.account_id = $2 AND p.removed_at IS NULL', [id, account.id]))[0];
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'That result couldn’t be found.');
  const files = (await query('SELECT id, title FROM patient_documents WHERE lab_order_id = $1 AND shared_at IS NOT NULL AND removed_at IS NULL ORDER BY created_at', [r.id])).rows;
  const { clinicId, timezone, patientId, ...result } = r;
  await audit({ actorType: 'patient', actorId: account.id, action: 'lab.viewed', clinicId, targetType: 'patient', targetId: patientId, ip, meta: { number: r.number, by: 'patient' } });
  return { result: { ...result, date: dayOf(r.releasedAt, timezone), correctedOn: r.correctedAt ? dayOf(r.correctedAt, timezone) : null, files }, report: await patientReport(r.id) };
}

/** GET /portal/records/letters/:id: a letter the clinic shared (a certificate, a referral). */
export async function sharedLetter(account, id) {
  const l = isUuid(id) && (await query(
    `SELECT l.*, p.name AS patient FROM patient_letters l JOIN patients p ON p.id = l.patient_id
      WHERE l.id = $1 AND p.account_id = $2 AND p.removed_at IS NULL AND l.shared_at IS NOT NULL AND l.withdrawn_at IS NULL`,
    [id, account.id],
  )).rows[0];
  if (!l) throw new HttpError(404, 'NOT_FOUND', 'That letter couldn’t be found.');
  const clinic = (await query('SELECT * FROM clinics WHERE id = $1', [l.clinic_id])).rows[0];
  return {
    letterhead: await letterhead(clinic, l.author_id),
    letter: { title: l.title, to: l.addressed_to ?? '', body: l.body, date: dayOf(l.created_at, clinic.timezone), patient: l.patient, clinic: clinic.display_name },
  };
}

/** The rest of "Download my data": invoices, receipts, plans, and what the clinics shared (visit summaries in full). */
export async function exportRecords(account) {
  const { bills: invoices, records } = await bills(account);
  const { ids } = await peopleOf(account);
  const plans = (await query(
    `SELECT tp.title, tp.version, tp.status, tp.created_at, c.display_name AS clinic, p.name AS patient,
            (SELECT json_agg(json_build_object('stage', it.stage, 'name', it.name, 'price', it.price, 'status', it.status) ORDER BY it.stage, it.sort)
               FROM treatment_plan_items it WHERE it.plan_id = tp.id) AS items
       FROM treatment_plans tp JOIN clinics c ON c.id = tp.clinic_id JOIN patients p ON p.id = tp.patient_id
      WHERE tp.patient_id = ANY($1) AND tp.status <> 'draft' ORDER BY tp.created_at`,
    [ids],
  )).rows;
  const visits = [];
  for (const r of records.filter((x) => x.type === 'visit')) visits.push((await visitSummary(account, r.id)).summary);
  const results = (await portalResults('o.patient_id = ANY($1)', [ids])).map(({ number, clinic, patient, releasedAt, correctedAt, tests }) => ({ number, clinic, patient, releasedAt, correctedAt, tests }));
  const letters = [];
  for (const r of records.filter((x) => x.type === 'letter')) letters.push((await sharedLetter(account, r.id)).letter);
  const { threads } = await myQuestions(account);
  return {
    letters,
    messages: threads.flatMap((t) => t.messages.map((m) => ({ clinic: t.clinic, patient: t.patient, from: m.mine ? 'patient' : m.by ?? 'clinic', text: m.text, at: m.at }))),
    invoices: invoices.map(({ id, clinicSlug, paying, receipts, ...i }) => ({ ...i, receipts: receipts.map(({ id: _, ...x }) => x) })),
    treatmentPlans: plans,
    documents: records.filter((x) => x.type === 'document').map(({ title, date, clinic, patient }) => ({ title, date, clinic, patient })),
    visits,
    labResults: results,
  };
}
