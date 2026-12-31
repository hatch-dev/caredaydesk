// The in-clinic visit (V01–V08), one per appointment, handed between reception, the practitioner and the nurse:
// 1 check-in · 2 consultation and charting · 3 treatment plan · 4 procedures done (signing locks the notes and
// completes the appointment) · 5 invoice (issued invoices are never edited) · 6 payment or part-payment · 7 receipt ·
// 8 follow-up. Every screen gets the whole visit with what this person's role lets them see and do.
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { clinicNow, loadBookingData } from './availability.js';
import { sendChosen } from './messages.js';
import { calendarScope, limitOf, mayTouch, ownIds, roomNames, whenOf } from './desk.js';
import { patientCard, statusLabel } from './patients.js';
import { regionFor } from './region.js';
import { defaultTaxRateId, invoicingOf, nextNumber } from './taxInvoices.js';
import { PAYMENT_STATE, applyAdvances, assertDayOpen, dueOf, keepRestOfDeposits, paymentStateOf } from './billing.js';
import { deskMethodsOf, onlinePaymentsOn } from './clinicPayments.js';
import { lastLink } from './payLinks.js';
import { checkOwnCode, clinicToday } from './staff.js';
import { listDocuments } from './documents.js';
import { PERSON_SETTINGS, personSettings } from '../lib/clinicRoles.js';
import { ONCE, ensureStarterForms } from './clinicForms.js';
import { OFFERED } from '../lib/offered.js';
import { packForm, restrictedByDefault } from '../specialtyPacks.js';
import { measurementsOf } from './measurements.js';
import { moduleOn } from '../lib/records.js';
import { billCharges, openCharges } from './charges.js';
import { listOrders, visitLabs } from './lab.js';
import { notify } from './notifications.js';
import { invoiceIssued, patientArrived, paymentReceived, readyToBill, recordShared } from './notifyEvents.js';
import { ROUTES, activeRx, checkRx, listPrescriptions, recordPrescription, retirePrescription } from './pharmacy.js';
import { letterhead } from './letters.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const text = (v, max, field, errors) => {
  const s = String(v ?? '').trim();
  if (s.length > max) errors[field] = `Use at most ${max} characters`;
  return s;
};

export const STEPS = [
  { no: 1, title: 'Check-in', who: 'Reception or nurse' },
  { no: 2, title: 'Consultation', who: 'Practitioner' },
  { no: 3, title: 'Treatment plan', who: 'Practitioner' },
  { no: 4, title: 'Procedures', who: 'Practitioner or nurse' },
  { no: 5, title: 'Invoice', who: 'Reception' },
  { no: 6, title: 'Payment', who: 'Reception' },
  { no: 7, title: 'Receipt', who: 'Reception' },
  { no: 8, title: 'Follow-up', who: 'Reception' },
];

/** The assessment forms used while a specialty has no pack in use (V02). */
const ASSESSMENTS = {
  dental: [
    { key: 'teeth', label: 'Teeth / area examined' },
    { key: 'findings', label: 'Findings', long: true },
    { key: 'hygiene', label: 'Oral hygiene', options: ['Good', 'Fair', 'Poor'] },
  ],
  physiotherapy: [
    { key: 'area', label: 'Area' },
    { key: 'pain', label: 'Pain (0–10)', options: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'] },
    { key: 'movement', label: 'Range of movement' },
    { key: 'findings', label: 'Findings', long: true },
  ],
  dermatology: [
    { key: 'area', label: 'Area affected' },
    { key: 'findings', label: 'Findings', long: true },
  ],
  general: [{ key: 'findings', label: 'Examination findings', long: true }],
};
/** The form of a visit's note: the specialty pack's, or the one it was started with. Returns { form, fields }. */
function assessmentOf(specialty, saved) {
  const started = Object.keys(saved?.answers ?? {}).length > 0;
  const pack = started && saved.form !== 'pack' ? null : packForm(specialty);
  return pack ? { form: 'pack', fields: pack } : { form: 'basic', fields: ASSESSMENTS[specialty] ?? ASSESSMENTS.general };
}

/** BMI from height (cm) and weight (kg); whole weeks since the last period on the day of the visit. '' when unknown. */
function calculated(kind, answers, vitals, day) {
  if (kind === 'bmi') {
    const [h, w] = [Number(answers.height) / 100, Number(vitals.weight)];
    return h > 0 && w > 0 ? String(Math.round((w / (h * h)) * 10) / 10) : '';
  }
  if (!answers.last_period || answers.pregnant === 'No') return '';
  const weeks = Math.floor((Date.parse(day) - Date.parse(answers.last_period)) / (7 * 86_400_000));
  return weeks >= 0 && weeks <= 45 ? String(weeks) : '';
}

/** What was written in the form, checked by each field's type. */
function checkAnswers(fields, sent, errors, { vitals, day }) {
  const answers = {};
  for (const f of fields) {
    const at = `assessment.${f.key}`;
    if (f.calc) continue;
    if (f.type === 'multi') {
      const list = [...new Set((Array.isArray(sent?.[f.key]) ? sent[f.key] : []).map(String))];
      if (list.some((x) => !f.options.includes(x))) errors[at] = 'Choose from the list';
      if (list.length) answers[f.key] = list;
      continue;
    }
    const s = text(sent?.[f.key], 2000, at, errors);
    if (!s) continue;
    if (f.options && !f.options.includes(s)) errors[at] = 'Choose one';
    else if (f.type === 'number' && !/^-?\d{1,6}(\.\d{1,3})?$/.test(s)) errors[at] = 'Enter a number';
    else if (f.type === 'number' && f.max != null && (Number(s) < f.min || Number(s) > f.max)) errors[at] = `Enter ${f.min} to ${f.max}`;
    else if (f.type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s)))) errors[at] = 'Enter a date';
    answers[f.key] = s;
  }
  for (const f of fields.filter((x) => x.calc)) {
    const value = calculated(f.calc, answers, vitals, day);
    if (value) answers[f.key] = value;
  }
  return answers;
}

const PLAN_STATUS = { draft: 'Draft', proposed: 'Proposed', accepted: 'Accepted', in_progress: 'In progress', completed: 'Completed', declined: 'Declined' };
const ACCEPT_HOW = { in_clinic: 'Signed in the clinic', verbal: 'Verbal consent' };
export const METHODS = { cash: 'Cash', card: 'Card (POS)', upi: 'UPI', bank: 'Bank transfer' };
const METHOD_LABEL = { ...METHODS, deposit: 'Deposit (online)', online: 'Online', credit: 'Advance (credit note)' };
const RECON_STATE = { recorded_offline: 'Recorded offline', gateway_verified: 'Gateway verified', reconciled: 'Reconciled', mismatch: 'Mismatch' };

// ---------------------------------------------------------------- who may do what
/**
 * Seeing the visit follows the calendar (calendar.view); the clinical part follows clinical.view (own: the
 * practitioner and those who assist them); writing notes needs clinical.write, vitals clinical.vitals; billing
 * follows billing.invoices. Check-in and the follow-up are the desk's (appointments.manage), or a nurse's (vitals).
 */
async function accessOf(clinic, user, a) {
  const p = user.permissions ?? {};
  const limit = await limitOf(user, calendarScope(user));
  // Someone else's patient: open to those who may read every note (CL-15; it is logged).
  if (!mayTouch(limit, a.practitioner_id) && p['clinical.view'] !== 'all') throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that visit.');
  const treating = (await ownIds(user)).includes(a.practitioner_id);
  const clinicalView = p['clinical.view'] === 'all' || (p['clinical.view'] === 'own' && treating);
  const manage = p['appointments.manage'];
  const desk = manage === 'all' || (manage === 'own' && treating);
  // Writing is for the patient's own practitioner and assistants, and for those who run every appointment.
  const care = clinicalView && (treating || manage === 'all');
  return {
    treating,
    desk,
    checkIn: desk || (p['clinical.vitals'] === true && care),
    clinicalView,
    vitals: care && (p['clinical.vitals'] === true || p['clinical.write'] === true),
    write: care && p['clinical.write'] === true,
    restricted: p['clinical.restricted'] ?? 'none',
    // Sharing the visit summary into the patient portal (records.share; own: the treating practitioner and assistants).
    share: clinicalView && (p['records.share'] === 'all' || (p['records.share'] === 'own' && treating)),
    billingView: ['view', 'full'].includes(p['billing.invoices']),
    billing: p['billing.invoices'] === 'full',
    discountLimit: Number(p['billing.discount'] ?? 0),
  };
}
const deny = (what) => new HttpError(403, 'FORBIDDEN', `Your role doesn’t include ${what}.`);

async function loadAppointment(clinic, id, db = { query }) {
  const a = isUuid(id)
    ? (await db.query(
      `SELECT a.*, coalesce(a.service_label, s.name) AS service, s.specialty, s.price AS service_price, s.test_only, coalesce(u.display_name, u.name) AS practitioner
         FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinic_users u ON u.id = a.practitioner_id
        WHERE a.id = $1 AND a.clinic_id = $2`,
      [id, clinic.id],
    )).rows[0]
    : null;
  if (!a || ['held', 'released'].includes(a.status) || !a.patient_id) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that visit.');
  return a;
}

/** Loads the appointment and the person's access, in a transaction with the appointment locked. */
async function inVisit({ clinic, user }, id, fn) {
  return tx(async (t) => {
    // Locked before it is read, so what follows sees the last change.
    if (isUuid(id)) await t.query('SELECT 1 FROM appointments WHERE id = $1 AND clinic_id = $2 FOR UPDATE', [id, clinic.id]);
    const a = await loadAppointment(clinic, id, t);
    const can = await accessOf(clinic, user, a);
    const v = (await t.query('SELECT * FROM visits WHERE appointment_id = $1', [a.id])).rows[0] ?? null;
    return fn(t, a, v, can);
  });
}
const needVisit = (v) => {
  if (!v) throw new HttpError(409, 'NOT_CHECKED_IN', 'Check the patient in first.');
  return v;
};
const markDone = (t, v, step, value = new Date().toISOString()) =>
  t.query(`UPDATE visits SET done = done || jsonb_build_object($2::text, $3::text), updated_at = now() WHERE id = $1`, [v.id, String(step), value]);

async function ensureVisit(t, clinic, a) {
  await t.query(
    `INSERT INTO visits (clinic_id, appointment_id, patient_id, done) VALUES ($1, $2, $3, jsonb_build_object('1', now()::text)) ON CONFLICT (appointment_id) DO NOTHING`,
    [clinic.id, a.id, a.patient_id],
  );
  return (await t.query('SELECT * FROM visits WHERE appointment_id = $1', [a.id])).rows[0];
}

