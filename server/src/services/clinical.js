// The Clinical section's lists: My visits (a practitioner's patients for a day, in the order they'll be seen, each
// with their last visit and open treatment plan) and Treatment plans (multi-visit plans with what is done so far).
// Editing still happens in the visit screens (step 3, plan); these pages only list and open them.
import { query } from '../db.js';
import { HttpError } from '../lib/http.js';
import { withPortalAlerts } from '../lib/portalAlerts.js';
import { addDays, localParts, zonedInstant } from '../lib/zonedTime.js';
import { clinicNow } from './availability.js';
import { limitOf, ownIds } from './desk.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const STATUS = { confirmed: 'Scheduled', arrived: 'Arrived', in_treatment: 'In treatment', completed: 'Completed', no_show: 'No-show', cancelled: 'Cancelled' };
export const PLAN_STATUS = { draft: 'Draft', proposed: 'Proposed', accepted: 'Accepted', in_progress: 'In progress', completed: 'Completed', declined: 'Declined' };
const OPEN = ['draft', 'proposed', 'accepted', 'in_progress'];

// ---------------------------------------------------------------- My visits
/** GET /my-visits?date=: the signed-in practitioner's appointments that day; for a nurse, those of who they assist. */
export async function myVisits(clinic, user, q = {}) {
  if (!user.isPractitioner && user.permissions?.['clinical.vitals'] !== true) throw new HttpError(403, 'FORBIDDEN', 'My visits is for practitioners and the people who assist them.');
  const whose = user.isPractitioner ? [user.id] : await ownIds(user);
  const tz = clinic.timezone || 'UTC';
  const today = clinicNow(clinic).date;
  const date = DATE.test(q.date ?? '') ? q.date : today;
  const rows = (await query(
    `SELECT a.id, a.token_no, a.arrived_at, a.starts_at, a.ends_at, a.status, a.patient_id, a.desk_note, a.reason, a.urgent, (SELECT coalesce(u.display_name, u.name) FROM clinic_users u WHERE u.id = a.practitioner_id) AS with_name, coalesce(a.service_label, s.name) AS service, p.name AS patient,
            to_char(p.date_of_birth, 'YYYY-MM-DD') AS dob, p.allergies, p.conditions, p.account_id, cp.alerts,
            (SELECT json_build_object('signed', v.signed_at IS NOT NULL) FROM visits v WHERE v.appointment_id = a.id) AS visit
       FROM appointments a JOIN clinic_services s ON s.id = a.service_id LEFT JOIN patients p ON p.id = a.patient_id
       LEFT JOIN clinic_patients cp ON cp.clinic_id = a.clinic_id AND cp.patient_id = a.patient_id
      WHERE a.clinic_id = $1 AND a.practitioner_id = ANY($2) AND a.starts_at >= $3 AND a.starts_at < $4
        AND a.status NOT IN ('held', 'released') AND NOT (a.status = 'cancelled' AND a.cancel_reason IS NOT DISTINCT FROM 'Rescheduled')
      ORDER BY a.starts_at, a.created_at`,
    [clinic.id, whose, zonedInstant(date, '00:00', tz), zonedInstant(addDays(date, 1), '00:00', tz)],
  )).rows;
  const patients = [...new Set(rows.map((r) => r.patient_id).filter(Boolean))];
  const [last, plans] = patients.length ? await Promise.all([
    // Each patient's visits before this day (signed), newest first.
    query(
      `SELECT v.patient_id, a.starts_at, coalesce(a.service_label, s.name) AS service, v.diagnoses, v.restricted, coalesce(u.display_name, u.name) AS practitioner
         FROM visits v JOIN appointments a ON a.id = v.appointment_id JOIN clinic_services s ON s.id = a.service_id JOIN clinic_users u ON u.id = a.practitioner_id
        WHERE v.clinic_id = $1 AND v.patient_id = ANY($2) AND v.signed_at IS NOT NULL AND a.starts_at < $3
        ORDER BY a.starts_at DESC`,
      [clinic.id, patients, zonedInstant(date, '00:00', tz)],
    ),
    query(
      `SELECT tp.id, tp.patient_id, tp.title, tp.status,
              count(i.id) FILTER (WHERE i.status <> 'cancelled') AS total, count(i.id) FILTER (WHERE i.status = 'done') AS done,
              (SELECT i2.name FROM treatment_plan_items i2 WHERE i2.plan_id = tp.id AND i2.status IN ('planned', 'today') ORDER BY i2.stage, i2.sort, i2.created_at LIMIT 1) AS next
         FROM treatment_plans tp LEFT JOIN treatment_plan_items i ON i.plan_id = tp.id
        WHERE tp.clinic_id = $1 AND tp.patient_id = ANY($2) AND tp.status = ANY($3)
        GROUP BY tp.id ORDER BY tp.created_at DESC`,
      [clinic.id, patients, OPEN],
    ),
  ]).then(([a, b]) => [a.rows, b.rows]) : [[], []];
  const visits = rows.map((r) => {
    const w = localParts(r.starts_at, tz);
    const prev = last.find((v) => v.patient_id === r.patient_id);
    const plan = plans.find((p) => p.patient_id === r.patient_id);
    const age = r.dob ? Number(date.slice(0, 4)) - Number(r.dob.slice(0, 4)) - (date.slice(5) < r.dob.slice(5) ? 1 : 0) : null;
    const own = (r.alerts ?? []).map((a) => a.text && `${a.kind === 'allergy' ? 'Allergy' : a.kind === 'condition' ? 'Condition' : 'Alert'}: ${a.text}`).filter(Boolean);
    const alerts = r.account_id ? withPortalAlerts(own, r) : own;
    return {
      id: r.id, time: w.time, endTime: localParts(r.ends_at, tz).time, status: r.status, statusLabel: STATUS[r.status] ?? r.status,
      token: ['arrived', 'in_treatment', 'completed'].includes(r.status) ? r.token_no : null, waitingMin: r.status === 'arrived' && r.arrived_at ? Math.max(0, Math.round((Date.now() - new Date(r.arrived_at)) / 60_000)) : null,
      patient: { id: r.patient_id, name: r.patient, age, alerts }, service: r.service, note: r.desk_note ?? '', reason: r.reason ?? '', urgent: r.urgent, practitioner: user.isPractitioner ? null : r.with_name,
      lastVisit: prev ? {
        date: localParts(prev.starts_at, tz).date, service: prev.service, practitioner: prev.practitioner,
        diagnoses: prev.restricted ? [] : prev.diagnoses ?? [], restricted: prev.restricted,
      } : null,
      plan: plan ? { title: plan.title, statusLabel: PLAN_STATUS[plan.status], done: Number(plan.done), total: Number(plan.total), next: plan.next } : null,
      canOpen: ['arrived', 'in_treatment', 'completed'].includes(r.status), signed: !!r.visit?.signed,
    };
  });
  const count = (s) => visits.filter((v) => s.includes(v.status)).length;
  return {
    date, today, visits,
    counts: { all: visits.filter((v) => v.status !== 'cancelled').length, waiting: count(['arrived']), done: count(['completed']), toSee: count(['confirmed', 'arrived', 'in_treatment']) },
  };
}

