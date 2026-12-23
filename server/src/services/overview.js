// Shared queries for the dashboard (S03) and clinics list (S04).
import { ONBOARDING_ITEMS, STEP_LABELS } from '../catalog.js';
import { query } from '../db.js';

export const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v));

export function onboardingSummary(row) {
  const items = ONBOARDING_ITEMS.map((i) => ({ ...i, done: !!row.onboarding?.[i.key] }));
  const done = items.filter((i) => i.done).length;
  let label;
  if (row.owner_status === 'active') label = done === items.length ? 'Live' : `${done} of ${items.length} setup steps`;
  else if (!row.invite_sent_at) label = 'Invite not sent';
  else if (new Date(row.invite_expires_at) < new Date()) label = 'Invite expired';
  else label = 'Invite not accepted';
  return { items, done, total: items.length, label };
}

export async function listClinics({ limit = 500 } = {}) {
  const { rows } = await query(
    `SELECT c.id, c.display_name, c.slug, c.specialties, c.city, c.status, c.is_pilot, c.created_at, c.onboarding,
            c.migration_review_requested,
            s.plan_code, p.name AS plan_name, s.practitioner_seats, s.trial_ends_at, s.renews_at,
            (SELECT count(*)::int FROM clinic_users u
              WHERE u.clinic_id = c.id AND u.is_practitioner AND u.status <> 'disabled') AS seats_used,
            o.id AS owner_id, o.name AS owner_name, o.status AS owner_status,
            inv.created_at AS invite_sent_at, inv.expires_at AS invite_expires_at
       FROM clinics c
       JOIN clinic_subscriptions s ON s.clinic_id = c.id
       JOIN plans p ON p.code = s.plan_code
       LEFT JOIN LATERAL (SELECT * FROM clinic_users u WHERE u.clinic_id = c.id AND u.role = 'owner'
                           ORDER BY u.created_at LIMIT 1) o ON true
       LEFT JOIN LATERAL (SELECT * FROM clinic_invites i WHERE i.clinic_user_id = o.id AND i.revoked_at IS NULL
                           ORDER BY i.created_at DESC LIMIT 1) inv ON true
      ORDER BY c.created_at DESC
      LIMIT $1`,
    [limit],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.display_name,
    slug: r.slug,
    specialties: r.specialties,
    city: r.city,
    status: r.status,
    isPilot: r.is_pilot,
    createdAt: r.created_at,
    plan: { code: r.plan_code, name: r.plan_name },
    seats: { used: r.seats_used, total: r.practitioner_seats },
    trialEndsAt: r.trial_ends_at,
    renewsAt: r.renews_at,
    owner: { id: r.owner_id, name: r.owner_name, status: r.owner_status, inviteSentAt: r.invite_sent_at, inviteExpiresAt: r.invite_expires_at },
    migrationReviewRequested: r.migration_review_requested,
    onboarding: onboardingSummary(r),
  }));
}

