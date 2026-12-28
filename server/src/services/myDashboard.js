// The Dashboard for staff who don't get the clinic-wide one (no setup role, no Reports): figures for their own job.
//   practitioner  their own appointments today, open treatment plans; their visits over 14 days and top services
//   nurse         the patients of the practitioners they assist today, their tasks; today by status and tasks over 14 days
//   lab, pharmacy what waits at each step of their work
//   desk          (reception and anyone else) today's arrivals and walk-ins, unpaid bills, follow-ups to book;
//                 bookings over 14 days and today by status
// Whose appointments count follows their Calendar permission: all, or their own and those they assist.
import { query } from '../db.js';
import { addDays, zonedInstant } from '../lib/zonedTime.js';
import { ownIds } from './ownScope.js';
import { clinicToday } from './staff.js';
import { moduleOn } from '../lib/records.js';
import { labCounts } from './lab.js';
import { pharmacyCounts } from './pharmacy.js';

const STATUS = { confirmed: 'Scheduled', arrived: 'Arrived', in_treatment: 'In treatment', completed: 'Completed', no_show: 'No-show', cancelled: 'Cancelled' };
const SOURCES = { online: 'Online', desk: 'Desk', walk_in: 'Walk-in' };
const dayLabel = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const granted = (v) => v !== false && v !== 'none' && v !== 0 && v != null;

