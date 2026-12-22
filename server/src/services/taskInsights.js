// The Overview tab (teams by department, each person's workload and availability today) and Task reports
// (completion by person, department and category, what is overdue, missed medication and other exceptions, and the
// activity log), for the people the viewer covers.
import { query } from '../db.js';
import { HttpError } from '../lib/http.js';
import { granted } from '../lib/clinicRoles.js';
import { addDays, dayKeyOf, zonedInstant } from '../lib/zonedTime.js';
import { clinicToday } from './staff.js';
import { coveredIds, coversEveryone, mayGiveTasks } from './taskTeams.js';
import { STATUS_LABEL, whenText } from './tasks.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROLE_NAME = `(SELECT name FROM clinic_roles r WHERE r.clinic_id = u.clinic_id AND r.key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END)`;

/** The people in view: those the viewer covers (everyone for "To anyone"), the viewer included. */
async function people(clinic, user) {
  const ids = await coveredIds(clinic, user);
  const { rows } = await query(
    `SELECT u.id, u.name, u.status, u.job_title, u.is_practitioner, u.weekly_schedule, u.department_id, d.name AS department, ${ROLE_NAME} AS role_name,
            coalesce((SELECT array_agg(t.name ORDER BY t.name) FROM clinic_team_members m JOIN clinic_teams t ON t.id = m.team_id WHERE m.member_id = u.id), '{}') AS teams
       FROM clinic_users u LEFT JOIN clinic_departments d ON d.id = u.department_id
      WHERE u.clinic_id = $1 AND u.status <> 'disabled' ${ids === null ? '' : 'AND u.id = ANY($2)'}
      ORDER BY lower(u.name)`,
    ids === null ? [clinic.id] : [clinic.id, ids],
  );
  return rows;
}

