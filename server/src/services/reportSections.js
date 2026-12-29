// More sections of Reports (A01), each loaded when its tab is opened, with the range and filters of reports.js: tax by
// rate, discounts and who gave them, why bookings are cancelled, new and returning patients, busiest hours, waiting
// time, how much of the working hours is booked, and staff attendance (which also needs "Staff attendance"). "Own only"
// sees their own figures here too.
import { query } from '../db.js';
import { HttpError } from '../lib/http.js';
import { DAY_KEYS, addDays, dayKeyOf, localParts, mins, zonedInstant } from '../lib/zonedTime.js';
import { attendanceReport } from './attendance.js';
import { loadBookingData, sessionsOn, termsOf } from './availability.js';
import { apptWhere, dayLabel, daysOf, filtersOf } from './reports.js';

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const pct = (n, of) => (of ? Math.round((n / of) * 1000) / 10 : 0);
const sum = (rows, k) => r2(rows.reduce((s, r) => s + Number(r[k]), 0));

// Bookings that count: not holds, and not the old time of a booking that was moved.
const REAL = `a.clinic_id = $1 AND a.starts_at >= $2 AND a.starts_at < $3 AND a.status NOT IN ('held', 'released')
  AND NOT (a.status = 'cancelled' AND a.cancel_reason IS NOT DISTINCT FROM 'Rescheduled')`;
const NAME = `coalesce(u.display_name, u.name)`;

/** Invoices issued in the range; with a filter only those of a matching appointment (as in reports.js). */
function invoiceFrom(f) {
  const w = apptWhere(f, 'a', 4);
  const filtered = !!(f.practitioner || f.service || f.source);
  return {
    sql: `FROM invoices i LEFT JOIN visits v ON v.id = i.visit_id ${filtered ? 'JOIN' : 'LEFT JOIN'} appointments a ON a.id = coalesce(v.appointment_id, i.missed_appointment_id)${w.sql}`,
    where: `i.clinic_id = $1 AND i.status IN ('issued', 'cancelled') AND i.issued_at >= $2 AND i.issued_at < $3`,
    params: w.params,
  };
}

