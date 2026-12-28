// Reference data, plans, system health and the support access log.
import { Router } from 'express';
import { WORLD_COUNTRIES } from '../worldCountries.js';
import {
  DATE_FORMATS, LANGUAGES, MODULES, ONBOARDING_ITEMS, SPECIALTIES,
  STEP_LABELS, STORAGE_OPTIONS, TRIAL_OPTIONS,
} from '../catalog.js';
import { config, workspaceAddress } from '../config.js';
import { query } from '../db.js';
import { deliveryModes } from '../lib/messaging.js';
import { scannerStatus } from '../lib/documentStore.js';
import { backupStatus } from '../lib/backups.js';
import { starterServices } from '../specialtyPacks.js';

const router = Router();

const planJson = (p) => ({
  code: p.code, name: p.name, priceLabel: p.price_label, audience: p.audience, minPractitioners: p.min_practitioners,
  maxPractitioners: p.max_practitioners, staffLoginsIncluded: p.staff_logins_included, specialtyModuleLimit: p.specialty_module_limit,
  smsPerMonth: p.sms_per_month, whatsappPerMonth: p.whatsapp_per_month, storageGb: p.storage_gb, features: p.features,
  available: p.available,
});

router.get('/meta', async (_req, res) => {
  const plans = (await query('SELECT * FROM plans ORDER BY sort')).rows.map(planJson);
  res.json({
    rootDomain: config.rootDomain, workspaceAddress: workspaceAddress(), specialties: SPECIALTIES.map((s) => ({ ...s, starter: starterServices(s.key).length > 0 })), modules: MODULES, worldCountries: WORLD_COUNTRIES,
    languages: LANGUAGES, dateFormats: DATE_FORMATS, trialOptions: TRIAL_OPTIONS, storageOptions: STORAGE_OPTIONS,
    onboardingItems: ONBOARDING_ITEMS, stepLabels: STEP_LABELS, plans,
  });
});

router.get('/plans', async (_req, res) => {
  const { rows } = await query(
    `SELECT p.*, count(c.id) FILTER (WHERE c.status <> 'suspended')::int AS clinics
       FROM plans p LEFT JOIN clinic_subscriptions s ON s.plan_code = p.code LEFT JOIN clinics c ON c.id = s.clinic_id
      GROUP BY p.code ORDER BY p.sort`,
  );
  res.json({ plans: rows.map((p) => ({ ...planJson(p), clinics: p.clinics })) });
});

/** Messages to patients failed to someone the admin has no business knowing: enough of the address to spot a typo, no more. */
const TO_STAFF = /^(admin|clinic|security|staff)\./;
const masked = (to) => (String(to).includes('@') ? String(to).replace(/^(.)[^@]*/, '$1•••') : `••• ${String(to).slice(-3)}`);
function failureJson(f) {
  const to = TO_STAFF.test(f.template ?? '') ? f.recipient : masked(f.recipient);
  return { id: f.id, channel: f.channel, recipient: to, error: f.recipient ? f.error?.replaceAll(f.recipient, to) : f.error, clinic: f.clinic, createdAt: f.created_at };
}

router.get('/system-health', async (_req, res) => {
  const started = Date.now();
  const db = (await query('SELECT version() AS v, now() AS t')).rows[0];
  const latencyMs = Date.now() - started;
  const totals = (
    await query(
      `SELECT count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'logged')::int AS logged,
              count(*) FILTER (WHERE status = 'failed')::int AS failed
         FROM message_log WHERE created_at > now() - interval '24 hours'`,
    )
  ).rows[0];
  const failures = (
    await query(
      `SELECT m.id, m.channel, m.recipient, m.template, m.error, m.created_at, c.display_name AS clinic
         FROM message_log m LEFT JOIN clinics c ON c.id = m.clinic_id
        WHERE m.status = 'failed' ORDER BY m.created_at DESC LIMIT 20`,
    )
  ).rows;
  const sessions = (await query(`SELECT count(*)::int AS n FROM admin_sessions WHERE stage = 'active' AND expires_at > now()`)).rows[0].n;
  const modes = deliveryModes();
  // 'dev-log' only writes messages to a file: fine on a laptop, a failure on a live server.
  const channelOk = (mode) => (mode === 'dev-log' ? (config.isProd ? false : null) : true);
  const docs = (await query('SELECT count(*)::int AS n, coalesce(sum(size_bytes), 0)::bigint AS bytes FROM patient_documents WHERE removed_at IS NULL')).rows[0];
  res.json({
    database: { ok: true, latencyMs, version: db.v.split(' ').slice(0, 2).join(' ') },
    email: { mode: modes.email, ok: modes.email !== 'not configured' },
    sms: { mode: modes.sms, ok: channelOk(modes.sms) },
    whatsapp: { mode: modes.whatsapp, ok: channelOk(modes.whatsapp) },
    virusScan: await scannerStatus(),
    documents: { count: docs.n, bytes: Number(docs.bytes) },
    backups: backupStatus(),
    payments: { mode: 'Not connected', ok: null },
    messages24h: totals,
    recentFailures: failures.map(failureJson),
    activeAdminSessions: sessions,
  });
});

router.get('/support-access', async (_req, res) => {
  const { rows } = await query(
    `SELECT r.*, c.display_name AS clinic, a.name AS requested_by_name
       FROM support_access_requests r JOIN clinics c ON c.id = r.clinic_id LEFT JOIN admins a ON a.id = r.requested_by
      ORDER BY r.created_at DESC LIMIT 200`,
  );
  res.json({
    requests: rows.map((r) => ({
      id: r.id, clinicId: r.clinic_id, clinic: r.clinic, reason: r.reason, hours: r.hours, status: r.status === 'approved' && new Date(r.expires_at) <= new Date() ? 'expired' : r.status,
      requestedBy: r.requested_by_name, createdAt: r.created_at, approvedAt: r.approved_at, expiresAt: r.expires_at,
    })),
  });
});

export default router;