// ---------------------------------------------------------------- reading the visit
async function checklist(clinic, a, patient) {
  await ensureStarterForms(clinic.id);
  const today = clinicToday(clinic);
  const [forms, signed, deposit, balance] = await Promise.all([
    query(
      `SELECT id, key, title, version, kind, timing FROM clinic_forms
        WHERE clinic_id = $1 AND status = 'ready' AND (specialty IS NULL OR specialty IN (SELECT s.specialty FROM clinic_services s WHERE s.id = ANY($2))) ORDER BY kind = 'consent', created_at`,
      [clinic.id, [a.service_id, ...(a.extra_service_ids ?? [])]],
    ),
    query(`SELECT id, form_key, version, appointment_id, to_char(signed_at AT TIME ZONE $3, 'YYYY-MM-DD') AS day FROM patient_form_responses WHERE clinic_id = $1 AND patient_id = $2`, [
      clinic.id, a.patient_id, clinic.timezone || 'UTC',
    ]),
    query(`SELECT amount, status, receipt_no FROM patient_payments WHERE appointment_id = $1 AND kind = 'deposit' AND status IN ('paid', 'pending') ORDER BY created_at DESC LIMIT 1`, [a.id]),
    query(
      `SELECT coalesce(sum(greatest(total - credited - (paid - refunded), 0)), 0) AS due FROM invoices
        WHERE clinic_id = $1 AND patient_id = $2 AND status = 'issued' AND visit_id IS DISTINCT FROM (SELECT id FROM visits WHERE appointment_id = $3)`,
      [clinic.id, a.patient_id, a.id],
    ),
  ]);
  const rows = forms.rows.map((f) => {
    // "Before procedures" and "every visit" are for this visit: filled in for it, or at the desk today.
    const hit = signed.rows.find((s) => s.form_key === f.key && (ONCE.includes(f.timing) ? s.version === f.version : s.appointment_id === a.id || (!s.appointment_id && s.day === today)));
    return { key: `form:${f.id}`, label: f.title, formId: f.id, state: hit ? 'done' : 'missing', detail: hit ? 'On file' : 'Not filled in', ...(hit ? { responseId: hit.id } : {}) };
  });
  const d = deposit.rows[0];
  if (d) rows.push({ key: 'deposit', label: 'Deposit', state: d.status === 'paid' ? 'done' : 'info', detail: d.status === 'paid' ? `${Number(d.amount)} paid online${d.receipt_no ? `, receipt ${d.receipt_no}` : ''}` : 'Pending at the payment gateway' });
  const due = Number(balance.rows[0].due);
  if (due > 0) rows.push({ key: 'balance', label: 'Previous balance', state: 'info', detail: `${r2(due)} unpaid from earlier visits`, amount: r2(due) });
  if (patient.alerts.length) rows.push({ key: 'alerts', label: 'Medical alerts', state: 'info', detail: patient.alerts.join(' · ') });
  const minor = (await query(
    `SELECT 1 FROM patients WHERE id = $1 AND guardian_id IS NULL AND date_of_birth > (current_date - interval '18 years')`, [a.patient_id],
  )).rowCount;
  if (minor) rows.push({ key: 'guardian', label: 'Guardian', state: 'missing', detail: 'Under 18: add their guardian to the record' });
  // What the patient wrote when booking online.
  const told = [a.reason && `Reason: ${a.reason}`, a.intake?.allergies && `Allergies: ${a.intake.allergies}`, a.intake?.conditions && `Medicines or conditions: ${a.intake.conditions}`].filter(Boolean);
  if (told.length) rows.push({ key: 'booking', label: 'From the booking', state: 'info', detail: told.join(' · ') });
  return rows;
}

/** A note nobody has written in yet starts restricted in mental health and oncology; the practitioner can untick it. */
const startsRestricted = (v, specialty, can) => (v.author_id ? v.restricted : v.restricted || (restrictedByDefault(specialty) && can.restricted !== 'none'));

function notesJson(v, can, user, specialty = null) {
  const hidden = v.restricted && !(can.restricted === 'all' || (can.restricted === 'author' && v.author_id === user.id));
  return {
    complaint: v.complaint, history: hidden ? null : v.history, vitals: v.vitals ?? {}, assessment: hidden ? {} : v.assessment?.answers ?? {},
    notes: hidden ? null : v.notes, hidden, diagnoses: hidden ? [] : v.diagnoses ?? [], restricted: startsRestricted(v, specialty, can), shareSummary: v.share_summary,
    prescription: v.prescription ?? [], signedAt: v.notes_signed_at ?? v.signed_at,
  };
}

async function planOf(clinic, patientId, db = { query }) {
  const p = (await db.query(
    `SELECT * FROM treatment_plans WHERE clinic_id = $1 AND patient_id = $2 AND status NOT IN ('completed', 'declined') ORDER BY created_at DESC LIMIT 1`,
    [clinic.id, patientId],
  )).rows[0];
  return p ?? null;
}
async function planJson(p) {
  if (!p) return null;
  const items = (await query(
    `SELECT i.*, to_char(i.planned_on, 'YYYY-MM-DD') AS planned, coalesce(u.display_name, u.name) AS practitioner
       FROM treatment_plan_items i LEFT JOIN clinic_users u ON u.id = i.practitioner_id WHERE i.plan_id = $1 ORDER BY i.stage, i.sort, i.created_at`,
    [p.id],
  )).rows;
  const live = items.filter((i) => i.status !== 'cancelled');
  return {
    id: p.id, title: p.title, status: p.status, statusLabel: PLAN_STATUS[p.status], version: p.version, stages: p.stages,
    items: items.map((i) => ({
      id: i.id, stage: i.stage, serviceId: i.service_id, name: i.name, area: i.area, practitionerId: i.practitioner_id, practitioner: i.practitioner,
      plannedOn: i.planned, price: Number(i.price), status: i.status, doneHere: !!i.done_visit_id,
    })),
    estimate: r2(live.reduce((s, i) => s + Number(i.price), 0)),
    remaining: r2(live.filter((i) => i.status !== 'done').reduce((s, i) => s + Number(i.price), 0)),
    accepted: p.accepted_at ? { at: p.accepted_at, how: ACCEPT_HOW[p.accepted_how] ?? p.accepted_how, name: p.accepted_name } : null,
    declinedReason: p.declined_reason,
  };
}

export async function invoiceJson(clinic, inv, depositPreview = 0) {
  if (!inv) return null;
  const [items, payments, receipts] = await Promise.all([
    query('SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY sort', [inv.id]),
    query(
      `SELECT ip.*, coalesce(u.name, 'Online') AS collected_by_name, r.number AS receipt_no FROM invoice_payments ip
         LEFT JOIN clinic_users u ON u.id = ip.collected_by LEFT JOIN receipts r ON r.id = ip.receipt_id
        WHERE ip.invoice_id = $1 ORDER BY ip.collected_at, ip.seq`,
      [inv.id],
    ),
    query(`SELECT r.*, u.name AS by_name FROM receipts r LEFT JOIN clinic_users u ON u.id = r.created_by WHERE r.invoice_id = $1 ORDER BY r.created_at`, [inv.id]),
  ]);
  const pay = payments.rows.map((p) => ({
    id: p.id, method: p.method, methodLabel: METHOD_LABEL[p.method] ?? p.method, amount: Number(p.amount), reference: p.reference,
    collectedBy: p.method === 'deposit' ? 'Online' : p.collected_by_name, collectedAt: p.collected_at, state: p.state, stateLabel: RECON_STATE[p.state],
    receiptId: p.receipt_id, receiptNo: p.receipt_no,
  }));
  const total = Number(inv.total);
  const paid = Number(inv.paid);
  const deposit = inv.status === 'draft' ? Math.min(depositPreview, total) : r2(pay.filter((p) => p.method === 'deposit').reduce((s, p) => s + p.amount, 0));
  return {
    id: inv.id, number: inv.number, status: inv.status, statusLabel: inv.status === 'draft' ? 'Draft' : inv.status === 'issued' ? 'Issued' : 'Cancelled',
    paymentState: inv.payment_state, paymentStateLabel: PAYMENT_STATE[inv.payment_state], billToTaxId: inv.bill_to_tax_id, pricesIncludeTax: inv.prices_include_tax,
    items: items.rows.map((i) => ({
      id: i.id, name: i.name, qty: Number(i.qty), price: Number(i.price), discountPct: Number(i.discount_pct), discount: Number(i.discount),
      taxName: i.tax_name, taxRate: Number(i.tax_rate), tax: Number(i.tax), amount: Number(i.amount),
    })),
    subtotal: Number(inv.subtotal), discount: Number(inv.discount), tax: Number(inv.tax), total,
    deposit, paid, refunded: Number(inv.refunded), credited: Number(inv.credited),
    balance: r2(inv.status === 'draft' ? total - deposit : Math.max(0, dueOf(inv))),
    issuedAt: inv.issued_at, payments: pay,
    receipts: receipts.rows.map((r) => ({
      id: r.id, number: r.number, total: Number(r.total), balance: Number(r.balance), createdAt: r.created_at, by: r.by_name, sentBy: r.sent_by,
      payments: pay.filter((p) => new Date(p.collectedAt) <= new Date(r.created_at)),
    })),
    clinicTaxId: clinic.tax_id ? { label: (await regionFor(clinic.country)).tax.idLabel, number: clinic.tax_id } : null,
    footer: invoicingOf(clinic).footer,
  };
}

function stepsOf(a, v, inv) {
  const done = v?.done ?? {};
  const state = {
    1: !!v || ['arrived', 'in_treatment', 'completed'].includes(a.status),
    2: !!done[2] || !!v?.signed_at || !!v?.notes_signed_at,
    3: !!done[3] || !!v?.signed_at,
    4: !!v?.signed_at,
    5: !!done[5] || (inv && inv.status !== 'draft'),
    6: !!done[6] || inv?.payment_state === 'paid',
    7: !!done[7],
    8: !!v?.closed_at,
  };
  return STEPS.map((s) => ({ ...s, done: !!state[s.no], skipped: done[s.no] === 'skipped' }));
}

/** Who can approve a discount above this person's limit (BL-03): active staff whose role allows more, with 2-step on. */
export async function discountApprovers(clinic, user) {
  // Another person's agreement needs their code: with 2-step off on this server, the manager gives the discount themselves.
  if (!config.clinicTwoStep) return [];
  const mine = Number(user.permissions?.['billing.discount'] ?? 0);
  return (await query(
    `SELECT u.id, coalesce(u.display_name, u.name) AS name, u.role, u.is_practitioner, ${PERSON_SETTINGS} FROM clinic_users u
      WHERE u.clinic_id = $1 AND u.status = 'active' AND u.totp_enabled AND u.id <> $2 ORDER BY lower(coalesce(u.display_name, u.name))`,
    [clinic.id, user.id],
  )).rows.map((u) => ({ id: u.id, name: u.name, limit: Number(personSettings(u)['billing.discount'] ?? 0) })).filter((u) => u.limit > mine);
}

/** A discount of `pct` above the person's own limit: the manager named in `approval` { by, code } allows it with their 2-step code. */
export async function approveDiscount(t, { clinic, user }, pct, approval) {
  const by = approval?.by;
  const approver = isUuid(by) && (await t.query(
    `SELECT u.id, coalesce(u.display_name, u.name) AS name, u.role, u.is_practitioner, ${PERSON_SETTINGS} FROM clinic_users u
      WHERE u.id = $1 AND u.clinic_id = $2 AND u.status = 'active'`,
    [by, clinic.id],
  )).rows[0];
  const limit = approver ? Number(personSettings(approver)['billing.discount'] ?? 0) : 0;
  if (!approver || approver.id === user.id) throw validationError({ 'approval.by': 'Choose the manager who approves it' });
  if (limit < pct) throw validationError({ 'approval.by': `${approver.name} can approve up to ${limit}%` });
  try {
    await checkOwnCode(t, approver.id, String(approval?.code ?? '').trim());
  } catch (err) {
    if (err.extra?.fields?.code) throw validationError({ 'approval.code': err.extra.fields.code });
    throw err;
  }
  return approver;
}