const SECTIONS = {
  /** Staff attendance per person. The filters are about appointments, so only the dates apply. */
  attendance: (clinic, f, user) => attendanceReport(clinic, user, f),

  /** Tax on the invoices issued in the range, by rate: what credit notes took back is off, and how much of it is paid so far. */
  async tax(clinic, f) {
    const from = invoiceFrom(f);
    const { rows } = await query(
      `SELECT it.tax_name AS name, it.tax_rate AS rate, count(DISTINCT i.id)::int AS invoices, sum(it.amount - it.tax) AS taxable, sum(it.tax) AS charged,
              sum(CASE WHEN i.total > 0 THEN it.tax * least(i.credited / i.total, 1) ELSE 0 END) AS credited,
              sum(CASE WHEN i.total > 0 THEN it.tax * greatest(least((i.paid - i.refunded) / i.total, 1 - i.credited / i.total), 0) ELSE 0 END) AS paid
         ${from.sql} JOIN invoice_items it ON it.invoice_id = i.id WHERE ${from.where}
        GROUP BY 1, 2 ORDER BY it.tax_rate DESC, 1`,
      [clinic.id, f.start, f.end, ...from.params],
    );
    const list = rows.map((r) => ({
      name: r.name || 'No tax', rate: Number(r.rate), invoices: r.invoices, taxable: r2(r.taxable), charged: r2(r.charged), credited: r2(r.credited),
      net: r2(r2(r.charged) - r2(r.credited)), paid: r2(r.paid),
    }));
    return { rows: list, totals: Object.fromEntries(['taxable', 'charged', 'credited', 'net', 'paid'].map((k) => [k, sum(list, k)])) };
  },

  /** Discounts on the invoices issued in the range, by who gave them: whoever last changed the discount, else who issued it. */
  async discounts(clinic, f) {
    const from = invoiceFrom(f);
    const { rows } = await query(
      `WITH given AS (
         SELECT DISTINCT ON (l.target_id) l.target_id, l.actor_id, l.meta->>'approvedBy' AS approved_by FROM audit_log l
          WHERE l.clinic_id = $1 AND l.actor_type = 'clinic_user' AND l.action IN ('invoice.discount', 'invoice.issued') AND l.target_type = 'invoice'
          ORDER BY l.target_id, l.action = 'invoice.discount' DESC, l.created_at DESC, l.id DESC
       ), inv AS (
         SELECT i.id, i.subtotal, i.discount, coalesce(g.actor_id, i.issued_by) AS by_id, g.approved_by,
                (SELECT max(it.discount_pct) FROM invoice_items it WHERE it.invoice_id = i.id) AS largest
           ${from.sql} LEFT JOIN given g ON g.target_id = i.id::text WHERE ${from.where}
       )
       SELECT inv.by_id AS id, ${NAME} AS name, count(*)::int AS invoices, sum(inv.discount) AS discount, sum(inv.subtotal) AS subtotal, max(inv.largest) AS largest,
              count(inv.approved_by)::int AS approved
         FROM inv LEFT JOIN clinic_users u ON u.id = inv.by_id WHERE inv.discount > 0 GROUP BY 1, 2 ORDER BY 4 DESC, 2`,
      [clinic.id, f.start, f.end, ...from.params],
    );
    const all = (await query(`SELECT coalesce(sum(i.subtotal), 0) AS n ${from.sql} WHERE ${from.where}`, [clinic.id, f.start, f.end, ...from.params])).rows[0];
    const list = rows.map((r) => ({
      id: r.id ?? 'none', name: r.name ?? (r.id ? 'Former staff' : 'Automatic'), invoices: r.invoices, discount: r2(r.discount), average: pct(Number(r.discount), Number(r.subtotal)),
      largest: Number(r.largest), approved: r.approved,
    }));
    const total = sum(list, 'discount');
    return { rows: list, totals: { discount: total, invoices: list.reduce((n, r) => n + r.invoices, 0), share: pct(total, Number(all.n)) } };
  },

  /** Why bookings in the range were cancelled, by whom, and how many too late: after the free-cancellation time they were booked under. */
  async cancellations(clinic, f) {
    const w = apptWhere(f, 'a', 4);
    const { rows } = await query(
      `SELECT a.status, a.starts_at, a.cancelled_at, a.cancelled_by, a.cancel_reason, a.terms FROM appointments a WHERE ${REAL}${w.sql}`,
      [clinic.id, f.start, f.end, ...w.params],
    );
    const groups = new Map();
    let late = 0;
    let byPatient = 0;
    const cancelled = rows.filter((a) => a.status === 'cancelled');
    for (const a of cancelled) {
      const reason = a.cancel_reason?.trim() || 'No reason given';
      // The desk records "Patient asked" for the patient.
      const by = a.cancelled_by === 'patient' || reason === 'Patient asked' ? 'Patient' : a.cancelled_by === 'system' ? 'Automatic' : 'Clinic';
      const free = Number(termsOf(clinic, a).freeCancellationHours) || 0;
      const isLate = free > 0 && !!a.cancelled_at && new Date(a.cancelled_at).getTime() > new Date(a.starts_at).getTime() - free * 3_600_000;
      const g = groups.get(`${by}|${reason}`) ?? { reason, by, count: 0, late: 0 };
      g.count += 1;
      if (isLate) { g.late += 1; late += 1; }
      if (by === 'Patient') byPatient += 1;
      groups.set(`${by}|${reason}`, g);
    }
    const n = cancelled.length;
    return {
      rows: [...groups.values()].map((g) => ({ ...g, share: pct(g.count, n) })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
      totals: { cancelled: n, booked: rows.length, rate: pct(n, rows.length), late, lateShare: pct(late, n), byPatient, byClinic: n - byPatient },
    };
  },

  /** Patients with a visit in the range (not cancelled or missed): new to the clinic, or seen before. By day, week or month. */
  async patients(clinic, f) {
    const w = apptWhere(f, 'a', 5);
    const { rows } = await query(
      `SELECT a.patient_id AS id, to_char(a.starts_at AT TIME ZONE $4, 'YYYY-MM-DD') AS day, to_char(first.at AT TIME ZONE $4, 'YYYY-MM-DD') AS first
         FROM appointments a JOIN (SELECT patient_id, min(starts_at) AS at FROM appointments
                WHERE clinic_id = $1 AND patient_id IS NOT NULL AND status NOT IN ('held', 'released', 'cancelled', 'no_show') GROUP BY 1) first ON first.patient_id = a.patient_id
        WHERE ${REAL} AND a.status NOT IN ('cancelled', 'no_show')${w.sql}`,
      [clinic.id, f.start, f.end, f.tz, ...w.params],
    );
    const days = daysOf(f.from, f.to);
    const step = days.length <= 14 ? 'day' : days.length <= 92 ? 'week' : 'month';
    // A week starts on Monday, a month on the 1st.
    const periodOf = (d) => (step === 'day' ? d : step === 'month' ? `${d.slice(0, 7)}-01` : addDays(d, -DAY_KEYS.indexOf(dayKeyOf(d))));
    const short = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', step === 'month' ? { month: 'short', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const labelOf = (d) => (step === 'day' ? dayLabel(d) : step === 'week' ? `Week of ${short(d)}` : new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }));
    const periods = new Map([...new Set(days.map(periodOf))].map((d) => [d, { key: d, label: labelOf(d), short: short(d), fresh: new Set(), back: new Set() }]));
    const fresh = new Set();
    const all = new Set();
    for (const r of rows) {
      all.add(r.id);
      if (r.first >= f.from) fresh.add(r.id);
      const p = periods.get(periodOf(r.day));
      (periodOf(r.first) === p.key ? p.fresh : p.back).add(r.id);
    }
    return {
      step,
      rows: [...periods.values()].map((p) => ({ key: p.key, label: p.label, short: p.short, new: p.fresh.size, returning: p.back.size, total: p.fresh.size + p.back.size })),
      totals: { patients: all.size, new: fresh.size, returning: all.size - fresh.size, newShare: pct(fresh.size, all.size), visits: rows.length },
    };
  },

  /** Bookings (not cancelled) by weekday and hour of the start, in the clinic's time. */
  async hours(clinic, f) {
    const w = apptWhere(f, 'a', 5);
    const { rows } = await query(
      `SELECT extract(isodow FROM a.starts_at AT TIME ZONE $4)::int AS dow, extract(hour FROM a.starts_at AT TIME ZONE $4)::int AS hour, count(*)::int AS n
         FROM appointments a WHERE ${REAL} AND a.status <> 'cancelled'${w.sql} GROUP BY 1, 2`,
      [clinic.id, f.start, f.end, f.tz, ...w.params],
    );
    const seen = rows.map((r) => r.hour);
    const hours = rows.length ? Array.from({ length: Math.max(...seen) - Math.min(...seen) + 1 }, (_, i) => Math.min(...seen) + i) : [];
    const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const list = names.map((day, i) => {
      const counts = hours.map((h) => rows.find((r) => r.dow === i + 1 && r.hour === h)?.n ?? 0);
      return { day, counts, total: counts.reduce((s, n) => s + n, 0) };
    });
    const top = [...rows].sort((a, b) => b.n - a.n || a.dow - b.dow || a.hour - b.hour)[0];
    return { hours, rows: list, busiest: top ? { day: names[top.dow - 1], hour: top.hour, count: top.n } : null, total: list.reduce((s, r) => s + r.total, 0) };
  },

  /** From check-in to being sent in, per practitioner. Visits completed without "Send in" have no waiting time and are left out. */
  async waiting(clinic, f) {
    const w = apptWhere(f, 'a', 4);
    const { rows } = await query(
      `SELECT x.practitioner_id AS id, ${NAME} AS name, count(*)::int AS visits, avg(x.wait) AS average, max(x.wait) AS longest, count(*) FILTER (WHERE x.wait > 30)::int AS over, sum(x.wait) AS minutes
         FROM (SELECT a.practitioner_id, extract(epoch FROM a.started_at - a.arrived_at) / 60 AS wait FROM appointments a
                WHERE ${REAL} AND a.arrived_at IS NOT NULL AND a.started_at >= a.arrived_at AND a.started_at < a.arrived_at + interval '12 hours'
                  AND a.started_at IS DISTINCT FROM a.completed_at${w.sql}) x
         LEFT JOIN clinic_users u ON u.id = x.practitioner_id GROUP BY 1, 2 ORDER BY 4 DESC, 2`,
      [clinic.id, f.start, f.end, ...w.params],
    );
    const list = rows.map((r) => ({ id: r.id ?? 'none', name: r.name ?? 'Former staff', visits: r.visits, average: Math.round(r.average), longest: Math.round(r.longest), over: r.over }));
    const visits = list.reduce((n, r) => n + r.visits, 0);
    return {
      rows: list,
      totals: { visits, average: visits ? Math.round(sum(rows, 'minutes') / visits) : 0, longest: Math.max(0, ...list.map((r) => r.longest)), over: list.reduce((n, r) => n + r.over, 0) },
    };
  },

  /**
   * How much of each practitioner's working hours is booked: their weekly hours as they are now, less leave, changed days
   * and clinic holidays, from the day they joined. Missed visits count as booked; time booked outside their hours doesn't.
   */
  async booked(clinic, f) {
    const [data, joined] = await Promise.all([
      loadBookingData(clinic, f.from, f.to, undefined, { desk: true }),
      query(`SELECT id, to_char(created_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day FROM clinic_users WHERE clinic_id = $1`, [clinic.id, f.tz]),
    ]);
    const w = apptWhere(f, 'a', 4);
    const { rows: appts } = await query(
      `SELECT a.practitioner_id, a.starts_at, a.ends_at FROM appointments a WHERE ${REAL} AND a.status <> 'cancelled'${w.sql} ORDER BY a.starts_at`,
      [clinic.id, f.start, f.end, ...w.params],
    );
    const since = new Map(joined.rows.map((u) => [u.id, u.day]));
    const days = daysOf(f.from, f.to);
    const list = data.practitioners.filter((p) => !f.practitioner || p.id === f.practitioner).map((p) => {
      const mine = appts.filter((a) => a.practitioner_id === p.id).map((a) => [new Date(a.starts_at).getTime(), new Date(a.ends_at).getTime()]);
      // Someone who saw patients here before they were added (moved from another system) counts from then.
      const start = [since.get(p.id), mine.length ? localParts(mine[0][0], data.tz).date : null].filter(Boolean).sort()[0] ?? f.from;
      let working = 0;
      let taken = 0;
      for (const d of days) {
        if (d < start) continue;
        const midnight = zonedInstant(d, '00:00', data.tz).getTime();
        const today = mine.filter(([a, b]) => b > midnight && a < midnight + 27 * 3_600_000);
        for (const s of sessionsOn(data, p, d)) {
          working += mins(s.to) - mins(s.from);
          if (!today.length) continue;
          const lo = zonedInstant(d, s.from, data.tz).getTime();
          const hi = zonedInstant(d, s.to, data.tz).getTime();
          let at = lo; // booked twice at once counts once
          for (const [a, b] of today) {
            const x = Math.max(a, at);
            const y = Math.min(b, hi);
            if (y > x) {
              taken += (y - x) / 60_000;
              at = y;
            }
          }
        }
      }
      return { id: p.id, name: p.display_name ?? p.name, working: Math.round(working), booked: Math.round(taken), free: Math.round(working - taken), share: pct(taken, working) };
    }).sort((a, b) => b.share - a.share || a.name.localeCompare(b.name));
    const working = list.reduce((n, r) => n + r.working, 0);
    const booked = list.reduce((n, r) => n + r.booked, 0);
    return { rows: list, totals: { working, booked, free: working - booked, share: pct(booked, working) } };
  },
};

/** One section. `clinic`: the whole row, with its settings. */
export async function reportSection(clinic, user, key, q = {}) {
  const f = filtersOf(clinic, user, q); // checks the role first
  if (!Object.hasOwn(SECTIONS, key)) throw new HttpError(404, 'NOT_FOUND', 'There is no such report.');
  return { section: key, range: { from: f.from, to: f.to }, ...(await SECTIONS[key](clinic, f, user)) };
}
