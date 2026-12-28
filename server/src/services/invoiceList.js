// The Invoices page: the list with its filters (search, state, payment, dates, practitioner), a page at a time, with
// the count and what is due of everything the filters match, and the same rows for "Download CSV".
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { addDays, localParts, zonedInstant } from '../lib/zonedTime.js';
import { INVOICE_SELECT, PAYMENT_STATE, invoiceRow, requireView, seesAll } from './billing.js';
import { ownIds } from './ownScope.js';
import { loadPatient } from './patients.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id ?? ''));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const PAGE = 50;
const EXPORT_LIMIT = 5000;

/** Someone without "all" sees the invoices they issued and those of their own patients' visits. $n: ids, $n+1: the person. */
const ownSql = (n) => `($${n}::uuid[] IS NULL OR i.issued_by = $${n + 1} OR EXISTS (SELECT 1 FROM visits ov JOIN appointments oa ON oa.id = ov.appointment_id WHERE ov.id = i.visit_id AND oa.practitioner_id = ANY($${n})))`;

/** May this person see (and act on) this invoice? Those who see all may; others only their own. */
export async function mayTouchInvoice(clinic, user, invoiceId) {
  if (seesAll(user)) return true;
  const { rows } = await query(`SELECT 1 FROM invoices i WHERE i.clinic_id = $1 AND ${ownSql(2)} AND i.id = $4`, [clinic.id, await ownIds(user), user.id, invoiceId]);
  return rows.length > 0;
}

const DUE = `CASE WHEN i.status = 'issued' THEN greatest(i.total - i.credited - (i.paid - i.refunded), 0) ELSE 0 END`;
const WHEN = 'coalesce(i.issued_at, i.created_at)';

/** The filters as SQL: `base` (whose, dates, practitioner, payment) also counts the states; `where` adds search and state. */
async function filtersOf(clinic, user, q) {
  // One patient's bills are part of their record: whoever may open it (checked here) sees all of them, and nothing else.
  const patient = isUuid(q.patient) ? (await loadPatient(clinic, user, q.patient)).id : null;
  const mine = seesAll(user) || patient ? null : await ownIds(user);
  const params = [clinic.id, mine, user.id];
  const p = (v) => `$${params.push(v)}`;
  const own = ['i.clinic_id = $1', ownSql(2)];
  if (patient) own.push(`i.patient_id = ${p(patient)}`);
  const base = [...own];
  const tz = clinic.timezone || 'UTC';
  const from = DATE.test(q.from ?? '') ? q.from : null;
  const to = DATE.test(q.to ?? '') ? q.to : null;
  if (from && to && from > to) throw validationError({ to: 'Choose an end on or after the start' });
  if (from) base.push(`${WHEN} >= ${p(zonedInstant(from, '00:00', tz))}`);
  if (to) base.push(`${WHEN} < ${p(zonedInstant(addDays(to, 1), '00:00', tz))}`);
  if (isUuid(q.practitioner)) {
    base.push(`EXISTS (SELECT 1 FROM appointments pa WHERE pa.id = coalesce(v.appointment_id, i.missed_appointment_id) AND pa.practitioner_id = ${p(q.practitioner)})`);
  }
  if (Object.hasOwn(PAYMENT_STATE, q.payment ?? '')) {
    // A fully refunded invoice is cancelled and still shows as refunded; the other states are of issued invoices.
    base.push(`i.payment_state = ${p(q.payment)} AND i.status ${['refunded', 'part_refunded'].includes(q.payment) ? `<> 'draft'` : `= 'issued'`}`);
  }
  const baseParams = [...params];
  const where = [...base];
  const text = String(q.q ?? '').trim().slice(0, 60);
  if (text.length >= 2) {
    const like = p(`%${text.toLowerCase()}%`);
    where.push(`(lower(coalesce(i.number, '')) LIKE ${like} OR lower(p.name) LIKE ${like} OR lower(p.patient_no) LIKE ${like})`);
  }
  const show = String(q.show ?? '');
  if (show === 'owing') where.push(`i.status = 'issued' AND i.payment_state IN ('unpaid', 'partially_paid')`);
  else if (show === 'draft') where.push(`i.status = 'draft'`);
  else if (show === 'paid') where.push(`i.status = 'issued' AND i.payment_state = 'paid'`);
  else if (show === 'refunded') where.push('i.refunded > 0');
  if (q.issued === '1') where.push(`i.status = 'issued'`);
  return { own: own.join(' AND '), ownParams: [clinic.id, mine, user.id, ...(patient ? [patient] : [])], base: base.join(' AND '), baseParams, where: where.join(' AND '), params, from, to };
}

const FROM = 'FROM invoices i JOIN patients p ON p.id = i.patient_id LEFT JOIN visits v ON v.id = i.visit_id';

/**
 * Newest first. Filters: q (number, patient or patient ID), show (owing, draft, paid, refunded), payment (a payment
 * state), from and to (issued on, clinic dates), practitioner. `page` gives 50 at a time; without it, the first 100.
 */