/** Medical history from the record, to start a note with: the last signed history, and the medical alerts. */
async function historyFromRecord(clinic, user, a, v, can, patient) {
  const last = (await query(
    `SELECT v.history, v.restricted, v.author_id FROM visits v JOIN appointments a ON a.id = v.appointment_id
      WHERE v.clinic_id = $1 AND v.patient_id = $2 AND v.id <> $3 AND v.signed_at IS NOT NULL AND coalesce(v.history, '') <> '' ORDER BY a.starts_at DESC LIMIT 1`,
    [clinic.id, a.patient_id, v.id],
  )).rows[0];
  const prior = last ? notesJson(last, can, user).history : null;
  return [prior, patient.alerts?.length ? `Alerts: ${patient.alerts.join(', ')}` : ''].filter(Boolean).join('\n') || null;
}

const VITAL_LABELS = {
  bp: ['Blood pressure', ' mmHg'], pulse: ['Pulse', ' bpm'], temp: ['Temperature', '°'], weight: ['Weight', ' kg'], height: ['Height', ' cm'],
  spo2: ['Oxygen', '%'], resp: ['Breathing', ' /min'], glucose: ['Glucose', ' mg/dL'], pain: ['Pain', ' / 10'],
};
/**
 * GET /visits/:id/report: the consultation as it is saved, to print. Those who can't read the note don't get it. A
 * referral letter carries the same (referrals.js), without the clinical notes, which stay inside the clinic.
 */
export async function visitReport(clinic, user, id, ip) {
  const a = await loadAppointment(clinic, id);
  const can = await accessOf(clinic, user, a);
  if (!can.clinicalView) throw deny('clinical notes');
  const v = needVisit((await query('SELECT * FROM visits WHERE appointment_id = $1', [a.id])).rows[0]);
  const n = notesJson(v, can, user, a.specialty);
  if (n.hidden) throw new HttpError(403, 'RESTRICTED', 'This note is restricted to its author.');
  const [patient, head, labs, rx, referrals, addenda] = await Promise.all([
    patientCard(clinic, a.patient_id),
    letterhead(clinic, a.practitioner_id),
    visitLabs(v.id),
    query(`SELECT x.status, i.medicine, i.dose, i.route, i.frequency, i.duration, i.quantity::float AS quantity, i.instructions FROM prescriptions x LEFT JOIN prescription_items i ON i.prescription_id = x.id WHERE x.visit_id = $1 ORDER BY i.sort`, [v.id]),
    query(`SELECT number, to_name, to_place, specialty, urgency, reason FROM referrals WHERE visit_id = $1 AND status NOT IN ('cancelled', 'declined') ORDER BY created_at`, [v.id]),
    query('SELECT d.body, d.created_at, coalesce(u.display_name, u.name) AS by_name FROM visit_addenda d LEFT JOIN clinic_users u ON u.id = d.author_id WHERE d.visit_id = $1 ORDER BY d.created_at', [v.id]),
  ]);
  if (!can.treating) await audit({ actorType: 'clinic_user', actorId: user.id, action: 'visit.viewed_not_treating', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref } });
  // The allergies stand on their own at the top: the line made from them isn't repeated in the history.
  const onlyAllergies = patient.alerts.every((x) => /^allerg/i.test(x));
  const history = n.history || (n.signedAt ? '' : await historyFromRecord(clinic, user, a, v, can, patient)) || '';
  const valueOf = (f) => {
    const x = n.assessment[f.key];
    if (Array.isArray(x)) return x.join(', ');
    if (!x) return '';
    if (f.type === 'date') return new Date(`${x}T00:00:00Z`).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
    if (/^\d+ to \d+$/.test(f.unit ?? '')) return `${x} (${f.unit})`; // a scale, not a unit
    return [x, f.unit ?? (f.calc && f.calc !== 'bmi' ? 'weeks' : '')].filter(Boolean).join(' ');
  };
  const w = whenOf(clinic, a.starts_at);
  return {
    letterhead: head,
    patient: { name: patient.name, patientNo: patient.patientNo, gender: patient.gender, age: patient.age, dateOfBirth: patient.dateOfBirth, alerts: patient.alerts },
    ref: a.ref, date: w.date, time: w.time, service: a.service, signedOn: n.signedAt ? whenOf(clinic, n.signedAt).date : null, restricted: n.restricted,
    complaint: n.complaint ?? '', history: history.split('\n').filter((l) => !(onlyAllergies && l.startsWith('Alerts: '))).join('\n').trim(),
    vitals: Object.entries(VITAL_LABELS).filter(([k]) => n.vitals[k]).map(([k, [label, unit]]) => ({ label, value: `${n.vitals[k]}${unit}` })),
    assessment: assessmentOf(a.specialty, v.assessment).fields.map((f) => ({ label: f.label, value: valueOf(f) })).filter((x) => x.value),
    diagnoses: n.diagnoses, notes: n.notes ?? '', labs,
    // Once signed, the prescription in force: one replaced or cancelled is never shown as what to take.
    prescription: rx.rows.length ? rx.rows.filter((x) => x.status === 'active' && x.medicine).map(({ status, ...x }) => x) : n.prescription,
    referrals: referrals.rows.map((r) => ({ number: r.number, to: r.to_name, place: r.to_place, specialty: r.specialty, urgent: r.urgency === 'urgent', reason: r.reason })),
    addenda: addenda.rows.map((d) => ({ text: d.body, by: d.by_name, date: whenOf(clinic, d.created_at).date })),
  };
}

/** Everything the visit screens show. */
export async function getVisit(clinic, user, id, ip) {
  const a = await loadAppointment(clinic, id);
  const can = await accessOf(clinic, user, a);
  let v = (await query('SELECT * FROM visits WHERE appointment_id = $1', [a.id])).rows[0] ?? null;
  // Checked in from the queue: the visit starts with step 1 done.
  if (!v && ['arrived', 'in_treatment', 'completed'].includes(a.status)) v = await tx((t) => ensureVisit(t, clinic, a));
  const patient = await patientCard(clinic, a.patient_id);
  const w = whenOf(clinic, a.starts_at);
  const date = w.date;
  const data = await loadBookingData(clinic, date, date, undefined, { desk: true });
  const inv = v ? (await query('SELECT * FROM invoices WHERE visit_id = $1', [v.id])).rows[0] ?? null : null;
  const steps = stepsOf(a, v, inv);
  if (a.test_only && !v?.signed_at) for (const s of steps) if (s.no === 2 || s.no === 3) Object.assign(s, { done: true, skipped: true });
  const rooms = [...data.rooms.values()].filter((r) => r.category === 'room');
  const plan = can.clinicalView ? await planOf(clinic, a.patient_id) : null;
  const depositPaid = Number((await query(`SELECT coalesce(sum(amount), 0) AS n FROM patient_payments WHERE appointment_id = $1 AND kind = 'deposit' AND status = 'paid'`, [a.id])).rows[0].n);

  const out = {
    steps,
    currency: clinic.currency || 'INR',
    current: steps.find((s) => !s.done)?.no ?? 8,
    can: { ...can, treating: undefined },
    appointment: {
      id: a.id, ref: a.ref, status: a.status, statusLabel: statusLabel(a.status), date, time: w.time, when: w.label,
      service: a.service, serviceId: a.service_id, extraServiceIds: a.extra_service_ids ?? [], testOnly: a.test_only, urgent: a.urgent, practitionerId: a.practitioner_id, practitioner: a.practitioner,
      rooms: roomNames(data, a.resource_ids), roomId: (a.resource_ids ?? []).find((r) => rooms.some((x) => x.id === r)) ?? null, note: a.desk_note ?? '',
      token: a.token_no, arrivedAt: a.arrived_at, arrivedTime: a.arrived_at ? whenOf(clinic, a.arrived_at).time : null,
      lateMin: a.arrived_at ? Math.round((new Date(a.arrived_at) - new Date(a.starts_at)) / 60_000) : null, startedAt: a.started_at, completedAt: a.completed_at, isToday: date === clinicNow(clinic).date,
    },
    patient,
    rooms: rooms.filter((r) => r.is_active).map((r) => ({ id: r.id, name: r.name })),
    visit: v ? { id: v.id, identityConfirmed: v.identity_confirmed, signedAt: v.signed_at, closedAt: v.closed_at, followUp: v.follow_up, readyAt: v.ready_at, readyNote: v.ready_note } : null,
    checklist: await checklist(clinic, a, patient),
    notes: null, assessmentForm: assessmentOf(a.specialty, v?.assessment).fields, measurements: [], previous: [], plan: null, procedures: [], catalog: [], practitioners: [],
    invoice: null, followUp: null,
  };

  if (can.clinicalView) {
    out.notes = v ? notesJson(v, can, user, a.specialty) : null;
    out.measurements = await measurementsOf(clinic, user, a.patient_id);
    out.plan = await planJson(plan);
    const prev = await query(
      `SELECT v.id, v.diagnoses, v.notes, v.restricted, v.author_id, a.starts_at,
              -- The prescription in force, not the note's: one replaced or cancelled since must never be repeated.
              CASE WHEN EXISTS (SELECT 1 FROM prescriptions x WHERE x.visit_id = v.id) THEN (
                SELECT coalesce(json_agg(json_strip_nulls(json_build_object('medicine', i.medicine, 'medicineId', i.medicine_id, 'dose', i.dose, 'route', i.route, 'frequency', i.frequency,
                                                                            'duration', i.duration, 'quantity', i.quantity, 'instructions', i.instructions)) ORDER BY i.sort), '[]')
                  FROM prescriptions x JOIN prescription_items i ON i.prescription_id = x.id WHERE x.visit_id = v.id AND x.status = 'active') ELSE v.prescription::json END AS prescription,
              coalesce(a.service_label, s.name) AS service, coalesce(u.display_name, u.name) AS practitioner
         FROM visits v JOIN appointments a ON a.id = v.appointment_id JOIN clinic_services s ON s.id = a.service_id JOIN clinic_users u ON u.id = a.practitioner_id
        WHERE v.clinic_id = $1 AND v.patient_id = $2 AND v.appointment_id <> $3 AND v.signed_at IS NOT NULL ORDER BY a.starts_at DESC LIMIT 5`,
      [clinic.id, a.patient_id, a.id],
    );
    out.previous = prev.rows.map((p) => {
      const n = notesJson(p, can, user);
      return { id: p.id, date: whenOf(clinic, p.starts_at).date, service: p.service, practitioner: p.practitioner, diagnoses: n.diagnoses, notes: n.notes, prescription: n.hidden ? [] : n.prescription };
    });
    out.letterhead = await letterhead(clinic, a.practitioner_id);
    out.practitioners = data.practitioners.map((p) => ({ id: p.id, name: p.display_name || p.name }));
    // Who can be named as having done a procedure: the practitioners, and the person signed in (a nurse or assistant).
    out.me = { id: user.id, name: user.display_name || user.name };
  }
  if (can.clinicalView || can.billing) {
    out.catalog = (await query(`SELECT id, name, price, specialty FROM clinic_services WHERE clinic_id = $1 AND is_active AND ${OFFERED()} ORDER BY specialty, lower(name)`, [clinic.id]))
      .rows.map((s) => ({ id: s.id, name: s.name, price: s.price == null ? 0 : Number(s.price), specialty: s.specialty }));
  }
  if (can.clinicalView) {
    if (v && !v.signed_at && !v.notes_signed_at && !String(v.history ?? '').trim()) out.historyFromRecord = await historyFromRecord(clinic, user, a, v, can, patient);
    if (v) {
      out.attachments = await listDocuments(clinic, user, a.patient_id, { visitId: v.id });
      out.addenda = (await query(
        `SELECT d.id, d.body, d.created_at, coalesce(u.display_name, u.name) AS by_name FROM visit_addenda d LEFT JOIN clinic_users u ON u.id = d.author_id
          WHERE d.visit_id = $1 ORDER BY d.created_at`,
        [v.id],
      )).rows.map((d) => ({ id: d.id, text: out.notes?.hidden ? null : d.body, at: d.created_at, by: d.by_name }));
      out.procedureDraft = v.signed_at ? null : v.procedure_draft ?? null;
    }
    if (v?.signed_at) {
      out.procedures = (await query(
        `SELECT vp.*, coalesce(u.display_name, u.name) AS by_name FROM visit_procedures vp LEFT JOIN clinic_users u ON u.id = vp.performed_by
          WHERE vp.visit_id = $1 ORDER BY vp.sort`,
        [v.id],
      )).rows.map((p) => ({ id: p.id, name: p.name, area: p.area, by: p.by_name, notes: p.notes, materials: p.materials ?? '', price: Number(p.price), done: p.done, planned: !!p.plan_item_id }));
      out.signoff = { note: v.procedure_note, consentOnFile: v.consent_on_file, aftercareShared: v.aftercare_shared };
    }
    // What was ordered and prescribed: this visit's first, then the patient's earlier ones.
    const here = (x) => (x.appointmentId === a.id ? 0 : 1);
    if (moduleOn(clinic, 'lab')) out.labOrders = (await listOrders(clinic, user, { patient: a.patient_id })).orders.sort((x, y) => here(x) - here(y)).slice(0, 10);
    out.prescriptions = (await listPrescriptions(clinic, user, { patient: a.patient_id })).prescriptions.filter((x) => x.appointmentId === a.id);
    out.rxRoutes = ROUTES;
    // Opening the note of a patient someone else is treating is allowed for 'all', and logged.
    if (v && !can.treating) {
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'visit.viewed_not_treating', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref } });
    }
  }
  if (can.billingView) {
    out.invoice = await invoiceJson(clinic, inv, depositPaid);
    out.letterhead ??= await letterhead(clinic); // receipts are printed on it
  }
  if (can.billing && inv && onlinePaymentsOn(clinic)) out.payLink = { last: await lastLink({ invoiceId: inv.id }) };
  // Who can approve a discount above this person's limit (BL-03): active staff whose role allows more, with 2-step on.
  if (can.billing) {
    out.payMethods = deskMethodsOf(clinic);
    // Without a tax number there is no tax to choose (see taxRates).
    out.taxRates = clinic.tax_id
      ? (await query('SELECT id, name, rate FROM clinic_tax_rates WHERE clinic_id = $1 ORDER BY rate, lower(name)', [clinic.id])).rows.map((r) => ({ id: r.id, name: r.name, rate: Number(r.rate) }))
      : [];
    out.defaultTaxRateId = await defaultTaxRateId(clinic);
    out.discountApprovers = await discountApprovers(clinic, user);
    // Lab tests and medicines not on an invoice yet.
    out.charges = await openCharges(clinic, a.patient_id);
  }
  if (can.desk || can.billingView) {
    // The next planned procedure, to book (the desk sees its name, not the clinical plan).
    const open = plan ?? await planOf(clinic, a.patient_id);
    const nextItem = open ? (await query(
      `SELECT i.id, i.name, i.service_id, i.practitioner_id, to_char(i.planned_on, 'YYYY-MM-DD') AS planned FROM treatment_plan_items i
        WHERE i.plan_id = $1 AND i.status = 'planned' ORDER BY i.stage, i.sort LIMIT 1`,
      [open.id],
    )).rows[0] : null;
    const upcoming = (await query(
      `SELECT a.id, a.starts_at, coalesce(a.service_label, s.name) AS service, coalesce(u.display_name, u.name) AS practitioner FROM appointments a
         JOIN clinic_services s ON s.id = a.service_id JOIN clinic_users u ON u.id = a.practitioner_id
        WHERE a.clinic_id = $1 AND a.patient_id = $2 AND a.status = 'confirmed' AND a.starts_at > now() AND a.id <> $3 ORDER BY a.starts_at LIMIT 1`,
      [clinic.id, a.patient_id, a.id],
    )).rows[0];
    const recall = v ? (await query(`SELECT to_char(remind_on, 'YYYY-MM-DD') AS remind_on, label, status FROM patient_recalls WHERE visit_id = $1 ORDER BY created_at DESC LIMIT 1`, [v.id])).rows[0] : null;
    out.followUp = {
      nextItem: nextItem ? { id: nextItem.id, name: nextItem.name, serviceId: nextItem.service_id, practitionerId: nextItem.practitioner_id, plannedOn: nextItem.planned } : null,
      upcoming: upcoming ? { id: upcoming.id, when: whenOf(clinic, upcoming.starts_at).label, service: upcoming.service, practitioner: upcoming.practitioner } : null,
      recall: recall ? { remindOn: recall.remind_on, label: recall.label, status: recall.status } : null,
    };
  }
  return out;
}