/** Today for each person: on leave, a day off, the hours they work, or the clinic's hours. */
async function availabilityToday(clinic, list) {
  const today = clinicToday(clinic);
  const leave = (await query(
    `SELECT clinic_user_id, kind, sessions, to_char(end_date, 'YYYY-MM-DD') AS until FROM clinic_staff_leave WHERE clinic_user_id = ANY($1) AND status = 'approved' AND start_date <= $2::date AND end_date >= $2::date`,
    [list.map((p) => p.id), today],
  )).rows;
  const holiday = (await query('SELECT name, open_from, open_to FROM clinic_holidays WHERE clinic_id = $1 AND day = $2::date', [clinic.id, today])).rows[0];
  const out = {};
  for (const p of list) {
    const own = leave.find((l) => l.clinic_user_id === p.id);
    if (own?.kind === 'leave') { out[p.id] = { state: 'leave', label: `On leave until ${new Date(`${own.until}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}` }; continue; }
    if (holiday && !holiday.open_from) { out[p.id] = { state: 'off', label: `Clinic closed (${holiday.name})` }; continue; }
    const weekly = p.is_practitioner ? p.weekly_schedule ?? clinic.opening_hours : clinic.opening_hours;
    const sessions = own?.kind === 'hours' ? own.sessions ?? [] : weekly?.[dayKeyOf(today)] ?? null;
    if (sessions === null) out[p.id] = { state: 'working', label: 'Working' };
    else if (!sessions.length) out[p.id] = { state: 'off', label: 'Day off' };
    else out[p.id] = { state: 'working', label: sessions.map((s) => `${s.from}–${s.to}`).join(', ') };
  }
  return out;
}

/** The Overview tab: everyone's load, teams by department, and who looks overloaded. */
export async function taskOverview(clinic, user) {
  if (!mayGiveTasks(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role sees only the tasks given to or by them.');
  const list = await people(clinic, user);
  const ids = list.map((p) => p.id);
  const dayStart = zonedInstant(clinicToday(clinic), '00:00', clinic.timezone || 'UTC');
  const counts = new Map((await query(
    `SELECT assigned_to AS id,
            count(*) FILTER (WHERE status = 'open')::int AS pending,
            count(*) FILTER (WHERE status = 'in_progress')::int AS in_progress,
            count(*) FILTER (WHERE status IN ('open', 'in_progress') AND coalesce(deadline_at, due_at) < now())::int AS overdue,
            count(*) FILTER (WHERE status IN ('open', 'in_progress') AND due_at >= $3 AND due_at < $3::timestamptz + interval '1 day')::int AS due_today,
            count(*) FILTER (WHERE status = 'done' AND done_at >= $3)::int AS done_today
       FROM clinic_tasks WHERE clinic_id = $1 AND assigned_to = ANY($2) GROUP BY 1`,
    [clinic.id, ids, dayStart],
  )).rows.map((r) => [r.id, r]));
  const avail = await availabilityToday(clinic, list);
  const active = (id) => (counts.get(id)?.pending ?? 0) + (counts.get(id)?.in_progress ?? 0);
  const withWork = list.filter((p) => active(p.id) > 0);
  const average = withWork.length ? withWork.reduce((n, p) => n + active(p.id), 0) / withWork.length : 0;
  // Busy: well above the average load, or several overdue.
  const busyAt = Math.max(5, Math.ceil(average * 1.5));
  const workload = list.map((p) => {
    const c = counts.get(p.id) ?? {};
    return {
      id: p.id, name: p.name, role: p.role_name ?? '', jobTitle: p.job_title, department: p.department, teams: p.teams, me: p.id === user.id,
      pending: c.pending ?? 0, inProgress: c.in_progress ?? 0, overdue: c.overdue ?? 0, dueToday: c.due_today ?? 0, doneToday: c.done_today ?? 0,
      availability: avail[p.id],
      busy: active(p.id) >= busyAt || (c.overdue ?? 0) >= 3,
    };
  });
  const all = user.canManageSetup || coversEveryone(user);
  const teams = (await query(
    `SELECT t.id, t.name, d.name AS department, l.name AS lead, t.lead_id,
            (SELECT count(*) FROM clinic_team_members m JOIN clinic_users u ON u.id = m.member_id AND u.status <> 'disabled' WHERE m.team_id = t.id)::int AS members,
            (SELECT count(*) FROM clinic_tasks x WHERE x.status IN ('open', 'in_progress') AND x.assigned_to IN (SELECT member_id FROM clinic_team_members WHERE team_id = t.id))::int AS active,
            (SELECT count(*) FROM clinic_tasks x WHERE x.status IN ('open', 'in_progress') AND coalesce(x.deadline_at, x.due_at) < now() AND x.assigned_to IN (SELECT member_id FROM clinic_team_members WHERE team_id = t.id))::int AS overdue
       FROM clinic_teams t JOIN clinic_users l ON l.id = t.lead_id LEFT JOIN clinic_departments d ON d.id = t.department_id
      WHERE t.clinic_id = $1 ${all ? '' : 'AND (t.lead_id = ANY($2) )'}
      ORDER BY d.name NULLS LAST, lower(t.name)`,
    all ? [clinic.id] : [clinic.id, ids],
  )).rows;
  const departments = [];
  for (const t of teams) {
    const key = t.department ?? 'No department';
    let d = departments.find((x) => x.name === key);
    if (!d) { d = { name: key, teams: [] }; departments.push(d); }
    d.teams.push({ id: t.id, name: t.name, lead: t.lead, members: t.members, active: t.active, overdue: t.overdue });
  }
  return { workload, departments, busyAt, people: list.length };
}

/** Task reports for a period (default: the last 30 days), for the people the viewer covers. */
export async function taskReports(clinic, user, q = {}) {
  if (!mayGiveTasks(user) && !granted(user.permissions?.['reports.view'])) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include task reports.');
  const today = clinicToday(clinic);
  const to = DATE.test(q.to ?? '') ? q.to : today;
  let from = DATE.test(q.from ?? '') ? q.from : addDays(to, -29);
  if (from > to) from = to;
  const tz = clinic.timezone || 'UTC';
  const start = zonedInstant(from, '00:00', tz);
  const end = zonedInstant(addDays(to, 1), '00:00', tz);
  // reports.view "own" without "give tasks": the viewer's own tasks only.
  const ids = mayGiveTasks(user) ? await coveredIds(clinic, user) : [user.id];
  const params = [clinic.id, start, end];
  let scope = '';
  if (ids !== null) { params.push(ids); scope = `AND t.assigned_to = ANY($${params.length})`; }
  const inPeriod = `t.clinic_id = $1 AND coalesce(t.due_at, t.created_at) >= $2 AND coalesce(t.due_at, t.created_at) < $3 ${scope}`;
  const sums = `count(*) FILTER (WHERE t.status <> 'cancelled')::int AS tasks,
                count(*) FILTER (WHERE t.status = 'done')::int AS done,
                count(*) FILTER (WHERE t.status = 'done' AND (coalesce(t.deadline_at, t.due_at) IS NULL OR t.done_at <= coalesce(t.deadline_at, t.due_at) + interval '15 minutes'))::int AS on_time,
                count(*) FILTER (WHERE t.status = 'not_done')::int AS not_done,
                count(*) FILTER (WHERE t.status IN ('open', 'in_progress'))::int AS open,
                count(*) FILTER (WHERE t.status IN ('open', 'in_progress') AND coalesce(t.deadline_at, t.due_at) < now())::int AS overdue,
                count(*) FILTER (WHERE t.status = 'cancelled')::int AS cancelled`;
  const rate = (r) => ({ ...r, rate: r.tasks ? Math.round((r.done / r.tasks) * 100) : null });
  const byPerson = (await query(
    `SELECT u.id, u.name, d.name AS department, ${sums}
       FROM clinic_tasks t JOIN clinic_users u ON u.id = t.assigned_to LEFT JOIN clinic_departments d ON d.id = u.department_id
      WHERE ${inPeriod} GROUP BY u.id, u.name, d.name ORDER BY lower(u.name)`,
    params,
  )).rows.map(rate);
  const byDepartment = (await query(
    `SELECT coalesce(d.name, 'No department') AS name, count(DISTINCT t.assigned_to)::int AS people, ${sums}
       FROM clinic_tasks t JOIN clinic_users u ON u.id = t.assigned_to LEFT JOIN clinic_departments d ON d.id = u.department_id
      WHERE ${inPeriod} GROUP BY 1 ORDER BY min(d.name) IS NULL, 1`,
    params,
  )).rows.map(rate);
  const byCategory = (await query(
    `SELECT coalesce(c.name, 'No category') AS name, ${sums}
       FROM clinic_tasks t LEFT JOIN clinic_task_categories c ON c.id = t.category_id
      WHERE ${inPeriod} GROUP BY 1 ORDER BY 2 DESC`,
    params,
  )).rows.map(rate);
  const overdue = (await query(
    `SELECT t.id, t.title, t.due_at, t.due_all_day, t.deadline_at, t.priority, u.name AS assignee, p.name AS patient
       FROM clinic_tasks t JOIN clinic_users u ON u.id = t.assigned_to LEFT JOIN patients p ON p.id = t.patient_id
      WHERE t.clinic_id = $1 AND t.status IN ('open', 'in_progress') AND coalesce(t.deadline_at, t.due_at) < now() ${scope.replace(/\$\d+/, `$2`)}
      ORDER BY coalesce(t.deadline_at, t.due_at) LIMIT 100`,
    ids === null ? [clinic.id] : [clinic.id, ids],
  )).rows;
  const exceptions = (await query(
    `SELECT t.id, t.title, t.medication, t.done_note, t.done_at, t.due_at, t.due_all_day, u.name AS assignee, b.name AS by, p.name AS patient
       FROM clinic_tasks t JOIN clinic_users u ON u.id = t.assigned_to LEFT JOIN clinic_users b ON b.id = t.done_by LEFT JOIN patients p ON p.id = t.patient_id
      WHERE ${inPeriod} AND t.status = 'not_done' ORDER BY t.done_at DESC LIMIT 100`,
    params,
  )).rows;
  const activity = (await query(
    `SELECT a.action, a.meta, a.created_at, coalesce(x.name, 'CareDayDesk') AS actor
       FROM audit_log a JOIN clinic_tasks t ON t.id::text = a.target_id LEFT JOIN clinic_users x ON x.id = a.actor_id
      WHERE a.clinic_id = $1 AND a.target_type = 'clinic_task' AND a.action <> 'task.generated' AND a.created_at >= $2 AND a.created_at < $3 ${scope}
      ORDER BY a.created_at DESC LIMIT 100`,
    params,
  )).rows;
  const total = byPerson.reduce((s, r) => ({
    tasks: s.tasks + r.tasks, done: s.done + r.done, onTime: s.onTime + r.on_time, notDone: s.notDone + r.not_done, open: s.open + r.open, overdue: s.overdue + r.overdue,
  }), { tasks: 0, done: 0, onTime: 0, notDone: 0, open: 0, overdue: 0 });
  const ACTION = {
    'task.created': 'Gave', 'task.updated': 'Changed', 'task.reassigned': 'Reassigned', 'task.started': 'Started', 'task.done': 'Completed',
    'task.not_done': 'Couldn’t do', 'task.reopened': 'Reopened', 'task.cancelled': 'Cancelled', 'task.file_added': 'Added a file', 'task.file_removed': 'Removed a file',
  };
  return {
    from, to,
    total: { ...total, rate: total.tasks ? Math.round((total.done / total.tasks) * 100) : null },
    byPerson: byPerson.map((r) => ({ id: r.id, name: r.name, department: r.department, tasks: r.tasks, done: r.done, onTime: r.on_time, notDone: r.not_done, open: r.open, overdue: r.overdue, rate: r.rate })),
    byDepartment: byDepartment.map((r) => ({ name: r.name, people: r.people, tasks: r.tasks, done: r.done, notDone: r.not_done, open: r.open, overdue: r.overdue, rate: r.rate })),
    byCategory: byCategory.map((r) => ({ name: r.name, tasks: r.tasks, done: r.done, notDone: r.not_done, rate: r.rate })),
    overdue: overdue.map((r) => ({ id: r.id, title: r.title, assignee: r.assignee, patient: r.patient, priority: r.priority, due: whenText(clinic, r.deadline_at ?? r.due_at, !r.deadline_at && r.due_all_day) })),
    exceptions: exceptions.map((r) => ({
      id: r.id, title: r.title, medication: r.medication, reason: r.done_note, assignee: r.assignee, by: r.by, patient: r.patient,
      due: r.due_at ? whenText(clinic, r.due_at, r.due_all_day) : null, at: r.done_at,
    })),
    activity: activity.map((a) => ({
      at: a.created_at, by: a.actor, what: ACTION[a.action] ?? a.action, title: a.meta?.title ?? '',
      detail: [a.meta?.to && a.action !== 'task.reassigned' ? `for ${a.meta.to}` : null, a.action === 'task.reassigned' ? `${a.meta.from} → ${a.meta.to}` : null, a.meta?.reason ? `Reason: ${a.meta.reason}` : null, a.meta?.note ? `“${a.meta.note}”` : null].filter(Boolean).join(' · '),
    })),
    statusLabels: STATUS_LABEL,
  };
}