// ---------------------------------------------------------------- Treatment plans
const FILTERS = { open: OPEN, proposed: ['proposed'], accepted: ['accepted', 'in_progress'], completed: ['completed'], declined: ['declined'], draft: ['draft'] };

/** GET /treatment-plans?status=&q=: plans the person may see (clinical.view: all, or own patients' plans). */
export async function treatmentPlans(clinic, user, q = {}) {
  const view = user.permissions?.['clinical.view'];
  if (!view || view === 'none' || user.permissions?.['clinical.write'] !== true) {
    throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include treatment plans.');
  }
  // The list follows the person's calendar: their own patients' plans, or everyone's (any plan opens from the patient record).
  const own = view === 'all' && (user.permissions?.['calendar.view'] === 'all' || q.patient) ? null : await ownIds(user);
  // One patient's plans (the patient record's Treatment plans tab): every status.
  const patient = /^[0-9a-f-]{36}$/i.test(String(q.patient ?? '')) ? q.patient : null;
  const status = patient ? 'all' : q.status in FILTERS ? q.status : 'open';
  const search = String(q.q ?? '').trim().slice(0, 80);
  const params = [clinic.id, own];
  const where = [
    'tp.clinic_id = $1',
    // 'own': plans they wrote, with items for them, or started in their visit.
    `($2::uuid[] IS NULL OR tp.created_by = ANY($2) OR EXISTS (SELECT 1 FROM treatment_plan_items x WHERE x.plan_id = tp.id AND x.practitioner_id = ANY($2))
       OR EXISTS (SELECT 1 FROM visits v JOIN appointments a ON a.id = v.appointment_id WHERE v.id = tp.visit_id AND a.practitioner_id = ANY($2)))`,
  ];
  if (patient) {
    params.push(patient);
    where.push(`tp.patient_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    where.push(`(p.name ILIKE $${params.length} OR p.patient_no ILIKE $${params.length} OR tp.title ILIKE $${params.length})`);
  }
  const whereSql = where.join(' AND ');
  const [rows, counts] = await Promise.all([
    query(
      `SELECT tp.*, p.name AS patient, p.patient_no,
              coalesce(sum(i.price) FILTER (WHERE i.status <> 'cancelled'), 0) AS estimate,
              coalesce(sum(i.price) FILTER (WHERE i.status = 'done'), 0) AS done_value,
              count(i.id) FILTER (WHERE i.status <> 'cancelled') AS total, count(i.id) FILTER (WHERE i.status = 'done') AS done,
              (SELECT json_build_object('name', n.name, 'on', to_char(n.planned_on, 'YYYY-MM-DD')) FROM treatment_plan_items n
                WHERE n.plan_id = tp.id AND n.status IN ('planned', 'today') ORDER BY n.stage, n.sort, n.created_at LIMIT 1) AS next,
              (SELECT string_agg(DISTINCT coalesce(u.display_name, u.name), ', ') FROM treatment_plan_items x JOIN clinic_users u ON u.id = x.practitioner_id
                WHERE x.plan_id = tp.id AND x.status <> 'cancelled') AS practitioners
         FROM treatment_plans tp JOIN patients p ON p.id = tp.patient_id LEFT JOIN treatment_plan_items i ON i.plan_id = tp.id
        WHERE ${whereSql} AND tp.status = ANY($${params.length + 1})
        GROUP BY tp.id, p.name, p.patient_no ORDER BY tp.updated_at DESC LIMIT 200`,
      [...params, status === 'all' ? Object.values(FILTERS).flat() : FILTERS[status]],
    ),
    query(`SELECT tp.status, count(*)::int AS n FROM treatment_plans tp JOIN patients p ON p.id = tp.patient_id WHERE ${whereSql} GROUP BY tp.status`, params),
  ]);
  // Where "Open" goes: the patient's latest visit this person may open (step 3 shows the current plan).
  const cal = user.permissions?.['calendar.view'];
  const limit = cal && cal !== 'none' ? await limitOf(user, cal) : [];
  const patientIds = [...new Set(rows.rows.map((r) => r.patient_id))];
  const latest = patientIds.length && limit?.length !== 0 ? (await query(
    `SELECT DISTINCT ON (v.patient_id) v.patient_id, v.appointment_id FROM visits v JOIN appointments a ON a.id = v.appointment_id
      WHERE v.clinic_id = $1 AND v.patient_id = ANY($2) AND ($3::uuid[] IS NULL OR a.practitioner_id = ANY($3))
      ORDER BY v.patient_id, a.starts_at DESC`,
    [clinic.id, patientIds, limit],
  )).rows : [];
  const by = Object.fromEntries(counts.rows.map((r) => [r.status, r.n]));
  const tz = clinic.timezone || 'UTC';
  return {
    status, own: !!own,
    counts: Object.fromEntries(Object.entries(FILTERS).map(([k, list]) => [k, list.reduce((s, x) => s + (by[x] ?? 0), 0)])),
    plans: rows.rows.map((r) => ({
      id: r.id, title: r.title, version: r.version, status: r.status, statusLabel: PLAN_STATUS[r.status] ?? r.status,
      patient: { id: r.patient_id, name: r.patient, patientNo: r.patient_no },
      done: Number(r.done), total: Number(r.total), estimate: r2(r.estimate), doneValue: r2(r.done_value),
      next: r.next?.name ? { name: r.next.name, on: r.next.on } : null, practitioners: r.practitioners ?? '',
      acceptedHow: r.accepted_how, declinedReason: r.declined_reason, updated: localParts(r.updated_at, tz).date,
      visitId: latest.find((v) => v.patient_id === r.patient_id)?.appointment_id ?? null,
    })),
  };
}