// ---------------------------------------------------------------- 1 check-in
export async function checkIn(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.checkIn) throw deny('checking patients in');
    if (body?.identityConfirmed !== true) throw validationError({ identityConfirmed: 'Confirm the patient’s name, date of birth and mobile' });
    const note = String(body?.note ?? '').trim();
    if (note.length > 300) throw validationError({ note: 'Use at most 300 characters' });
    let rooms = a.resource_ids ?? [];
    if (body?.roomId) {
      const room = isUuid(body.roomId) && (await t.query(`SELECT id, name, capacity FROM clinic_rooms WHERE id = $1 AND clinic_id = $2 AND category = 'room' AND (is_active OR id = ANY($3))`, [body.roomId, clinic.id, rooms])).rows[0];
      if (!room) throw validationError({ roomId: 'Choose a room' });
      if (!rooms.includes(room.id)) {
        const taken = Number((await t.query(
          `SELECT count(*) AS n FROM appointments WHERE clinic_id = $1 AND id <> $2 AND $3 = ANY(resource_ids) AND status IN ('confirmed', 'arrived', 'in_treatment')
              AND starts_at < $5 AND busy_until > $4`,
          [clinic.id, a.id, room.id, a.starts_at, a.busy_until],
        )).rows[0].n);
        if (taken >= Math.max(1, room.capacity ?? 1) && !a.overlap_ok) throw validationError({ roomId: `${room.name} is taken at this time. Choose another room.` });
      }
      // Another room; equipment booked with the visit stays.
      const equipment = (await t.query(`SELECT id FROM clinic_rooms WHERE clinic_id = $1 AND id = ANY($2) AND category = 'equipment'`, [clinic.id, rooms])).rows.map((r) => r.id);
      rooms = [room.id, ...equipment];
    }
    if (a.status === 'confirmed') {
      if (whenOf(clinic, a.starts_at).date !== clinicNow(clinic).date) throw new HttpError(409, 'NOT_TODAY', 'Only today’s appointments can be checked in.');
      await t.query(`UPDATE appointments SET status = 'arrived', arrived_at = now(), resource_ids = $2, desk_note = $3, updated_at = now() WHERE id = $1`, [a.id, rooms, note || null]);
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'appointment.check_in', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref, from: 'confirmed', to: 'arrived' } }, t);
    } else if (['arrived', 'in_treatment'].includes(a.status)) {
      await t.query('UPDATE appointments SET resource_ids = $2, desk_note = $3, updated_at = now() WHERE id = $1', [a.id, rooms, note || null]);
    } else {
      throw new HttpError(409, 'WRONG_STATUS', `This appointment is ${statusLabel(a.status).toLowerCase()}, so it can’t be checked in.`);
    }
    const visit = await ensureVisit(t, clinic, a);
    await t.query('UPDATE visits SET identity_confirmed = true, updated_at = now() WHERE id = $1', [visit.id]);
    if (a.status === 'confirmed') await patientArrived(t, a.id, { actorId: user.id });
    return { ok: true };
  });
}

// ---------------------------------------------------------------- 2 consultation and charting
const VITALS = {
  bp: { re: /^\d{2,3}\/\d{2,3}$/, msg: 'Enter as 120/80' },
  pulse: { min: 20, max: 250, msg: 'Enter beats per minute' },
  temp: { min: 30, max: 110, msg: 'Enter a temperature' },
  weight: { min: 0.5, max: 400, msg: 'Enter kilograms' },
  height: { min: 20, max: 250, msg: 'Enter centimetres' },
  spo2: { min: 50, max: 100, msg: 'Enter 50 to 100' },
  resp: { min: 4, max: 90, msg: 'Enter breaths per minute' },
  glucose: { min: 10, max: 900, msg: 'Enter mg/dL' },
  pain: { min: 0, max: 10, msg: 'Enter 0 to 10' },
};
/** The vitals on file with the ones sent changed: those not sent stay (the nurse and the practitioner may both have the visit open). */
function checkVitals(vitals, errors, before = {}) {
  const out = { ...before };
  for (const [k, rule] of Object.entries(VITALS)) {
    if (vitals?.[k] === undefined) continue;
    const s = String(vitals[k] ?? '').trim();
    if (!s) { delete out[k]; continue; }
    if (rule.re ? !rule.re.test(s) : !(Number(s) >= rule.min && Number(s) <= rule.max)) errors[`vitals.${k}`] = rule.msg;
    out[k] = s;
  }
  return out;
}

export async function saveNotes(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.vitals) throw deny('writing visit notes');
    v = needVisit(v);
    if (!['arrived', 'in_treatment', 'completed'].includes(a.status)) throw new HttpError(409, 'WRONG_STATUS', `This appointment is ${statusLabel(a.status).toLowerCase()}, so its notes can’t be changed.`);
    if (v.signed_at || v.notes_signed_at) throw new HttpError(409, 'LOCKED', 'These notes were signed and are locked.');
    const errors = {};
    const vitals = checkVitals(body?.vitals, errors, v.vitals ?? {});
    if (!can.write) {
      // Vitals only (a nurse before the practitioner sees the patient).
      if (Object.keys(errors).length) throw validationError(errors);
      await t.query('UPDATE visits SET vitals = $2, updated_at = now() WHERE id = $1', [v.id, JSON.stringify(vitals)]);
      return { ok: true };
    }
    const hidden = v.restricted && !(can.restricted === 'all' || (can.restricted === 'author' && v.author_id === user.id));
    if (hidden) throw new HttpError(403, 'FORBIDDEN', 'This note is restricted to its author.');
    const complaint = text(body?.complaint, 1000, 'complaint', errors);
    const history = text(body?.history, 4000, 'history', errors);
    const notes = text(body?.notes, 8000, 'notes', errors);
    const { form, fields } = assessmentOf(a.specialty, v.assessment);
    const answers = checkAnswers(fields, body?.assessment, errors, { vitals, day: whenOf(clinic, a.starts_at).date });
    const diagnoses = [...new Set((Array.isArray(body?.diagnoses) ? body.diagnoses : []).map((d) => String(d ?? '').trim()).filter(Boolean))];
    if (diagnoses.length > 20 || diagnoses.some((d) => d.length > 120)) errors.diagnoses = 'Up to 20 diagnoses of 120 characters';
    const prescription = checkRx(body?.prescription, errors);
    if (Object.keys(errors).length) throw validationError(errors);
    const restricted = (body?.restricted ?? startsRestricted(v, a.specialty, can)) === true && can.restricted !== 'none';
    // Only someone with records.share changes what the patient sees; a restricted note is never shared.
    const share = !restricted && (can.share ? body?.shareSummary === true : v.share_summary);
    await t.query(
      `UPDATE visits SET complaint = $2, history = $3, vitals = $4, assessment = $5, notes = $6, diagnoses = $7, restricted = $8, share_summary = $9,
                         prescription = $10, author_id = coalesce(author_id, $11), updated_at = now() WHERE id = $1`,
      [v.id, complaint, history, JSON.stringify(vitals), JSON.stringify({ template: a.specialty, form, answers }), notes, JSON.stringify(diagnoses),
        restricted, share, JSON.stringify(prescription), user.id],
    );
    if (share !== v.share_summary) await summaryShared(t, ctx, a, v, share);
    await notesChanged(t, ctx, a, v, { complaint, history, notes, diagnoses, prescription, answers });
    // The practitioner writing the note: the patient is in treatment.
    if (a.status === 'arrived') {
      await t.query(`UPDATE appointments SET status = 'in_treatment', started_at = now(), updated_at = now() WHERE id = $1`, [a.id]);
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'appointment.send_in', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref, from: 'arrived', to: 'in_treatment' } }, t);
    }
    if (body?.sign === true) {
      if (![complaint, history, notes, ...diagnoses, ...Object.values(answers)].some(Boolean)) throw new HttpError(409, 'EMPTY', 'Write the note before signing it.');
      await t.query('UPDATE visits SET notes_signed_at = now(), notes_signed_by = $2 WHERE id = $1', [v.id, user.id]);
      await markDone(t, v, 2);
      await recordPrescription(t, ctx, { a, visitId: v.id, rows: prescription });
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'visit.note_signed', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref } }, t);
    }
    if (body?.next === true) await markDone(t, v, 2);
    if (body?.skipPlan === true) { await markDone(t, v, 2); await markDone(t, v, 3, 'skipped'); }
    return { ok: true };
  });
}

