// Reports (A01) for owners and managers; practitioners with "own only" see their own figures. One date range (in the
// clinic's time zone) and filters by practitioner, service and booking source apply to every section:
// Overview, Appointments, No-shows, Daily collections, Receivables, Practitioner revenue and Service mix. The other
// sections of the page (tax, discounts, cancellations, new patients, busiest hours, waiting, booked hours) are in
// reportSections.js, with the same filters.
//
// Money counts only confirmed payments: desk payments (recorded offline, reconciled or flagged) and online payments
// the gateway confirmed. Pending online payments are left out. Refunds are the ones paid out or confirmed by the
// gateway. Receivables are what is owed now, whatever the range. Payments, refunds and invoices are matched to the
// filters through their visit's appointment.
import { query } from '../db.js';
import { HttpError, validationError } from '../lib/http.js';
import { addDays, zonedInstant } from '../lib/zonedTime.js';
import { clinicToday } from './staff.js';
import { DIRECT_GATEWAY_REFUND } from './billing.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id ?? ''));
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const SOURCES = { online: 'Online', desk: 'Desk', walk_in: 'Walk-in' };
const STATUS = { confirmed: 'Scheduled', arrived: 'Arrived', in_treatment: 'In treatment', completed: 'Completed', no_show: 'No-show', cancelled: 'Cancelled' };
const METHODS = ['cash', 'upi', 'card', 'bank', 'online'];
const LIST_LIMIT = 1000;

const scopeOf = (user) => user.permissions?.['reports.view'] ?? 'none';