function daysOf(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Lab and pharmacy staff have no appointments: their own work is what counts (also for custom roles like theirs). */
export const kindOf = (user) => {
  const p = user.permissions ?? {};
  if (user.isPractitioner) return 'practitioner';
  if (!granted(p['calendar.view'])) {
    if (p['lab.orders'] === 'full' || p['lab.verify'] === true) return 'lab';
    if (p['pharmacy.dispense'] === true || p['pharmacy.stock'] === true) return 'pharmacy';
  }
  return user.role === 'nurse' ? 'nurse' : 'desk';
};

export async function myDashboard(clinic, user) {
  const kind = kindOf(user);
  const tz = clinic.timezone || 'UTC';
  const today = clinicToday(clinic);
  if (kind === 'lab') return { kind, today, lab: moduleOn(clinic, 'lab') ? await labCounts(clinic, user) : null };
  if (kind === 'pharmacy') return { kind, today, pharmacy: moduleOn(clinic, 'pharmacy') ? await pharmacyCounts(clinic) : null };
  const from = addDays(today, -13);
  const month = `${today.slice(0, 8)}01`;
  const dayStart = zonedInstant(today, '00:00', tz);
  const dayEnd = zonedInstant(addDays(today, 1), '00:00', tz);
  const rangeStart = zonedInstant(from, '00:00', tz);
  const monthStart = zonedInstant(month, '00:00', tz);
  // Whose appointments: a practitioner's own; otherwise everyone's when their Calendar shows all, else those they assist.
  const ids = kind === 'practitioner' ? [user.id] : user.permissions?.['calendar.view'] === 'all' ? null : await ownIds(user);
  const live = `a.clinic_id = $1 AND a.status NOT IN ('held', 'released') AND ($2::uuid[] IS NULL OR a.practitioner_id = ANY($2))`;

  const [status, walkIns, perDay] = await Promise.all([
    query(`SELECT a.status, count(*)::int AS n FROM appointments a
            WHERE ${live} AND a.starts_at >= $3 AND a.starts_at < $4 AND NOT (a.status = 'cancelled' AND a.cancel_reason = 'Rescheduled') GROUP BY 1`,
    [clinic.id, ids, dayStart, dayEnd]),
    query(`SELECT count(*)::int AS n FROM appointments a WHERE ${live} AND a.starts_at >= $3 AND a.starts_at < $4 AND a.source = 'walk_in' AND a.status <> 'cancelled'`,
      [clinic.id, ids, dayStart, dayEnd]),
    query(`SELECT to_char(a.starts_at AT TIME ZONE $5, 'YYYY-MM-DD') AS day, a.source, a.status, count(*)::int AS n FROM appointments a
            WHERE ${live} AND a.starts_at >= $3 AND a.starts_at < $4 AND a.status <> 'cancelled' GROUP BY 1, 2, 3`,
    [clinic.id, ids, rangeStart, dayEnd, tz]),
  ]);
  const counts = Object.fromEntries(Object.keys(STATUS).map((k) => [k, 0]));
  for (const r of status.rows) if (r.status in counts) counts[r.status] = r.n;
  const todayTotal = Object.entries(counts).filter(([k]) => k !== 'cancelled').reduce((s, [, n]) => s + n, 0);
  const days = daysOf(from, today).map((d) => {
    const rows = perDay.rows.filter((r) => r.day === d);
    const sum = (f) => rows.filter(f).reduce((s, r) => s + r.n, 0);
    return {
      date: d, label: dayLabel(d),
      online: sum((r) => r.source === 'online'), desk: sum((r) => r.source === 'desk'), walk_in: sum((r) => r.source === 'walk_in'),
      total: sum(() => true), completed: sum((r) => r.status === 'completed'),
    };
  });
  const out = {
    kind, today,
    todayByStatus: { total: todayTotal, statuses: Object.keys(STATUS).map((k) => ({ key: k, label: STATUS[k], count: counts[k] })) },
    counts: { today: todayTotal, toSee: counts.confirmed + counts.arrived, waiting: counts.arrived, inTreatment: counts.in_treatment, done: counts.completed, walkIns: walkIns.rows[0].n },
  };

  if (kind === 'practitioner') {
    const mine = [user.id];
    const [plans, top] = await Promise.all([
      query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE tp.status = 'proposed')::int AS waiting FROM treatment_plans tp
              WHERE tp.clinic_id = $1 AND tp.status IN ('draft', 'proposed', 'accepted', 'in_progress')
                AND (tp.created_by = ANY($2) OR EXISTS (SELECT 1 FROM treatment_plan_items x WHERE x.plan_id = tp.id AND x.practitioner_id = ANY($2))
                  OR EXISTS (SELECT 1 FROM visits v JOIN appointments a ON a.id = v.appointment_id WHERE v.id = tp.visit_id AND a.practitioner_id = ANY($2)))`,
      [clinic.id, mine]),
      query(`SELECT s.id, s.name, count(*)::int AS n
               FROM appointments a CROSS JOIN LATERAL unnest(array[a.service_id] || a.extra_service_ids) AS x(id) JOIN clinic_services s ON s.id = x.id
              WHERE ${live} AND a.starts_at >= $3 AND a.starts_at < $4 AND a.status <> 'cancelled'
              GROUP BY s.id, s.name ORDER BY n DESC, lower(s.name) LIMIT 5`,
      [clinic.id, mine, monthStart, dayEnd]),
    ]);
    out.counts.plans = plans.rows[0].n;
    out.counts.plansWaiting = plans.rows[0].waiting;
    out.visits = { days, total: days.reduce((s, d) => s + d.total, 0), completed: days.reduce((s, d) => s + d.completed, 0) };
    out.topServices = { from: month, appointments: top.rows.reduce((s, r) => s + r.n, 0), services: top.rows.map((r) => ({ id: r.id, name: r.name, count: r.n })) };
  }

  if (kind === 'nurse') {
    const [due, perTaskDay] = await Promise.all([
      query(`SELECT count(*) FILTER (WHERE t.due_at >= $3 AND t.due_at < $4)::int AS today,
                    -- A task due on a day (no time) is overdue once that day is over.
                    count(*) FILTER (WHERE CASE WHEN t.due_all_day THEN t.due_at < $3 ELSE t.due_at < now() END)::int AS overdue
               FROM clinic_tasks t WHERE t.clinic_id = $1 AND t.assigned_to = $2 AND t.status IN ('open', 'in_progress')`,
      [clinic.id, user.id, dayStart, dayEnd]),
      query(`SELECT to_char(t.due_at AT TIME ZONE $5, 'YYYY-MM-DD') AS day, t.status, count(*)::int AS n FROM clinic_tasks t
              WHERE t.clinic_id = $1 AND t.assigned_to = $2 AND t.due_at >= $3 AND t.due_at < $4 AND t.status <> 'cancelled' GROUP BY 1, 2`,
      [clinic.id, user.id, rangeStart, dayEnd, tz]),
    ]);
    out.counts.tasksToday = due.rows[0].today;
    out.counts.tasksOverdue = due.rows[0].overdue;
    const taskDays = daysOf(from, today).map((d) => {
      const rows = perTaskDay.rows.filter((r) => r.day === d);
      const of = (s) => rows.filter((r) => s.includes(r.status)).reduce((x, r) => x + r.n, 0);
      return { date: d, label: dayLabel(d), done: of(['done']), notDone: of(['not_done']), open: of(['open', 'in_progress']) };
    });
    out.tasks = { days: taskDays, done: taskDays.reduce((s, d) => s + d.done, 0), total: taskDays.reduce((s, d) => s + d.done + d.notDone + d.open, 0) };
  }

  if (kind === 'desk') {
    const bills = granted(user.permissions?.['billing.invoices']);
    const [owing, recalls] = await Promise.all([
      bills
        ? query(`SELECT count(*)::int AS n, coalesce(sum(i.total - i.credited - (i.paid - i.refunded)), 0) AS due FROM invoices i
                  WHERE i.clinic_id = $1 AND i.status = 'issued' AND i.payment_state IN ('unpaid', 'partially_paid')`, [clinic.id])
        : null,
      query(`SELECT count(*)::int AS n FROM patient_recalls r WHERE r.clinic_id = $1 AND r.status = 'due' AND r.remind_on <= $2::date`, [clinic.id, today]),
    ]);
    if (owing) out.counts.unpaid = { count: owing.rows[0].n, due: Math.round(Number(owing.rows[0].due) * 100) / 100 };
    out.counts.recalls = recalls.rows[0].n;
    out.bookings = {
      days, total: days.reduce((s, d) => s + d.total, 0),
      sources: Object.entries(SOURCES).map(([key, label]) => ({ key, label, count: days.reduce((s, d) => s + d[key], 0) })),
    };
  }
  return out;
}