/**
 * POST /visits/:id/ready { note }: vitals and intake are done, the patient can go in. The practitioner is told; the
 * queue shows it.
 */
export async function markReady(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.vitals) throw deny('recording vitals');
    v = needVisit(v);
    if (a.status !== 'arrived') throw new HttpError(409, 'WRONG_STATUS', `This appointment is ${statusLabel(a.status).toLowerCase()} already.`);
    const errors = {};
    const note = text(body?.note, 300, 'note', errors);
    if (Object.keys(errors).length) throw validationError(errors);
    await t.query('UPDATE visits SET ready_at = now(), ready_by = $2, ready_note = $3, updated_at = now() WHERE id = $1', [v.id, user.id, note]);
    const patient = (await t.query('SELECT name FROM patients WHERE id = $1', [a.patient_id])).rows[0].name;
    await notify(t, clinic.id, [a.practitioner_id], { kind: 'visit', title: `Ready for you: ${patient}`, body: note || `Vitals recorded by ${user.name}`, path: `visits/${a.id}` }, user.id);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'visit.ready', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref } }, t);
    return { ok: true };
  });
}

/**
 * POST /visits/:id/prescription { prescription, reason }: a new prescription once the notes are signed. The one in
 * force is kept as "replaced", with the reason; the signed note itself doesn't change.
 */
export async function revisePrescription(ctx, id, body) {
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.write) throw deny('writing prescriptions');
    v = needVisit(v);
    if (!v.signed_at && !v.notes_signed_at) throw new HttpError(409, 'NOT_SIGNED', 'The notes aren’t signed yet: change the prescription in them.');
    const errors = {};
    const rows = checkRx(body?.prescription, errors);
    if (!rows.length && !Object.keys(errors).length) errors['prescription.0.medicine'] = 'Enter the medicine';
    const old = await activeRx(t, v.id);
    const reason = text(body?.reason, 200, 'reason', errors);
    if (old && !reason) errors.reason = 'Say why it changes';
    if (Object.keys(errors).length) throw validationError(errors);
    if (old) await retirePrescription(t, ctx, old, 'replaced', reason);
    const rx = await recordPrescription(t, ctx, { a, visitId: v.id, rows, replaces: old?.id ?? null });
    return { id: rx.id, number: rx.number };
  });
}

const NOTE_FIELDS = { complaint: 'complaint', history: 'history', notes: 'notes', diagnoses: 'diagnoses', prescription: 'prescription', answers: 'assessment' };

/**
 * Logs a change to the clinical note (what changed, not the text). The note is saved as it is written, so one entry
 * per person and visit every 10 minutes is enough.
 */
async function notesChanged(t, { clinic, user, ip }, a, v, next) {
  const before = { complaint: v.complaint ?? '', history: v.history ?? '', notes: v.notes ?? '', diagnoses: v.diagnoses ?? [], prescription: v.prescription ?? [], answers: v.assessment?.answers ?? {} };
  const fields = Object.keys(NOTE_FIELDS).filter((k) => JSON.stringify(before[k] ?? '') !== JSON.stringify(next[k] ?? ''));
  if (!fields.length) return;
  const recent = (await t.query(
    `SELECT 1 FROM audit_log WHERE action = 'visit.notes_changed' AND actor_id = $1 AND target_id = $2 AND created_at > now() - interval '10 minutes' LIMIT 1`,
    [user.id, a.id],
  )).rows.length;
  if (recent) return;
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'visit.notes_changed', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref, fields: fields.map((k) => NOTE_FIELDS[k]) } }, t);
}

/** Records who shared (or stopped sharing) the visit summary, and logs it. */
async function summaryShared(t, { clinic, user, ip }, a, v, share) {
  await t.query('UPDATE visits SET summary_shared_at = CASE WHEN $2 THEN now() END, summary_shared_by = CASE WHEN $2 THEN $3::uuid END WHERE id = $1', [v.id, share, user.id]);
  await audit({ actorType: 'clinic_user', actorId: user.id, action: share ? 'visit.summary_shared' : 'visit.summary_unshared', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref, title: a.service } }, t);
}

/** POST /visits/:id/share { shared }: share the visit summary with the patient, or stop; also after the notes are signed. */
export async function shareSummary(ctx, id, body) {
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.share) throw deny('sharing records with the patient');
    v = needVisit(v);
    const share = body?.shared === true;
    if (share && v.restricted) throw new HttpError(409, 'RESTRICTED', 'A restricted note isn’t shared with the patient.');
    if (share !== v.share_summary) {
      await t.query('UPDATE visits SET share_summary = $2, updated_at = now() WHERE id = $1', [v.id, share]);
      await summaryShared(t, ctx, a, v, share);
      // Before the visit is signed the patient can't open it yet: they are told then.
      if (share && v.signed_at) await recordShared(t, ctx.clinic, a.patient_id, 'summary', v.id);
    }
    return { shareSummary: share };
  });
}

// ---------------------------------------------------------------- 3 treatment plan
async function checkPlanItems(t, clinic, body, errors) {
  const services = new Map((await t.query('SELECT id, name, price FROM clinic_services WHERE clinic_id = $1', [clinic.id])).rows.map((s) => [s.id, s]));
  const staff = new Set((await t.query('SELECT id FROM clinic_users WHERE clinic_id = $1 AND is_practitioner', [clinic.id])).rows.map((r) => r.id));
  const items = Array.isArray(body?.items) ? body.items : [];
  if (items.length > 60) errors.items = 'Up to 60 procedures';
  return items.map((it, i) => {
    const s = services.get(it?.serviceId);
    if (!s) errors[`items.${i}.serviceId`] = 'Choose a procedure';
    const price = it?.price === '' || it?.price == null ? Number(s?.price ?? 0) : Number(it.price);
    if (!(price >= 0) || price > 10_000_000) errors[`items.${i}.price`] = 'Enter a price';
    if (it?.practitionerId && !staff.has(it.practitionerId)) errors[`items.${i}.practitionerId`] = 'Choose a practitioner';
    if (it?.plannedOn && !DATE.test(it.plannedOn)) errors[`items.${i}.plannedOn`] = 'Choose a date';
    const stage = Math.min(Math.max(1, Math.floor(Number(it?.stage) || 1)), 10);
    return {
      id: isUuid(it?.id) ? it.id : null, stage, serviceId: s?.id ?? null, name: s?.name ?? '', area: text(it?.area, 60, `items.${i}.area`, errors),
      practitionerId: it?.practitionerId || null, plannedOn: it?.plannedOn || null, price: r2(price), today: it?.today === true, sort: i,
    };
  });
}
const priced = (rows) => rows.filter((r) => r.status !== 'cancelled').map((r) => `${r.stage}|${r.service_id ?? r.serviceId}|${r.area}|${Number(r.price)}`).sort().join(';');