export async function platformStats() {
  const counts = (
    await query(
      `SELECT count(*) FILTER (WHERE status <> 'suspended')::int AS live,
              count(*) FILTER (WHERE status <> 'suspended' AND created_at >= date_trunc('month', now()))::int AS added_this_month,
              count(*) FILTER (WHERE status = 'trial')::int AS on_trial,
              count(*) FILTER (WHERE status = 'past_due')::int AS past_due,
              count(*) FILTER (WHERE status = 'suspended')::int AS suspended,
              -- Invite pending (S03): not suspended, and the owner hasn't set up their account yet.
              count(*) FILTER (WHERE status <> 'suspended' AND EXISTS (
                SELECT 1 FROM clinic_users u WHERE u.clinic_id = clinics.id AND u.role = 'owner' AND u.status = 'invited'))::int AS invite_pending
         FROM clinics`,
    )
  ).rows[0];
  const trialSoon = (
    await query(
      `SELECT count(*)::int AS n, min(s.trial_ends_at - current_date)::int AS min_days
         FROM clinics c JOIN clinic_subscriptions s ON s.clinic_id = c.id
        WHERE c.status = 'trial' AND s.trial_ends_at BETWEEN current_date AND current_date + 3`,
    )
  ).rows[0];
  const pastDueNames = (await query(`SELECT display_name FROM clinics WHERE status = 'past_due' ORDER BY display_name LIMIT 3`)).rows.map(
    (r) => r.display_name,
  );
  const drafts = (
    await query(`SELECT count(*)::int AS n, min(created_at) AS oldest FROM clinic_drafts WHERE status IN ('draft', 'failed')`)
  ).rows[0];
  // Across every clinic: patients on their lists, and bookings made this month (holds that never became one left out).
  const [patients, bookings] = await Promise.all([
    query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE created_at >= date_trunc('month', now()))::int AS fresh FROM clinic_patients`),
    query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE source = 'online')::int AS online FROM appointments
            WHERE created_at >= date_trunc('month', now()) AND status NOT IN ('held', 'released')`),
  ]);
  return {
    live: counts.live,
    addedThisMonth: counts.added_this_month,
    onTrial: counts.on_trial,
    trialEndingSoon: { count: trialSoon.n, minDays: trialSoon.min_days },
    pastDue: counts.past_due,
    pastDueNames,
    suspended: counts.suspended,
    invitePending: counts.invite_pending,
    drafts: { count: drafts.n, oldest: drafts.oldest },
    patients: { count: patients.rows[0].n, newThisMonth: patients.rows[0].fresh },
    bookingsThisMonth: { count: bookings.rows[0].n, online: bookings.rows[0].online },
  };
}

export function draftSummary(row) {
  const currentStep = Math.min(row.max_step_completed + 1, Object.keys(STEP_LABELS).length);
  return {
    id: row.id,
    name: row.data?.details?.displayName || 'Untitled clinic',
    currentStep,
    stepLabel: STEP_LABELS[currentStep],
    status: row.status,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listDrafts() {
  const { rows } = await query(`SELECT * FROM clinic_drafts WHERE status IN ('draft', 'failed') ORDER BY updated_at DESC`);
  return rows.map(draftSummary);
}

const CHART_STATUSES = [['active', 'Active'], ['trial', 'Trial'], ['past_due', 'Past due'], ['suspended', 'Suspended']];
const ONBOARDING_STAGES = [
  ['not_sent', 'Invite not sent'],
  ['pending', 'Invite not accepted'],
  ['expired', 'Invite expired'],
  ['setting_up', 'Owner setting up'],
  ['live', 'Live'],
];
const stageOf = (c) => {
  if (c.owner.status === 'active') return c.onboarding.done === c.onboarding.total ? 'live' : 'setting_up';
  if (c.onboarding.label === 'Invite not sent') return 'not_sent';
  return c.onboarding.label === 'Invite expired' ? 'expired' : 'pending';
};

/**
 * The admin dashboard's charts (S03), from the clinic list: clinics added per month over the last 12 (UTC months),
 * clinics by status, clinics by plan with the practitioner seats in use, and where each owner is in onboarding
 * (suspended clinics left out). Business figures only: no patient or clinical data.
 */
export async function dashboardCharts(clinics) {
  const now = new Date();
  const months = [];
  for (let i = 11; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    months.push({ key: d.toISOString().slice(0, 7), count: 0 });
  }
  const byMonth = new Map(months.map((m) => [m.key, m]));
  for (const c of clinics) {
    const m = byMonth.get(new Date(c.createdAt).toISOString().slice(0, 7));
    if (m) m.count += 1;
  }
  const plans = (await query('SELECT code, name FROM plans ORDER BY sort')).rows;
  const live = clinics.filter((c) => c.status !== 'suspended');
  return {
    total: clinics.length,
    months,
    statuses: CHART_STATUSES.map(([key, label]) => ({ key, label, count: clinics.filter((c) => c.status === key).length })),
    plans: plans.map((p) => ({ key: p.code, label: p.name, count: clinics.filter((c) => c.plan.code === p.code).length })),
    seats: live.reduce((s, c) => ({ used: s.used + c.seats.used, total: s.total + (c.seats.total ?? 0) }), { used: 0, total: 0 }),
    onboarding: ONBOARDING_STAGES.map(([key, label]) => ({ key, label, count: live.filter((c) => stageOf(c) === key).length })),
    liveCount: live.length,
  };
}