/** The range and filters, checked. A practitioner with "own only" is always filtered to themself. */
export function filtersOf(clinic, user, q) {
  const scope = scopeOf(user);
  if (!['all', 'own'].includes(scope)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include reports.');
  const today = clinicToday(clinic);
  const from = DATE.test(q.from ?? '') ? q.from : `${today.slice(0, 8)}01`;
  const to = DATE.test(q.to ?? '') ? q.to : today;
  if (from > to) throw validationError({ to: 'Choose an end on or after the start' });
  if (Date.parse(to) - Date.parse(from) > 366 * 86_400_000) throw validationError({ to: 'Choose a range of a year or less' });
  const tz = clinic.timezone || 'UTC';
  return {
    from, to, today, tz, scope,
    start: zonedInstant(from, '00:00', tz),
    end: zonedInstant(addDays(to, 1), '00:00', tz),
    practitioner: scope === 'own' ? user.id : isUuid(q.practitioner) ? q.practitioner : null,
    service: isUuid(q.service) ? q.service : null,
    source: SOURCES[q.source] ? q.source : null,
  };
}

/** SQL conditions on an appointment alias, with their parameters numbered from `n`. */
export function apptWhere(f, alias, n) {
  const parts = [];
  const params = [];
  for (const [col, v] of [['practitioner_id', f.practitioner], ['service_id', f.service], ['source', f.source]]) {
    if (v) {
      params.push(v);
      const p = `$${n + params.length - 1}`;
      // A visit with several services counts for each of them.
      parts.push(col === 'service_id' ? `(${alias}.service_id = ${p}::uuid OR ${p}::uuid = ANY(${alias}.extra_service_ids))` : `${alias}.${col} = ${p}`);
    }
  }
  return { sql: parts.length ? ` AND ${parts.join(' AND ')}` : '', params };
}

export const dayLabel = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
export function daysOf(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export async function reports(clinic, user, q = {}) {
  const f = filtersOf(clinic, user, q);
  const filtered = !!(f.practitioner || f.service || f.source);
  const base = [clinic.id, f.start, f.end, f.tz];
  const w = apptWhere(f, 'a', 5);
  const w4 = apptWhere(f, 'a', 4);
  const params = [...base, ...w.params];
  // Money rows are matched to the filters only through an appointment; without filters every row counts.
  const join = (filtered ? 'JOIN' : 'LEFT JOIN');

  const [appts, desk, online, creditRefunds, gatewayRefunds, waiting, invoiced, items, open, options] = await Promise.all([
    query(
      `SELECT a.id, a.starts_at, to_char(a.starts_at AT TIME ZONE $4, 'YYYY-MM-DD') AS day, to_char(a.starts_at AT TIME ZONE $4, 'HH24:MI') AS time,
              a.status, a.source, a.ref, a.deposit_outcome, a.cancel_reason, a.practitioner_id, a.service_id, a.extra_service_ids,
              p.name AS patient, coalesce(a.service_label, s.name) AS service, coalesce(u.display_name, u.name) AS practitioner
         FROM appointments a JOIN clinic_services s ON s.id = a.service_id LEFT JOIN patients p ON p.id = a.patient_id
         LEFT JOIN clinic_users u ON u.id = a.practitioner_id
        WHERE a.clinic_id = $1 AND a.starts_at >= $2 AND a.starts_at < $3 AND a.status NOT IN ('held', 'released')
          AND NOT (a.status = 'cancelled' AND a.cancel_reason = 'Rescheduled')${w.sql}
        ORDER BY a.starts_at`,
      params,
    ),
    query(
      `SELECT ip.amount, ip.method, ip.state, to_char(ip.collected_at AT TIME ZONE $4, 'YYYY-MM-DD') AS day, a.practitioner_id
         FROM invoice_payments ip JOIN invoices i ON i.id = ip.invoice_id LEFT JOIN visits v ON v.id = i.visit_id ${join} appointments a ON a.id = coalesce(v.appointment_id, i.missed_appointment_id)${w.sql}
        WHERE ip.clinic_id = $1 AND ip.method IN ('cash', 'card', 'upi', 'bank') AND ip.collected_at >= $2 AND ip.collected_at < $3`,
      params,
    ),
    query(
      `SELECT x.amount, to_char(pp.paid_at AT TIME ZONE $4, 'YYYY-MM-DD') AS day, a.practitioner_id
         FROM patient_payments pp CROSS JOIN LATERAL (
                SELECT pp.amount, pp.appointment_id WHERE jsonb_array_length(pp.allocations) = 0
                UNION ALL
                SELECT (al->>'amount')::numeric, coalesce(bv.appointment_id, bi.missed_appointment_id)
                  FROM jsonb_array_elements(pp.allocations) al LEFT JOIN invoices bi ON bi.id::text = al->>'invoiceId' LEFT JOIN visits bv ON bv.id = bi.visit_id
              ) x (amount, appointment_id) ${join} appointments a ON a.id = x.appointment_id${w.sql}
        WHERE pp.clinic_id = $1 AND pp.status IN ('paid', 'refunded') AND pp.paid_at >= $2 AND pp.paid_at < $3`,
      params,
    ),
    query(
      `SELECT c.amount, to_char(coalesce(c.paid_out_at, c.decided_at) AT TIME ZONE $4, 'YYYY-MM-DD') AS day, a.practitioner_id
         FROM credit_notes c LEFT JOIN invoices i ON i.id = c.invoice_id LEFT JOIN visits v ON v.id = i.visit_id ${join} appointments a ON a.id = coalesce(v.appointment_id, i.missed_appointment_id, c.appointment_id)${w.sql}
        WHERE c.clinic_id = $1 AND c.kind = 'refund' AND c.status = 'refunded' AND coalesce(c.paid_out_at, c.decided_at) >= $2 AND coalesce(c.paid_out_at, c.decided_at) < $3`,
      params,
    ),
    // Online payments the gateway paid back by itself (see billing.js), on the day they went back.
    query(
      `SELECT pp.amount, to_char(pp.refunded_at AT TIME ZONE $4, 'YYYY-MM-DD') AS day, a.practitioner_id
         FROM patient_payments pp ${join} appointments a ON a.id = pp.appointment_id${w.sql}
        WHERE pp.clinic_id = $1 AND ${DIRECT_GATEWAY_REFUND} AND pp.refunded_at >= $2 AND pp.refunded_at < $3`,
      params,
    ),
    // Refunds not paid back yet: waiting now, whatever the range.
    query(
      `SELECT coalesce(sum(c.amount) FILTER (WHERE c.status = 'pending'), 0) AS to_approve, coalesce(sum(c.amount) FILTER (WHERE c.status = 'approved'), 0) AS to_pay
         FROM credit_notes c LEFT JOIN invoices i ON i.id = c.invoice_id LEFT JOIN visits v ON v.id = i.visit_id
         ${join} appointments a ON a.id = coalesce(v.appointment_id, i.missed_appointment_id, c.appointment_id)${apptWhere(f, 'a', 2).sql}
        WHERE c.clinic_id = $1 AND c.kind = 'refund' AND c.status IN ('pending', 'approved')`,
      [clinic.id, ...w.params],
    ),
    query(
      `SELECT i.total, a.practitioner_id
         FROM invoices i LEFT JOIN visits v ON v.id = i.visit_id ${join} appointments a ON a.id = coalesce(v.appointment_id, i.missed_appointment_id)${w4.sql}
        WHERE i.clinic_id = $1 AND i.status IN ('issued', 'cancelled') AND i.issued_at >= $2 AND i.issued_at < $3`,
      [clinic.id, f.start, f.end, ...w4.params],
    ),
    query(
      `SELECT it.service_id, it.name, it.amount
         FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id LEFT JOIN visits v ON v.id = i.visit_id ${join} appointments a ON a.id = coalesce(v.appointment_id, i.missed_appointment_id)${w4.sql}
        WHERE i.clinic_id = $1 AND i.status IN ('issued', 'cancelled') AND i.issued_at >= $2 AND i.issued_at < $3`,
      [clinic.id, f.start, f.end, ...w4.params],
    ),
    // Receivables: owed now, whatever the range.
    query(
      `SELECT i.id, i.number, i.total, i.credited, i.paid, i.refunded, i.issued_at, to_char(i.issued_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day,
              p.id AS patient_id, p.name AS patient, coalesce(u.display_name, u.name) AS practitioner
         FROM invoices i JOIN patients p ON p.id = i.patient_id LEFT JOIN visits v ON v.id = i.visit_id
         ${join} appointments a ON a.id = coalesce(v.appointment_id, i.missed_appointment_id)${apptWhere(f, 'a', 3).sql} LEFT JOIN clinic_users u ON u.id = a.practitioner_id
        WHERE i.clinic_id = $1 AND i.status = 'issued' AND i.total - i.credited - (i.paid - i.refunded) > 0
        ORDER BY i.issued_at`,
      [clinic.id, f.tz, ...w.params],
    ),
    Promise.all([
      query(
        `SELECT u.id, coalesce(u.display_name, u.name) AS name FROM clinic_users u
          WHERE u.clinic_id = $1 AND (u.is_practitioner OR EXISTS (SELECT 1 FROM appointments a WHERE a.practitioner_id = u.id)) ORDER BY 2`,
        [clinic.id],
      ),
      query('SELECT id, name FROM clinic_services WHERE clinic_id = $1 ORDER BY is_active DESC, lower(name)', [clinic.id]),
    ]),
  ]);

  // ---------------------------------------------------------------- appointments
  const rows = appts.rows.map((a) => ({
    id: a.id, date: a.day, time: a.time, patient: a.patient ?? '—', service: a.service, practitioner: a.practitioner ?? '—',
    source: a.source, sourceLabel: SOURCES[a.source] ?? a.source, status: a.status, statusLabel: STATUS[a.status] ?? a.status,
    ref: a.ref, depositOutcome: a.deposit_outcome, cancelReason: a.cancel_reason, practitionerId: a.practitioner_id, serviceId: a.service_id,
    serviceIds: [a.service_id, ...(a.extra_service_ids ?? [])],
  }));
  const count = (pred) => rows.filter(pred).length;
  const cancelled = count((a) => a.status === 'cancelled');
  const noShows = rows.filter((a) => a.status === 'no_show');
  const booked = rows.length - cancelled;
  const rate = (n, of) => (of ? Math.round((n / of) * 1000) / 10 : 0);
  const byStatus = Object.keys(STATUS).map((k) => ({ key: k, label: STATUS[k], count: count((a) => a.status === k) }));
  const bySource = Object.keys(SOURCES).map((k) => ({ key: k, label: SOURCES[k], count: count((a) => a.source === k) }));

  // ---------------------------------------------------------------- money by day
  const days = daysOf(f.from, f.to);
  const refunds = { rows: [...creditRefunds.rows, ...gatewayRefunds.rows] };
  const daily = new Map(days.map((d) => [d, { date: d, label: dayLabel(d), cash: 0, upi: 0, card: 0, bank: 0, online: 0, refunds: 0 }]));
  const add = (day, k, n) => {
    const d = daily.get(day);
    if (d) d[k] = r2(d[k] + Number(n));
  };
  for (const p of desk.rows) add(p.day, p.method, p.amount);
  for (const p of online.rows) add(p.day, 'online', p.amount);
  for (const r of refunds.rows) add(r.day, 'refunds', r.amount);
  const dailyRows = [...daily.values()].map((d) => ({ ...d, collected: r2(METHODS.reduce((s, k) => s + d[k], 0)), net: r2(METHODS.reduce((s, k) => s + d[k], 0) - d.refunds) }));
  const sum = (list, k) => r2(list.reduce((s, x) => s + Number(x[k]), 0));
  const collected = r2(sum(desk.rows, 'amount') + sum(online.rows, 'amount'));
  // Reconciled share: desk payments marked reconciled, plus gateway-confirmed online payments.
  const reconciled = r2(sum(desk.rows.filter((p) => p.state === 'reconciled'), 'amount') + sum(online.rows, 'amount'));

  // ---------------------------------------------------------------- receivables
  const due = (i) => r2(Number(i.total) - Number(i.credited) - (Number(i.paid) - Number(i.refunded)));
  const ageOf = (day) => Math.max(0, Math.round((Date.parse(f.today) - Date.parse(day)) / 86_400_000));
  const BUCKETS = [['0–30 days', 0, 30], ['31–60 days', 31, 60], ['61–90 days', 61, 90], ['Over 90 days', 91, Infinity]];
  const owing = open.rows.map((i) => ({
    id: i.id, number: i.number, patientId: i.patient_id, patient: i.patient, practitioner: i.practitioner ?? '—', issued: i.day, total: Number(i.total),
    due: due(i), days: ageOf(i.day),
  }));
  const receivables = {
    total: sum(owing, 'due'), count: owing.length,
    buckets: BUCKETS.map(([label, lo, hi]) => {
      const inIt = owing.filter((i) => i.days >= lo && i.days <= hi);
      return { label, count: inIt.length, amount: sum(inIt, 'due') };
    }),
    rows: owing,
  };

  // ---------------------------------------------------------------- practitioners
  const [practitioners, services] = options;
  const people = new Map(practitioners.rows.map((p) => [p.id, p.name]));
  const ids = [...new Set([...rows.map((a) => a.practitionerId), ...desk.rows.map((p) => p.practitioner_id), ...online.rows.map((p) => p.practitioner_id),
    ...invoiced.rows.map((i) => i.practitioner_id)])].filter(Boolean);
  const byPractitioner = ids.map((id) => {
    const mine = rows.filter((a) => a.practitionerId === id);
    const paid = r2(sum(desk.rows.filter((p) => p.practitioner_id === id), 'amount') + sum(online.rows.filter((p) => p.practitioner_id === id), 'amount'));
    return {
      id, name: people.get(id) ?? mine[0]?.practitioner ?? 'Former staff', appointments: mine.length,
      completed: mine.filter((a) => a.status === 'completed').length, noShows: mine.filter((a) => a.status === 'no_show').length,
      cancelled: mine.filter((a) => a.status === 'cancelled').length,
      invoiced: sum(invoiced.rows.filter((i) => i.practitioner_id === id), 'total'), collected: paid,
    };
  }).sort((a, b) => b.collected - a.collected || b.appointments - a.appointments || a.name.localeCompare(b.name));

  // ---------------------------------------------------------------- service mix (booked, not cancelled)
  const serviceNames = new Map(services.rows.map((s) => [s.id, s.name]));
  const mixIds = [...new Set([...rows.filter((a) => a.status !== 'cancelled').flatMap((a) => a.serviceIds), ...items.rows.map((i) => i.service_id).filter(Boolean)])];
  const serviceMix = mixIds.map((id) => {
    const n = rows.filter((a) => a.status !== 'cancelled' && a.serviceIds.includes(id)).length;
    return { id, name: serviceNames.get(id) ?? items.rows.find((i) => i.service_id === id)?.name ?? 'Service', appointments: n, share: rate(n, booked),
      invoiced: sum(items.rows.filter((i) => i.service_id === id), 'amount') };
  }).sort((a, b) => b.appointments - a.appointments || b.invoiced - a.invoiced || a.name.localeCompare(b.name));

  return {
    range: { from: f.from, to: f.to, today: f.today },
    filters: { practitioner: f.practitioner, service: f.service, source: f.source },
    own: f.scope === 'own',
    options: {
      practitioners: f.scope === 'own' ? practitioners.rows.filter((p) => p.id === user.id) : practitioners.rows,
      services: services.rows, sources: Object.entries(SOURCES).map(([key, label]) => ({ key, label })),
    },
    overview: {
      appointments: booked, onlineShare: rate(count((a) => a.source === 'online' && a.status !== 'cancelled'), booked),
      noShows: noShows.length, noShowRate: rate(noShows.length, booked),
      collected, reconciledShare: rate(reconciled, collected),
      receivables: receivables.total, openInvoices: receivables.count,
      refunds: sum(refunds.rows, 'amount'), refundCount: refunds.rows.length,
      refundsToApprove: r2(Number(waiting.rows[0].to_approve)), refundsToPay: r2(Number(waiting.rows[0].to_pay)),
    },
    appointments: { byStatus, bySource, total: rows.length, rows: rows.slice(0, LIST_LIMIT), truncated: rows.length > LIST_LIMIT },
    noShows: { count: noShows.length, rate: rate(noShows.length, booked), rows: noShows },
    daily: {
      rows: dailyRows,
      totals: Object.fromEntries([...METHODS, 'refunds', 'collected', 'net'].map((k) => [k, sum(dailyRows, k)])),
    },
    receivables,
    practitioners: byPractitioner,
    serviceMix,
  };
}


// ---------------------------------------------------------------- home overview (A01 charts on the clinic home)
/**
 * The clinic home's four charts, for whoever may see reports (own only: their own figures): appointments by day and
 * by how they were booked over the last 14 days (cancelled left out), money collected less refunds by day over the
 * same days (as Reports counts it), today's appointments by status, and the five most booked services this month
 * (every service of a several-service visit counts).
 */
export async function homeStats(clinic, user) {
  const today = clinicToday(clinic);
  const from = addDays(today, -13);
  const month = `${today.slice(0, 8)}01`;
  const f = filtersOf(clinic, user, { from, to: today });
  const tz = f.tz;
  const end = f.end;
  // $1 clinic, $2 start, $3 end, $4 practitioner (own only); the time zone, where needed, comes last.
  const own = f.practitioner ? ' AND a.practitioner_id = $4' : '';
  const params = (start, ...more) => [clinic.id, start, end, ...(f.practitioner ? [f.practitioner] : []), ...more];
  const last = f.practitioner ? '$5' : '$4';
  const live = `a.clinic_id = $1 AND a.starts_at >= $2 AND a.starts_at < $3 AND a.status NOT IN ('held', 'released')${own}`;
  const monthStart = zonedInstant(month, '00:00', tz);

  // The count tiles above the charts. Own scope: the practitioner's own bookings, patients and bills.
  const me = f.practitioner;
  const ownA = me ? ' AND a.practitioner_id = $2' : '';
  const next7 = zonedInstant(addDays(today, 7), '00:00', tz);
  const countsQ = Promise.all([
    query(`SELECT count(*)::int AS n FROM appointments a WHERE a.clinic_id = $1 AND a.status = 'confirmed' AND a.starts_at >= now() AND a.starts_at < $${me ? 3 : 2}${ownA}`,
      me ? [clinic.id, me, next7] : [clinic.id, next7]),
    me
      ? query(`SELECT count(DISTINCT a.patient_id)::int AS n,
                       count(DISTINCT a.patient_id) FILTER (WHERE NOT EXISTS (
                         SELECT 1 FROM appointments b WHERE b.clinic_id = a.clinic_id AND b.patient_id = a.patient_id AND b.practitioner_id = a.practitioner_id
                            AND b.starts_at < $3 AND b.status NOT IN ('held', 'released', 'cancelled')))::int AS fresh
                  FROM appointments a WHERE a.clinic_id = $1 AND a.patient_id IS NOT NULL AND a.status NOT IN ('held', 'released', 'cancelled')${ownA}`, [clinic.id, me, monthStart])
      : query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE created_at >= $2)::int AS fresh FROM clinic_patients WHERE clinic_id = $1`, [clinic.id, monthStart]),
    query(`SELECT count(*)::int AS n FROM waitlist_entries w WHERE w.clinic_id = $1 AND w.status = 'waiting'${me ? ' AND (w.practitioner_id = $2 OR w.practitioner_id IS NULL)' : ''}`,
      me ? [clinic.id, me] : [clinic.id]),
    query(`SELECT count(*)::int AS n, coalesce(sum(i.total - i.credited - (i.paid - i.refunded)), 0) AS due FROM invoices i
            WHERE i.clinic_id = $1 AND i.status = 'issued' AND i.payment_state IN ('unpaid', 'partially_paid')${me ? ' AND i.visit_id IN (SELECT v.id FROM visits v JOIN appointments a ON a.id = v.appointment_id WHERE a.practitioner_id = $2)' : ''}`,
      me ? [clinic.id, me] : [clinic.id]),
  ]);
  countsQ.catch(() => {}); // awaited below; this only keeps an early failure from going unhandled meanwhile
  const [booked, status, top, monthCount, money] = await Promise.all([
    query(
      `SELECT to_char(a.starts_at AT TIME ZONE ${last}, 'YYYY-MM-DD') AS day, a.source, count(*)::int AS n
         FROM appointments a WHERE ${live} AND a.status <> 'cancelled' GROUP BY 1, 2`,
      params(f.start, tz),
    ),
    query(
      `SELECT a.status, count(*)::int AS n FROM appointments a
        WHERE ${live} AND NOT (a.status = 'cancelled' AND a.cancel_reason = 'Rescheduled') GROUP BY 1`,
      params(zonedInstant(today, '00:00', tz)),
    ),
    query(
      `SELECT s.id, s.name, count(*)::int AS n
         FROM appointments a CROSS JOIN LATERAL unnest(array[a.service_id] || a.extra_service_ids) AS x(id)
         JOIN clinic_services s ON s.id = x.id
        WHERE ${live} AND a.status <> 'cancelled'
        GROUP BY s.id, s.name ORDER BY n DESC, lower(s.name) LIMIT 5`,
      params(monthStart),
    ),
    query(`SELECT count(*)::int AS n FROM appointments a WHERE ${live} AND a.status <> 'cancelled'`, params(monthStart)),
    reports(clinic, user, { from, to: today }),
  ]);

  const [upcoming, patients, waiting, owing] = await countsQ;
  const days = daysOf(from, today);
  const bookings = days.map((d) => {
    const of = (src) => booked.rows.find((r) => r.day === d && r.source === src)?.n ?? 0;
    const row = { date: d, label: dayLabel(d), online: of('online'), desk: of('desk'), walk_in: of('walk_in') };
    return { ...row, total: row.online + row.desk + row.walk_in };
  });
  const totalBooked = bookings.reduce((s, d) => s + d.total, 0);
  const counts = Object.fromEntries(status.rows.map((r) => [r.status, r.n]));
  const revenue = money.daily.rows.map((d) => ({ date: d.date, label: d.label, amount: d.net }));
  return {
    own: f.scope === 'own',
    today,
    counts: {
      upcoming: upcoming.rows[0].n,
      patients: patients.rows[0].n,
      newPatients: patients.rows[0].fresh,
      waiting: waiting.rows[0].n,
      unpaid: { count: owing.rows[0].n, due: Math.round(Number(owing.rows[0].due) * 100) / 100 },
    },
    bookings: {
      days: bookings,
      total: totalBooked,
      sources: Object.entries(SOURCES).map(([key, label]) => ({ key, label, count: bookings.reduce((s, d) => s + d[key], 0) })),
    },
    revenue: { days: revenue, total: money.daily.totals.net },
    todayByStatus: {
      total: Object.entries(counts).filter(([k]) => k !== 'cancelled').reduce((s, [, n]) => s + n, 0),
      statuses: Object.keys(STATUS).map((k) => ({ key: k, label: STATUS[k], count: counts[k] ?? 0 })),
    },
    topServices: {
      from: month,
      appointments: monthCount.rows[0].n,
      services: top.rows.map((r) => ({ id: r.id, name: r.name, count: r.n })),
    },
  };
}