export async function savePlan(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.write) throw deny('treatment plans');
    v = needVisit(v);
    const errors = {};
    const title = text(body?.title, 120, 'title', errors) || 'Treatment plan';
    const stageTitles = (Array.isArray(body?.stages) ? body.stages : []).slice(0, 10).map((s, i) => ({ no: i + 1, title: text(s?.title, 60, `stages.${i}.title`, errors) || `Stage ${i + 1}` }));
    const items = await checkPlanItems(t, clinic, body, errors);
    if (Object.keys(errors).length) throw validationError(errors);
    let plan = await planOf(clinic, a.patient_id, t);
    if (plan) await t.query('SELECT 1 FROM treatment_plans WHERE id = $1 FOR UPDATE', [plan.id]);
    if (!plan) {
      plan = (await t.query(
        'INSERT INTO treatment_plans (clinic_id, patient_id, visit_id, title, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *',
        [clinic.id, a.patient_id, v.id, title, user.id],
      )).rows[0];
    }
    const before = (await t.query('SELECT * FROM treatment_plan_items WHERE plan_id = $1', [plan.id])).rows;
    const byId = new Map(before.map((r) => [r.id, r]));
    const kept = new Set();
    for (const it of items) {
      const old = it.id ? byId.get(it.id) : null;
      if (old) {
        kept.add(old.id);
        if (old.status === 'done') continue; // Done procedures stay as they were.
        await t.query(
          `UPDATE treatment_plan_items SET stage = $2, service_id = $3, name = $4, area = $5, practitioner_id = $6, planned_on = $7, price = $8, status = $9, sort = $10 WHERE id = $1`,
          [old.id, it.stage, it.serviceId, it.name, it.area, it.practitionerId, it.plannedOn, it.price, it.today ? 'today' : 'planned', it.sort],
        );
      } else {
        await t.query(
          `INSERT INTO treatment_plan_items (plan_id, stage, service_id, name, area, practitioner_id, planned_on, price, status, sort) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [plan.id, it.stage, it.serviceId, it.name, it.area, it.practitionerId, it.plannedOn, it.price, it.today ? 'today' : 'planned', it.sort],
        );
      }
    }
    for (const old of before) if (!kept.has(old.id) && old.status !== 'done') await t.query('DELETE FROM treatment_plan_items WHERE id = $1', [old.id]);
    // Changing what an accepted plan contains or costs makes a new version for the patient to accept again.
    const after = (await t.query('SELECT * FROM treatment_plan_items WHERE plan_id = $1', [plan.id])).rows;
    const changed = priced(before) !== priced(after);
    const reopen = changed && ['accepted', 'in_progress'].includes(plan.status);
    const stages = stageTitles.length ? stageTitles : plan.stages;
    await t.query(
      `UPDATE treatment_plans SET title = $2, stages = $3, version = version + $4, status = CASE WHEN $4 = 1 THEN 'proposed' ELSE status END,
              accepted_at = CASE WHEN $4 = 1 THEN NULL ELSE accepted_at END, updated_at = now() WHERE id = $1`,
      [plan.id, title, JSON.stringify(stages), reopen ? 1 : 0],
    );
    if (body?.next === true) await markDone(t, v, 3);
    if (reopen) await audit({ actorType: 'clinic_user', actorId: user.id, action: 'plan.revised', clinicId: clinic.id, targetType: 'patient', targetId: a.patient_id, ip, meta: { title, version: plan.version + 1 } }, t);
    return { ok: true, revised: reopen };
  });
}

export async function planStatus(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.write) throw deny('treatment plans');
    const plan = await planOf(clinic, a.patient_id, t);
    if (!plan) throw new HttpError(409, 'NO_PLAN', 'Add procedures to the plan first.');
    const count = Number((await t.query(`SELECT count(*) AS n FROM treatment_plan_items WHERE plan_id = $1 AND status <> 'cancelled'`, [plan.id])).rows[0].n);
    const action = body?.action;
    if (action === 'propose') {
      if (plan.status !== 'draft') throw new HttpError(409, 'WRONG_STATUS', 'This plan was already proposed.');
      if (!count) throw new HttpError(409, 'EMPTY', 'Add procedures to the plan first.');
      await t.query(`UPDATE treatment_plans SET status = 'proposed', updated_at = now() WHERE id = $1`, [plan.id]);
    } else if (action === 'accept') {
      if (!['draft', 'proposed'].includes(plan.status)) throw new HttpError(409, 'WRONG_STATUS', 'This plan is already accepted.');
      if (!count) throw new HttpError(409, 'EMPTY', 'Add procedures to the plan first.');
      const errors = {};
      if (!ACCEPT_HOW[body?.how]) errors.how = 'Choose how the patient accepted';
      const name = text(body?.name, 120, 'name', errors);
      if (!name) errors.name = 'Enter who accepted (the patient or guardian)';
      if (Object.keys(errors).length) throw validationError(errors);
      await t.query(
        `UPDATE treatment_plans SET status = 'accepted', accepted_at = now(), accepted_how = $2, accepted_name = $3, recorded_by = $4, updated_at = now() WHERE id = $1`,
        [plan.id, body.how, name, user.id],
      );
    } else if (action === 'decline') {
      if (!['draft', 'proposed'].includes(plan.status)) throw new HttpError(409, 'WRONG_STATUS', 'This plan was already accepted. Change the plan instead.');
      const reason = String(body?.reason ?? '').trim();
      if (!reason) throw validationError({ reason: 'Enter why the patient declined' });
      if (reason.length > 300) throw validationError({ reason: 'Use at most 300 characters' });
      await t.query(`UPDATE treatment_plans SET status = 'declined', declined_reason = $2, updated_at = now() WHERE id = $1`, [plan.id, reason]);
      await t.query(`UPDATE treatment_plan_items SET status = 'cancelled' WHERE plan_id = $1 AND status IN ('planned', 'today')`, [plan.id]);
    } else {
      throw validationError({ action: 'Choose what to do' });
    }
    await audit({ actorType: 'clinic_user', actorId: user.id, action: `plan.${action}`, clinicId: clinic.id, targetType: 'patient', targetId: a.patient_id, ip, meta: { title: plan.title, version: plan.version } }, t);
    return { ok: true };
  });
}

/** "Next" on a step that only needs looking at (3 plan, 6 payment with the rest left on account, 7 receipt). */
export async function stepDone(ctx, id, body) {
  return inVisit(ctx, id, async (t, a, v, can) => {
    v = needVisit(v);
    const step = Number(body?.step);
    if (step === 3 && !can.write) throw deny('treatment plans');
    if ([6, 7].includes(step) && !can.billing) throw deny('taking payments');
    if (![3, 6, 7].includes(step)) throw validationError({ step: 'Choose a step' });
    if (step === 6) {
      const inv = (await t.query('SELECT status FROM invoices WHERE visit_id = $1', [v.id])).rows[0];
      if (inv?.status === 'draft') throw new HttpError(409, 'NOT_ISSUED', 'Issue the invoice first.');
    }
    await markDone(t, v, step);
    return { ok: true };
  });
}

// ---------------------------------------------------------------- 4 procedures done, sign and complete
/** Which tax a service's line gets. A clinic without a tax number isn't registered, so it charges none, whatever the service says. */
export async function taxRates(t, clinic) {
  const fallback = await defaultTaxRateId(clinic, t);
  const rates = new Map((await t.query('SELECT id, name, rate FROM clinic_tax_rates WHERE clinic_id = $1', [clinic.id])).rows.map((r) => [r.id, r]));
  const none = { name: 'No tax', rate: 0 };
  return (rateId) => {
    const rate = rates.get(rateId) ?? rates.get(fallback) ?? none;
    return clinic.tax_id || !Number(rate.rate) ? rate : none;
  };
}
/** One invoice line: discount, then tax on what is left (or taken out of it when prices include tax). */
export function line(price, qty, discountPct, rate, inclusive) {
  const gross = r2(price * qty);
  const discount = r2(gross * discountPct / 100);
  const base = r2(gross - discount);
  const tax = inclusive ? r2(base * rate / (100 + rate)) : r2(base * rate / 100);
  return { gross, discount, tax, amount: inclusive ? base : r2(base + tax) };
}
export async function recompute(t, invoiceId) {
  const items = (await t.query('SELECT * FROM invoice_items WHERE invoice_id = $1', [invoiceId])).rows;
  const inv = (await t.query('SELECT prices_include_tax FROM invoices WHERE id = $1', [invoiceId])).rows[0];
  let subtotal = 0; let discount = 0; let tax = 0; let total = 0;
  for (const i of items) {
    const l = line(Number(i.price), Number(i.qty), Number(i.discount_pct), Number(i.tax_rate), inv.prices_include_tax);
    await t.query('UPDATE invoice_items SET discount = $2, tax = $3, amount = $4 WHERE id = $1', [i.id, l.discount, l.tax, l.amount]);
    subtotal += l.gross; discount += l.discount; tax += l.tax; total += l.amount;
  }
  await t.query('UPDATE invoices SET subtotal = $2, discount = $3, tax = $4, total = $5, updated_at = now() WHERE id = $1', [invoiceId, r2(subtotal), r2(discount), r2(tax), r2(total)]);
}

export async function signVisit(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    // A test-only visit (lab, scan) is signed by whoever did the test.
    if (!can.write && !(a.test_only && can.vitals)) throw deny('signing visit notes');
    v = needVisit(v);
    if (v.signed_at) throw new HttpError(409, 'LOCKED', 'This visit was already signed.');
    if (!['arrived', 'in_treatment', 'completed'].includes(a.status)) throw new HttpError(409, 'WRONG_STATUS', `This appointment is ${statusLabel(a.status).toLowerCase()}.`);
    const errors = {};
    const plan = await planOf(clinic, a.patient_id, t);
    const planItems = plan ? new Map((await t.query(`SELECT * FROM treatment_plan_items WHERE plan_id = $1 AND status IN ('planned', 'today')`, [plan.id])).rows.map((r) => [r.id, r])) : new Map();
    const services = new Map((await t.query('SELECT id, name, price, tax_rate_id FROM clinic_services WHERE clinic_id = $1', [clinic.id])).rows.map((s) => [s.id, s]));
    const staff = new Set((await t.query(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND status <> 'disabled'`, [clinic.id])).rows.map((r) => r.id));
    const rows = (Array.isArray(body?.items) ? body.items : []).slice(0, 60).map((it, i) => {
      const pi = it?.planItemId ? planItems.get(it.planItemId) : null;
      if (it?.planItemId && !pi) errors[`items.${i}.planItemId`] = 'This planned procedure isn’t open any more';
      const s = services.get(pi ? pi.service_id : it?.serviceId);
      if (!pi && !s) errors[`items.${i}.serviceId`] = 'Choose a procedure';
      const price = it?.price === '' || it?.price == null ? Number(pi?.price ?? s?.price ?? 0) : Number(it.price);
      if (!(price >= 0) || price > 10_000_000) errors[`items.${i}.price`] = 'Enter the charge';
      if (it?.done && it?.performedBy && !staff.has(it.performedBy)) errors[`items.${i}.performedBy`] = 'Choose who did it';
      return {
        planItem: pi, service: s, name: pi?.name ?? s?.name ?? '', area: text(it?.area ?? pi?.area, 60, `items.${i}.area`, errors),
        performedBy: it?.performedBy || a.practitioner_id, notes: text(it?.notes, 500, `items.${i}.notes`, errors),
        materials: text(it?.materials, 300, `items.${i}.materials`, errors), price: r2(price), done: it?.done === true, sort: i,
      };
    });
    const note = text(body?.note, 2000, 'note', errors);
    if (Object.keys(errors).length) throw validationError(errors);

    const done = rows.filter((r) => r.done);
    for (const r of rows) {
      r.id = (await t.query(
        `INSERT INTO visit_procedures (visit_id, plan_item_id, service_id, name, area, performed_by, notes, price, done, sort, materials) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [v.id, r.planItem?.id ?? null, r.service?.id ?? null, r.name, r.area, r.performedBy, r.notes, r.price, r.done, r.sort, r.materials || null],
      )).rows[0].id;
      if (r.planItem) await t.query('UPDATE treatment_plan_items SET status = $2, done_visit_id = $3 WHERE id = $1', [r.planItem.id, r.done ? 'done' : 'planned', r.done ? v.id : null]);
    }
    // Planned for today but not done: back to planned.
    if (plan) {
      await t.query(`UPDATE treatment_plan_items SET status = 'planned' WHERE plan_id = $1 AND status = 'today'`, [plan.id]);
      const left = Number((await t.query(`SELECT count(*) AS n FROM treatment_plan_items WHERE plan_id = $1 AND status = 'planned'`, [plan.id])).rows[0].n);
      const any = Number((await t.query(`SELECT count(*) AS n FROM treatment_plan_items WHERE plan_id = $1 AND status = 'done'`, [plan.id])).rows[0].n);
      if (['accepted', 'in_progress'].includes(plan.status) && any) {
        await t.query('UPDATE treatment_plans SET status = $2, updated_at = now() WHERE id = $1', [plan.id, left ? 'in_progress' : 'completed']);
      }
    }
    await t.query(
      `UPDATE visits SET signed_at = now(), signed_by = $2, notes_signed_at = coalesce(notes_signed_at, now()), notes_signed_by = coalesce(notes_signed_by, $2), procedure_note = $3, procedure_draft = NULL, consent_on_file = $4, aftercare_shared = $5,
              done = done || jsonb_build_object('2', coalesce(done->>'2', now()::text), '3', coalesce(done->>'3', 'skipped'), '4', now()::text), updated_at = now()
        WHERE id = $1`,
      [v.id, user.id, note, body?.consentOnFile === true, body?.aftercareShared === true],
    );
    if (a.status !== 'completed') {
      await t.query(`UPDATE appointments SET status = 'completed', started_at = coalesce(started_at, now()), completed_at = now(), updated_at = now() WHERE id = $1`, [a.id]);
    }
    if (!v.notes_signed_at) await recordPrescription(t, ctx, { a, visitId: v.id, rows: v.prescription ?? [] });
    // The draft invoice: what was done, and the visit's lab tests and medicines waiting to be billed.
    const waiting = Number((await t.query('SELECT count(*) AS n FROM patient_charges WHERE visit_id = $1 AND invoice_item_id IS NULL', [v.id])).rows[0].n);
    if (done.length || waiting) {
      const rateOf = await taxRates(t, clinic);
      const inv = (await t.query(
        'INSERT INTO invoices (clinic_id, patient_id, visit_id, prices_include_tax) VALUES ($1, $2, $3, $4) RETURNING id',
        [clinic.id, a.patient_id, v.id, invoicingOf(clinic).pricesIncludeTax === true],
      )).rows[0];
      for (const [i, r] of done.entries()) {
        const rate = rateOf(r.service?.tax_rate_id);
        await t.query(
          `INSERT INTO invoice_items (invoice_id, procedure_id, service_id, name, price, tax_name, tax_rate, sort) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [inv.id, r.id, r.service?.id ?? null, r.area ? `${r.name} (${r.area})` : r.name, r.price, rate.name, Number(rate.rate), i],
        );
      }
      await billCharges(t, clinic, inv, { patientId: a.patient_id, visitId: v.id }, rateOf);
      await recompute(t, inv.id);
    } else {
      await t.query(`UPDATE visits SET done = done || '{"5": "skipped", "6": "skipped", "7": "skipped"}' WHERE id = $1`, [v.id]);
      // Nothing to bill: a deposit paid for the visit stays with the patient as an advance.
      await keepRestOfDeposits(t, clinic, a, user.id);
    }
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'visit.signed', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip,
      meta: { ref: a.ref, procedures: done.map((r) => r.name) },
    }, t);
    if (done.length || waiting) {
      const { total } = (await t.query(`SELECT total FROM invoices WHERE visit_id = $1 AND status = 'draft' ORDER BY created_at DESC LIMIT 1`, [v.id])).rows[0];
      await readyToBill(t, clinic, a.id, { amount: total, actorId: user.id });
    }
    if (v.share_summary && !v.restricted) await recordShared(t, clinic, a.patient_id, 'summary', v.id);
    return { ok: true, billed: done.length + waiting };
  });
}