export async function listInvoices(clinic, user, q = {}) {
  requireView(user);
  const f = await filtersOf(clinic, user, q);
  const paged = q.page != null;
  const size = paged ? PAGE : 100;
  const [total, owing, c, people] = await Promise.all([
    query(`SELECT count(*)::int AS n, coalesce(sum(i.total) FILTER (WHERE i.status = 'issued'), 0) AS total, coalesce(sum(${DUE}), 0) AS due ${FROM} WHERE ${f.where}`, f.params),
    query(
      `SELECT count(*)::int AS n, coalesce(sum(i.total - i.credited - (i.paid - i.refunded)), 0) AS due FROM invoices i
        WHERE ${f.own} AND i.status = 'issued' AND i.payment_state IN ('unpaid', 'partially_paid')`,
      f.ownParams,
    ),
    query(
      `SELECT count(*)::int AS all_n,
              count(*) FILTER (WHERE i.status = 'issued' AND i.payment_state IN ('unpaid', 'partially_paid'))::int AS owing,
              count(*) FILTER (WHERE i.status = 'draft')::int AS draft,
              count(*) FILTER (WHERE i.status = 'issued' AND i.payment_state = 'paid')::int AS paid,
              count(*) FILTER (WHERE i.refunded > 0)::int AS refunded
         ${FROM} WHERE ${f.base}`,
      f.baseParams,
    ),
    // Whose invoices they can pick from; someone who sees only their own has nothing to pick.
    paged && seesAll(user) ? query(
      `SELECT u.id, coalesce(u.display_name, u.name) AS name FROM clinic_users u
        WHERE u.clinic_id = $1 AND (u.is_practitioner OR EXISTS (SELECT 1 FROM appointments a WHERE a.practitioner_id = u.id)) ORDER BY 2`,
      [clinic.id],
    ) : { rows: [] },
  ]);
  const n = total.rows[0].n;
  const pages = Math.max(1, Math.ceil(n / size));
  const page = paged ? Math.min(pages, Math.max(1, Math.trunc(Number(q.page)) || 1)) : 1;
  const { rows } = await query(
    `${INVOICE_SELECT} WHERE ${f.where} ORDER BY ${WHEN} DESC, i.id LIMIT ${size} OFFSET ${(page - 1) * size}`,
    f.params,
  );
  const k = c.rows[0];
  const full = user.permissions?.['billing.invoices'] === 'full';
  return {
    invoices: rows.map(invoiceRow),
    page, pages, size,
    total: { count: n, total: r2(total.rows[0].total), due: r2(total.rows[0].due) },
    owing: { count: owing.rows[0].n, due: r2(owing.rows[0].due) },
    counts: { '': k.all_n, owing: k.owing, draft: k.draft, paid: k.paid, refunded: k.refunded },
    practitioners: people.rows,
    canRefund: full && seesAll(user), canRemind: full, canExport: seesAll(user),
  };
}

/** Every invoice the filters match (up to 5,000) for the CSV, and a note in the audit log. Only for those who see all. */
export async function exportInvoices({ clinic, user, ip }, q = {}) {
  requireView(user);
  if (!seesAll(user)) throw new HttpError(403, 'FORBIDDEN', 'Only people who see all the clinic’s invoices can download them.');
  const f = await filtersOf(clinic, user, q);
  const { rows } = await query(
    `SELECT i.*, p.name AS patient, p.patient_no, v.appointment_id, (SELECT coalesce(u.display_name, u.name) FROM appointments a JOIN clinic_users u ON u.id = a.practitioner_id
              WHERE a.id = coalesce(v.appointment_id, i.missed_appointment_id)) AS practitioner
       ${FROM} WHERE ${f.where} ORDER BY ${WHEN} DESC, i.id LIMIT ${EXPORT_LIMIT + 1}`,
    f.params,
  );
  const more = rows.length > EXPORT_LIMIT;
  const list = rows.slice(0, EXPORT_LIMIT);
  const tz = clinic.timezone || 'UTC';
  const day = (at) => (at ? localParts(at, tz).date : '');
  await audit({
    actorType: 'clinic_user', actorId: user.id, action: 'invoice.exported', clinicId: clinic.id, ip, meta: { rows: list.length, from: f.from, to: f.to },
  });
  return {
    limit: EXPORT_LIMIT, more,
    rows: list.map((i) => {
      const r = invoiceRow(i);
      return {
        number: r.number ?? '', state: r.statusLabel, payment: r.status === 'draft' ? '' : r.paymentStateLabel, date: day(r.date), patient: r.patient.name, patientNo: r.patient.patientNo ?? '',
        practitioner: i.practitioner ?? '', tax: Number(i.tax), total: r.total, paid: r.paid, refunded: r.refunded, credited: r.credited, due: r.due, reminded: day(r.remindedAt),
      };
    }),
  };
}