/**
 * POST /visits/:id/addendum { text }: something added to signed notes (V02). The signed note stays as it was; the
 * addendum is kept with who wrote it and when, and logged.
 */
export async function addAddendum(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.write) throw deny('writing visit notes');
    v = needVisit(v);
    if (!v.signed_at && !v.notes_signed_at) throw new HttpError(409, 'NOT_SIGNED', 'The notes aren’t signed yet: change them directly.');
    if (v.restricted && !(can.restricted === 'all' || (can.restricted === 'author' && v.author_id === user.id))) throw new HttpError(403, 'FORBIDDEN', 'This note is restricted to its author.');
    const s = String(body?.text ?? '').trim();
    if (s.length < 3) throw validationError({ text: 'Write the addendum' });
    if (s.length > 4000) throw validationError({ text: 'Use at most 4000 characters' });
    const d = (await t.query('INSERT INTO visit_addenda (clinic_id, visit_id, author_id, body) VALUES ($1, $2, $3, $4) RETURNING id, created_at', [clinic.id, v.id, user.id, s])).rows[0];
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'visit.addendum', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref, length: s.length } }, t);
    return { addendum: { id: d.id, text: s, at: d.created_at, by: user.display_name || user.name } };
  });
}

/**
 * POST /visits/:id/procedures { items }: procedures a nurse or assistant performed, recorded before the practitioner
 * signs (V04). The practitioner's sign-off starts from this list; only signing puts anything on the invoice.
 */
export async function saveProcedureDraft(ctx, id, body) {
  const { clinic, user } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.vitals) throw deny('recording procedures');
    v = needVisit(v);
    if (v.signed_at) throw new HttpError(409, 'LOCKED', 'This visit was already signed.');
    const errors = {};
    const services = new Set((await t.query('SELECT id FROM clinic_services WHERE clinic_id = $1', [clinic.id])).rows.map((r) => r.id));
    const staff = new Set((await t.query(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND status <> 'disabled'`, [clinic.id])).rows.map((r) => r.id));
    const items = (Array.isArray(body?.items) ? body.items : []).slice(0, 60).map((it, i) => {
      if (!it?.planItemId && !services.has(it?.serviceId)) errors[`items.${i}.serviceId`] = 'Choose a procedure';
      const performedBy = it?.performedBy || user.id;
      if (!staff.has(performedBy)) errors[`items.${i}.performedBy`] = 'Choose who did it';
      return {
        planItemId: isUuid(it?.planItemId) ? it.planItemId : null, serviceId: isUuid(it?.serviceId) ? it.serviceId : null, name: text(it?.name, 200, `items.${i}.name`, errors),
        area: text(it?.area, 60, `items.${i}.area`, errors), performedBy, notes: text(it?.notes, 500, `items.${i}.notes`, errors),
        materials: text(it?.materials, 300, `items.${i}.materials`, errors), price: it?.price ?? '', done: it?.done === true,
      };
    });
    if (Object.keys(errors).length) throw validationError(errors);
    await t.query('UPDATE visits SET procedure_draft = $2, updated_at = now() WHERE id = $1', [v.id, JSON.stringify({ items, by: user.display_name || user.name, at: new Date().toISOString() })]);
    return { ok: true };
  });
}

// ---------------------------------------------------------------- 5 invoice
async function draftInvoice(t, v) {
  const inv = (await t.query('SELECT * FROM invoices WHERE visit_id = $1 FOR UPDATE', [needVisit(v).id])).rows[0];
  if (!inv) throw new HttpError(409, 'NO_INVOICE', 'Sign the procedures done first.');
  return inv;
}

export async function saveInvoice(ctx, id, body) {
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.billing) throw deny('invoices');
    const inv = await draftInvoice(t, v);
    if (inv.status !== 'draft') throw new HttpError(409, 'ISSUED', 'An issued invoice can’t be changed.');
    const errors = {};
    const items = new Map((await t.query('SELECT id, name, discount_pct FROM invoice_items WHERE invoice_id = $1', [inv.id])).rows.map((r) => [r.id, r]));
    const changes = (Array.isArray(body?.items) ? body.items : []).map((it, i) => {
      if (!items.has(it?.id)) errors[`items.${i}.id`] = 'That line isn’t on this invoice';
      const qty = Number(it?.qty ?? 1);
      if (!Number.isInteger(qty) || qty < 1 || qty > 99) errors[`items.${i}.qty`] = 'Enter 1 to 99';
      const pct = Number(it?.discountPct ?? 0);
      if (!(pct >= 0 && pct <= 100)) errors[`items.${i}.discountPct`] = 'Enter 0 to 100';
      return { id: it?.id, qty, pct: r2(pct) };
    });
    // Above the person's own limit: a manager (anyone whose role allows that much) approves with their 2-step code.
    const over = changes.filter((c) => c.pct > can.discountLimit && c.pct !== Number(items.get(c.id)?.discount_pct));
    let approvedBy = null;
    if (over.length && !Object.keys(errors).length) {
      const most = Math.max(...over.map((c) => c.pct));
      const by = body?.approval?.by;
      if (!by) {
        over.forEach((c) => { errors[`items.${changes.indexOf(c)}.discountPct`] = `Your discount limit is ${can.discountLimit}%. Ask a manager for more.`; });
        throw validationError(errors, 'A manager needs to approve a discount above your limit.');
      }
      approvedBy = await approveDiscount(t, ctx, most, body.approval);
    }
    const taxId = String(body?.billToTaxId ?? '').trim().toUpperCase();
    if (taxId && !/^[0-9A-Z]{8,20}$/.test(taxId)) errors.billToTaxId = 'Enter a valid tax number (e.g. GSTIN)';
    if (Object.keys(errors).length) throw validationError(errors);
    for (const c of changes) await t.query('UPDATE invoice_items SET qty = $2, discount_pct = $3 WHERE id = $1', [c.id, c.qty, c.pct]);
    await t.query('UPDATE invoices SET bill_to_tax_id = $2 WHERE id = $1', [inv.id, taxId]);
    await recompute(t, inv.id);
    // Discounts are audited: who gave how much, on what.
    const lines = changes.filter((c) => Number(items.get(c.id).discount_pct) !== c.pct).map((c) => `${items.get(c.id).name}: ${Number(items.get(c.id).discount_pct)}% → ${c.pct}%`);
    if (lines.length) {
      await audit({ actorType: 'clinic_user', actorId: ctx.user.id, action: 'invoice.discount', clinicId: ctx.clinic.id, targetType: 'invoice', targetId: inv.id, ip: ctx.ip, meta: { lines, limit: can.discountLimit, ...(approvedBy ? { approvedBy: approvedBy.name } : {}) } }, t);
    }
    return { ok: true };
  });
}


export async function issueInvoice(ctx, id) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.billing) throw deny('invoices');
    const inv = await draftInvoice(t, v);
    if (inv.status !== 'draft') throw new HttpError(409, 'ISSUED', 'This invoice was already issued.');
    const number = await nextNumber(t, clinic, 'invoice');
    const total = Number(inv.total);
    // A deposit paid online for this booking is deducted.
    const deposits = (await t.query(
      `SELECT * FROM patient_payments pp WHERE appointment_id = $1 AND kind = 'deposit' AND status = 'paid'
          AND NOT EXISTS (SELECT 1 FROM invoice_payments ip WHERE ip.patient_payment_id = pp.id)`,
      [a.id],
    )).rows;
    let paid = 0;
    for (const d of deposits) {
      const amount = r2(Math.min(Number(d.amount), total - paid));
      if (amount <= 0) break;
      await t.query(
        `INSERT INTO invoice_payments (clinic_id, invoice_id, patient_payment_id, method, amount, reference, state, collected_at) VALUES ($1, $2, $3, 'deposit', $4, $5, 'gateway_verified', $6)`,
        [clinic.id, inv.id, d.id, amount, d.receipt_no ?? d.provider_ref ?? '', d.paid_at ?? new Date()],
      );
      paid = r2(paid + amount);
    }
    // More deposit than bill: the rest is kept as an advance.
    await keepRestOfDeposits(t, clinic, a, user.id);
    // Then the patient's advances (credit notes kept on their account).
    if (paid < total) paid = r2(paid + await applyAdvances(t, clinic, inv, r2(total - paid)));
    const state = paymentStateOf({ total, paid });
    await t.query(
      `UPDATE invoices SET status = 'issued', number = $2, issued_at = now(), issued_by = $3, paid = $4, payment_state = $5, updated_at = now() WHERE id = $1`,
      [inv.id, number, user.id, paid, state],
    );
    await markDone(t, v, 5);
    if (state === 'paid') await markDone(t, v, 6);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'invoice.issued', clinicId: clinic.id, targetType: 'invoice', targetId: inv.id, ip, meta: { number, total } }, t);
    await invoiceIssued(t, clinic, inv.id, user.id);
    return { ok: true, number };
  });
}

// ---------------------------------------------------------------- 6 payment, 7 receipt
/**
 * POST /visits/:id/invoice/lines { serviceId? | name, price, qty, taxRateId? }: adds an item, such as a product or an
 * extra service, to the draft invoice; { charges: [id] } adds lab tests and medicines waiting to be billed.
 * { remove: lineId } takes a line off. Issued invoices never change.
 */
export async function editInvoiceLines(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.billing) throw deny('invoices');
    const inv = await draftInvoice(t, v);
    if (inv.status !== 'draft') throw new HttpError(409, 'ISSUED', 'An issued invoice can’t be changed.');
    if (body?.remove) {
      const row = isUuid(body.remove) && (await t.query('SELECT id, name FROM invoice_items WHERE id = $1 AND invoice_id = $2', [body.remove, inv.id])).rows[0];
      if (!row) throw new HttpError(404, 'NOT_FOUND', 'That line isn’t on this invoice.');
      await t.query('DELETE FROM invoice_items WHERE id = $1', [row.id]);
      await recompute(t, inv.id);
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'invoice.line_removed', clinicId: clinic.id, targetType: 'invoice', targetId: inv.id, ip, meta: { item: row.name } }, t);
      return { ok: true };
    }
    if (body?.charges) {
      const n = await billCharges(t, clinic, inv, { patientId: a.patient_id, ids: body.charges }, await taxRates(t, clinic));
      if (!n) throw validationError({ charges: 'Choose what to add' });
      await recompute(t, inv.id);
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'invoice.charges_added', clinicId: clinic.id, targetType: 'invoice', targetId: inv.id, ip, meta: { count: n } }, t);
      return { ok: true };
    }
    const errors = {};
    const service = body?.serviceId
      ? isUuid(body.serviceId) && (await t.query('SELECT id, name, price, tax_rate_id FROM clinic_services WHERE id = $1 AND clinic_id = $2', [body.serviceId, clinic.id])).rows[0]
      : null;
    if (body?.serviceId && !service) errors.serviceId = 'Choose a service';
    const name = service ? service.name : text(body?.name, 200, 'name', errors);
    if (!name) errors.name = 'Enter what it is';
    const price = body?.price === '' || body?.price == null ? Number(service?.price ?? NaN) : Number(body.price);
    if (!(price >= 0) || price > 10_000_000) errors.price = 'Enter the price';
    // Below the list price is a discount: it goes in the discount column, where the limit and a manager's code apply.
    else if (service?.price != null && price < Number(service.price) * (1 - can.discountLimit / 100) - 0.005) errors.price = `The list price is ${Number(service.price)}. Add it at that price and give the discount on its line.`;
    const qty = Number(body?.qty ?? 1);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) errors.qty = 'Enter 1 to 99';
    let rateId = service?.tax_rate_id ?? null;
    if (body?.taxRateId) {
      const r = isUuid(body.taxRateId) && (await t.query('SELECT id FROM clinic_tax_rates WHERE id = $1 AND clinic_id = $2', [body.taxRateId, clinic.id])).rows[0];
      if (!r) errors.taxRateId = 'Choose a tax rate';
      else rateId = r.id;
    }
    if (Object.keys(errors).length) throw validationError(errors);
    const rate = (await taxRates(t, clinic))(rateId);
    const sort = Number((await t.query('SELECT coalesce(max(sort), -1) + 1 AS n FROM invoice_items WHERE invoice_id = $1', [inv.id])).rows[0].n);
    await t.query(
      'INSERT INTO invoice_items (invoice_id, service_id, name, price, qty, tax_name, tax_rate, sort) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [inv.id, service?.id ?? null, name, r2(price), qty, rate.name, Number(rate.rate), sort],
    );
    await recompute(t, inv.id);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'invoice.line_added', clinicId: clinic.id, targetType: 'invoice', targetId: inv.id, ip, meta: { item: name, price: r2(price), qty } }, t);
    return { ok: true };
  });
}

export async function takePayment(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.billing) throw deny('taking payments');
    const inv = await draftInvoice(t, v);
    if (inv.status !== 'issued') throw new HttpError(409, 'NOT_ISSUED', 'Issue the invoice first.');
    await assertDayOpen(t, clinic);
    const due = dueOf(inv);
    const errors = {};
    const methods = deskMethodsOf(clinic);
    const rows = (Array.isArray(body?.payments) ? body.payments : []).slice(0, 6).map((p, i) => {
      if (!methods.includes(p?.method)) errors[`payments.${i}.method`] = 'Choose how they paid';
      const amount = r2(Number(p?.amount));
      if (!(amount > 0)) errors[`payments.${i}.amount`] = 'Enter the amount';
      const reference = text(p?.reference, 60, `payments.${i}.reference`, errors);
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
        `INSERT INTO invoice_payments (clinic_id, invoice_id, receipt_id, method, amount, reference, collected_by, collected_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [clinic.id, inv.id, receipt.id, p.method, p.amount, p.reference, user.id, receipt.created_at],
      );
    }
    await t.query('UPDATE invoices SET paid = $2, payment_state = $3, updated_at = now() WHERE id = $1', [inv.id, paid, paymentStateOf({ ...inv, paid })]);
    await markDone(t, v, 6);
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'payment.recorded', clinicId: clinic.id, targetType: 'invoice', targetId: inv.id, ip,
      meta: { invoice: inv.number, receipt: receipt.number, amount: sum, methods: rows.map((p) => p.method) },
    }, t);
    await paymentReceived(t, clinic, { invoiceId: inv.id, patientId: a.patient_id, amount: sum, receipt: receipt.number, forWhat: inv.number, actorId: user.id });
    return { ok: true, receiptId: receipt.id, number: receipt.number };
  });
}

export async function sendReceipt(ctx, id, receiptId, body) {
  const { clinic, user, ip } = ctx;
  const out = await inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.billing) throw deny('receipts');
    const r = isUuid(receiptId) && (await t.query(
      `SELECT r.*, i.number AS invoice_no, i.total AS invoice_total FROM receipts r JOIN invoices i ON i.id = r.invoice_id WHERE r.id = $1 AND i.visit_id = $2`,
      [receiptId, needVisit(v).id],
    )).rows[0];
    if (!r) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that receipt.');
    return { r, a };
  });
  const channel = body?.channel;
  if (!['whatsapp', 'sms', 'email'].includes(channel)) throw validationError({ channel: 'Choose WhatsApp, SMS or email' });
  const cur = clinic.currency || 'INR';
  const balance = Number(out.r.balance);
  const res = await sendChosen(clinic, 'receipt', {
    patientId: out.a.patient_id, channel, sentBy: user.id,
    vars: {
      receipt_number: out.r.number, invoice_number: out.r.invoice_no, amount: `${cur} ${Number(out.r.total).toFixed(2)}`,
      amount_due: balance > 0 ? `Balance due: ${cur} ${balance.toFixed(2)}.` : 'Paid in full. Thank you.',
    },
  });
  const address = res.to;
  if (res.status === 'failed') throw new HttpError(502, 'NOT_SENT', 'The message couldn’t be sent. Try again.');
  await query(`UPDATE receipts SET sent_by = (SELECT jsonb_agg(DISTINCT x) FROM jsonb_array_elements_text(sent_by || to_jsonb($2::text)) x) WHERE id = $1`, [out.r.id, channel]);
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'receipt.sent', clinicId: clinic.id, targetType: 'invoice', targetId: out.r.invoice_id, ip, meta: { receipt: out.r.number, channel } });
  return { ok: true, to: address };
}

/**
 * POST /plan/send {channel}: sends the patient their estimate with a link to review and accept it in the portal (CL-11).
 * A draft plan becomes proposed, since the patient now has it.
 */
export async function sendEstimate(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  const channel = body?.channel;
  if (!['whatsapp', 'sms', 'email'].includes(channel)) throw validationError({ channel: 'Choose WhatsApp, SMS or email' });
  const out = await inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.write) throw deny('treatment plans');
    const plan = await planOf(clinic, a.patient_id, t);
    if (!plan) throw new HttpError(409, 'NO_PLAN', 'Add procedures to the plan first.');
    const sum = (await t.query(`SELECT count(*)::int AS n, coalesce(sum(price), 0) AS total FROM treatment_plan_items WHERE plan_id = $1 AND status <> 'cancelled'`, [plan.id])).rows[0];
    const total = Number(sum.total);
    if (!sum.n) throw new HttpError(409, 'EMPTY', 'Add procedures to the plan first.');
    return { plan, total, patientId: a.patient_id };
  });
  const cur = clinic.currency || 'INR';
  const res = await sendChosen(clinic, 'estimate', {
    patientId: out.patientId, channel, sentBy: user.id,
    vars: { plan_title: out.plan.title, amount: `${cur} ${out.total.toFixed(2)}`, plan_link: `${config.clinicAppUrl}/my/plans/${out.plan.id}` },
  });
  if (res.status === 'failed') throw new HttpError(502, 'NOT_SENT', 'The message couldn’t be sent. Try again.');
  if (out.plan.status === 'draft') await query(`UPDATE treatment_plans SET status = 'proposed', updated_at = now() WHERE id = $1 AND status = 'draft'`, [out.plan.id]);
  await audit({
    actorType: 'clinic_user', actorId: user.id, action: 'plan.estimate_sent', clinicId: clinic.id, targetType: 'patient', targetId: out.patientId, ip,
    meta: { title: out.plan.title, version: out.plan.version, channel },
  });
  return { ok: true, to: res.to, status: out.plan.status === 'draft' ? 'proposed' : out.plan.status };
}

// ---------------------------------------------------------------- 8 follow-up
export async function closeVisit(ctx, id, body) {
  const { clinic, user, ip } = ctx;
  return inVisit(ctx, id, async (t, a, v, can) => {
    if (!can.desk) throw deny('booking follow-ups');
    v = needVisit(v);
    if (!v.signed_at) throw new HttpError(409, 'NOT_SIGNED', 'The procedures haven’t been signed off yet.');
    const kind = body?.kind;
    let followUp;
    if (kind === 'booked') {
      const next = (await t.query(
        `SELECT id FROM appointments WHERE clinic_id = $1 AND patient_id = $2 AND status = 'confirmed' AND starts_at > now() AND id <> $3 ORDER BY starts_at LIMIT 1`,
        [clinic.id, a.patient_id, a.id],
      )).rows[0];
      if (!next) throw validationError({ kind: 'Book the next visit first' });
      followUp = { kind, appointmentId: next.id };
    } else if (kind === 'remind') {
      const on = String(body?.remindOn ?? '');
      if (!DATE.test(on) || on <= clinicToday(clinic)) throw validationError({ remindOn: 'Choose a date after today' });
      const plan = await planOf(clinic, a.patient_id, t);
      const item = plan && isUuid(body?.planItemId)
        ? (await t.query(`SELECT * FROM treatment_plan_items WHERE id = $1 AND plan_id = $2`, [body.planItemId, plan.id])).rows[0] : null;
      const label = String(body?.label ?? '').trim().slice(0, 120) || item?.name || a.service;
      await t.query(`UPDATE patient_recalls SET status = 'cancelled' WHERE visit_id = $1 AND status = 'due'`, [v.id]);
      await t.query(
        `INSERT INTO patient_recalls (clinic_id, patient_id, visit_id, service_id, plan_item_id, label, remind_on, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [clinic.id, a.patient_id, v.id, item?.service_id ?? a.service_id, item?.id ?? null, label, on, user.id],
      );
      followUp = { kind, remindOn: on, label };
    } else if (kind === 'none') {
      followUp = { kind };
    } else {
      throw validationError({ kind: 'Choose a follow-up' });
    }
    await t.query(`UPDATE visits SET follow_up = $2, closed_at = now(), done = done || jsonb_build_object('8', now()::text), updated_at = now() WHERE id = $1`, [v.id, JSON.stringify(followUp)]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'visit.closed', clinicId: clinic.id, targetType: 'appointment', targetId: a.id, ip, meta: { ref: a.ref, followUp: kind } }, t);
    return { ok: true };
  });
}

/** Today's "Follow-ups to book": dismiss one. */
export async function dismissRecall({ clinic, user }, recallId) {
  if (!['all', 'own'].includes(user.permissions?.['appointments.manage'])) throw deny('booking follow-ups');
  const r = isUuid(recallId) && (await query(`UPDATE patient_recalls SET status = 'cancelled' WHERE id = $1 AND clinic_id = $2 AND status = 'due' RETURNING id`, [recallId, clinic.id])).rows[0];
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'That follow-up isn’t on the list.');
  return { ok: true };
}
