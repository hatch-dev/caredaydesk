// S03 dashboard, S04 clinics list, S13 clinic detail and its actions.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { MODULE_BY_KEY } from '../catalog.js';
import { clinicBookingUrl, clinicSignInUrl, config, uploadUrl } from '../config.js';
import { decrypt } from '../lib/crypto.js';
import { query, tx } from '../db.js';
import { HttpError, clientIp, conflict, notFound, parse, validationError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { sendOwnerInvite } from '../services/invites.js';
import { getPlan } from '../services/clinicSetup.js';
import { SECTION_KEYS, practitionerKey, stateCodeOf, updateClinicSection } from '../services/clinicProfile.js';
import { UPLOADS_DIR, sniffLogo, upload } from './drafts.js';
import { discardDocument } from '../lib/documentStore.js';
import { dashboardCharts, isUuid, listClinics, listDrafts, platformStats, waitingSince } from '../services/overview.js';
import { setupChecklist } from '../services/clinicWorkspace.js';
import { changeOf, labelOf } from '../services/auditData.js';
import { platformTrail } from '../services/platformAudit.js';
import { liveSupportRequest, openSupport, requestSupport } from '../services/supportAccess.js';
import { CLINIC_SESSION_COOKIE, clinicCookieOptions } from '../middleware/clinicAuth.js';

const router = Router();

router.get('/dashboard', async (req, res) => {
  const [stats, clinics, drafts] = await Promise.all([platformStats(), listClinics(), listDrafts()]);
  // The clinics that wait the longest come first.
  const waiting = clinics.filter((c) => c.attention.length).sort((a, b) => waitingSince(a) - waitingSince(b));
  res.json({
    stats: { ...stats, needAttention: waiting.length }, recentClinics: clinics.slice(0, 5), drafts,
    charts: await dashboardCharts(clinics),
  });
});

router.get('/clinics', async (req, res) => {
  const [stats, clinics, drafts] = await Promise.all([platformStats(), listClinics(), listDrafts()]);
  res.json({ stats, clinics, drafts });
});

/** The platform's own audit log: admins and clinic workspaces, never what clinics do with their patients. */
router.get('/audit-log', async (req, res) => {
  res.json(await platformTrail(req.query));
});

async function loadClinic(id) {
  if (!isUuid(id)) throw notFound('This clinic');
  const c = (await query('SELECT * FROM clinics WHERE id = $1', [id])).rows[0];
  if (!c) throw notFound('This clinic');
  return c;
}

router.get('/clinics/:id', async (req, res) => {
  const c = await loadClinic(req.params.id);
  const [sub, modules, users, creator] = await Promise.all([
    query(`SELECT s.*, p.name AS plan_name, p.specialty_module_limit, p.min_practitioners, p.max_practitioners
             FROM clinic_subscriptions s JOIN plans p ON p.code = s.plan_code WHERE s.clinic_id = $1`, [c.id]),
    query('SELECT module_key FROM clinic_modules WHERE clinic_id = $1', [c.id]),
    query(
      `SELECT u.id, u.name, u.email, u.mobile, u.role, u.status, u.totp_enabled, u.is_practitioner, u.practitioner_type,
              u.is_billing_contact, u.activated_at, u.created_at,
              inv.created_at AS invite_sent_at, inv.expires_at AS invite_expires_at, inv.accepted_at AS invite_accepted_at,
              mail.status AS invite_email_status, sms.status AS invite_sms_status
         FROM clinic_users u
         LEFT JOIN LATERAL (SELECT * FROM clinic_invites i WHERE i.clinic_user_id = u.id AND i.revoked_at IS NULL
                             ORDER BY i.created_at DESC LIMIT 1) inv ON true
         -- How that invite went out: the email and SMS sent with it (message_log).
         LEFT JOIN LATERAL (SELECT m.status FROM message_log m
                             WHERE m.clinic_id = u.clinic_id AND m.template = 'clinic.invite' AND m.channel = 'email'
                               AND lower(m.recipient) = lower(u.email) AND m.created_at >= inv.created_at
                             ORDER BY m.created_at DESC LIMIT 1) mail ON true
         LEFT JOIN LATERAL (SELECT m.status FROM message_log m
                             WHERE m.clinic_id = u.clinic_id AND m.template = 'clinic.invite' AND m.channel = 'sms'
                               AND m.recipient = u.mobile AND m.created_at >= inv.created_at
                             ORDER BY m.created_at DESC LIMIT 1) sms ON true
        WHERE u.clinic_id = $1 ORDER BY (u.role = 'owner') DESC, u.created_at`,
      [c.id],
    ),
    query('SELECT name FROM admins WHERE id = $1', [c.created_by]),
  ]);
  // PA-19: what the clinic uses against its limits (messages this calendar month, in the clinic's time zone).
  const usage = (await query(
    `SELECT (SELECT coalesce(sum(size_bytes), 0) FROM patient_documents WHERE clinic_id = $1 AND removed_at IS NULL)::bigint AS storage,
            count(*) FILTER (WHERE channel = 'sms')::int AS sms, count(*) FILTER (WHERE channel = 'whatsapp')::int AS whatsapp
       FROM message_log WHERE clinic_id = $1 AND status <> 'failed'
        AND created_at >= date_trunc('month', now() AT TIME ZONE $2) AT TIME ZONE $2`,
    [c.id, c.timezone || 'UTC'],
  )).rows[0];
  const s = sub.rows[0];
  const owner = users.rows.find((u) => u.role === 'owner');
  const stateCode = await stateCodeOf(c);
  // The clinic's own setup checklist (A02), as its staff see it. Before the overview, which reads what it saves.
  const setup = await setupChecklist(c);
  const [overview] = await listClinics({ id: c.id });
  const seatsUsed = users.rows.filter((u) => u.is_practitioner && u.status !== 'disabled').length;
  res.json({
    clinic: {
      id: c.id, name: c.display_name, legalName: c.legal_name, slug: c.slug,
      registrationNo: c.registration_no, specialties: c.specialties, primarySpecialty: c.primary_specialty, phone: c.phone, email: c.email,
      address: { line: c.address_line, line2: c.address_line2, city: c.city, state: c.state, stateCode, postalCode: c.postal_code, country: c.address_country ?? c.country },
      logoUrl: c.logo_path ? uploadUrl(c.logo_path) : null,
      country: c.country, currency: c.currency, timezone: c.timezone, language: c.language, dateFormat: c.date_format,
      dataRegion: c.data_region, taxRegistered: c.tax_registered, taxId: c.tax_id, invoicePrefix: c.invoice_prefix,
      status: c.status, isPilot: c.is_pilot, migrationReviewRequested: c.migration_review_requested,
      createdAt: c.created_at, createdBy: creator.rows[0]?.name ?? null, suspendedAt: c.suspended_at,
      signInUrl: clinicSignInUrl(c.slug), bookingUrl: clinicBookingUrl(c.slug),
      bookingPagePublished: !!c.onboarding?.booking_published,
    },
    subscription: {
      planCode: s.plan_code, planName: s.plan_name, seats: s.practitioner_seats, seatsUsed, staffLoginsIncluded: s.staff_logins_included,
      billingCycle: s.billing_cycle, trialDays: s.trial_days, startDate: s.start_date, trialEndsAt: s.trial_ends_at,
      renewsAt: s.renews_at, firstChargeAt: s.trial_ends_at ?? s.start_date, discountCode: s.discount_code,
      specialtyModuleLimit: s.specialty_module_limit,
      limits: { storageGb: s.storage_gb, smsPerMonth: s.sms_per_month, whatsappPerMonth: s.whatsapp_per_month, staffLogins: s.staff_logins_included },
    },
    modules: modules.rows.map((m) => m.module_key),
    usage: {
      storageBytes: Number(usage.storage), sms: usage.sms, whatsapp: usage.whatsapp,
      staff: users.rows.filter((u) => u.status !== 'disabled').length,
    },
    support: await liveSupportRequest(c.id),
    setup,
    activity: overview.activity,
    attention: overview.attention,
    users: users.rows.map((u) => ({
      id: u.id, name: u.name, email: u.email, mobile: u.mobile, role: u.role, status: u.status, twoFactor: u.totp_enabled,
      isPractitioner: u.is_practitioner, practitionerType: u.practitioner_type, practitionerKey: practitionerKey(u.practitioner_type),
      isBillingContact: u.is_billing_contact,
      activatedAt: u.activated_at,
      invite: {
        sentAt: u.invite_sent_at, expiresAt: u.invite_expires_at, acceptedAt: u.invite_accepted_at,
        delivery: { email: u.invite_email_status, sms: u.invite_sms_status },
      },
    })),
  });
});

/** The workspace, its staff accounts and what the platform did. Never patients, visits, bills or messages. */
router.get('/clinics/:id/activity', async (req, res) => {
  const c = await loadClinic(req.params.id);
  const { rows } = await query(
    `SELECT l.id, l.action, l.actor_type, l.meta, l.created_at, l.ip,
            COALESCE(a.name, u.name) AS actor_name
       FROM audit_log l
       LEFT JOIN admins a ON l.actor_type = 'admin' AND a.id = l.actor_id
       LEFT JOIN clinic_users u ON l.actor_type = 'clinic_user' AND u.id = l.actor_id
      WHERE l.clinic_id = $1 AND (l.actor_type = 'admin' OR l.action ~ '^(clinic|clinic_auth|staff|role|support_access)[.]')
        AND l.action <> 'clinic.activity_viewed'
      ORDER BY l.created_at DESC LIMIT 200`,
    [c.id],
  );
  // The clinic sees in its audit log that the platform looked (once an hour is enough).
  const seen = await query(
    `SELECT 1 FROM audit_log WHERE clinic_id = $1 AND actor_id = $2 AND action = 'clinic.activity_viewed' AND created_at > now() - interval '1 hour' LIMIT 1`,
    [c.id, req.admin.id],
  );
  if (!seen.rowCount) await audit({ actorId: req.admin.id, action: 'clinic.activity_viewed', clinicId: c.id, targetType: 'clinic', targetId: c.id, ip: clientIp(req) });
  res.json({
    entries: rows.map((r) => ({
      id: r.id, action: r.action, label: labelOf(r), actorType: r.actor_type, actor: r.actor_name, at: r.created_at,
      // Whose account it was, for staff entries that name them.
      details: [r.action.startsWith('staff.') && typeof r.meta?.name === 'string' ? r.meta.name : null, changeOf(r, c.currency || 'INR')].filter(Boolean).join(' · '),
    })),
  });
});

// ---------------------------------------------------------------- edit what was set at creation
// One section at a time (identity, contact, region, owner), with the wizard's rules. See services/clinicProfile.js.
router.put('/clinics/:id/profile/:section', async (req, res) => {
  if (!SECTION_KEYS.includes(req.params.section)) throw notFound('That section');
  const c = await loadClinic(req.params.id);
  res.json({ ok: true, ...(await updateClinicSection(c, req.params.section, req.body ?? {}, req.admin, { ip: clientIp(req) })) });
});

// Logo: PNG or SVG, up to 2 MB, as in the wizard.
router.post('/clinics/:id/logo', upload.single('logo'), async (req, res) => {
  const c = await loadClinic(req.params.id);
  if (!req.file) throw new HttpError(400, 'NO_FILE', 'Choose a PNG or SVG file.');
  const ext = sniffLogo(req.file.buffer);
  if (!ext) throw new HttpError(400, 'BAD_FILE_TYPE', 'The logo must be a PNG or SVG file.');
  const rel = `logos/${crypto.randomUUID()}.${ext}`;
  fs.mkdirSync(path.join(UPLOADS_DIR, 'logos'), { recursive: true });
  fs.writeFileSync(path.join(UPLOADS_DIR, rel), req.file.buffer);
  await tx(async (t) => {
    await t.query('UPDATE clinics SET logo_path = $2 WHERE id = $1', [c.id, rel]);
    await audit({ actorId: req.admin.id, action: 'clinic.updated', clinicId: c.id, targetType: 'clinic', targetId: c.id, meta: { section: 'Clinic identity', changed: c.logo_path ? 'logo replaced' : 'logo added' }, ip: clientIp(req) }, t);
  });
  if (c.logo_path) fs.rm(path.join(UPLOADS_DIR, c.logo_path), { force: true }, () => {});
  res.json({ logoUrl: uploadUrl(rel) });
});

router.delete('/clinics/:id/logo', async (req, res) => {
  const c = await loadClinic(req.params.id);
  if (!c.logo_path) return res.json({ logoUrl: null });
  await tx(async (t) => {
    await t.query('UPDATE clinics SET logo_path = NULL WHERE id = $1', [c.id]);
    await audit({ actorId: req.admin.id, action: 'clinic.updated', clinicId: c.id, targetType: 'clinic', targetId: c.id, meta: { section: 'Clinic identity', changed: 'logo removed' }, ip: clientIp(req) }, t);
  });
  fs.rm(path.join(UPLOADS_DIR, c.logo_path), { force: true }, () => {});
  res.json({ logoUrl: null });
});

// ---------------------------------------------------------------- actions
// PA-21: the owner's current invite link, to pass on without sending a new one (earlier links keep working).
router.get('/clinics/:id/invite-link', async (req, res) => {
  const c = await loadClinic(req.params.id);
  const owner = (await query(`SELECT id, status FROM clinic_users WHERE clinic_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1`, [c.id])).rows[0];
  if (!owner) throw notFound('The clinic owner');
  if (owner.status === 'active') throw conflict('The owner has already set up their account.');
  const inv = (await query(
    `SELECT token_enc, expires_at FROM clinic_invites WHERE clinic_user_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    [owner.id],
  )).rows[0];
  if (!inv?.token_enc || new Date(inv.expires_at) < new Date()) throw conflict('There is no open invite to copy. Resend it to make a new link.');
  res.json({ link: `${config.clinicAppUrl}/invite/${decrypt(inv.token_enc)}`, expiresAt: inv.expires_at });
});

router.post('/clinics/:id/resend-invite', async (req, res) => {
  const c = await loadClinic(req.params.id);
  if (c.status === 'suspended') throw conflict('Reactivate the clinic before sending invites.');
  const owner = (await query(`SELECT id, status FROM clinic_users WHERE clinic_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1`, [c.id])).rows[0];
  if (!owner) throw notFound('The clinic owner');
  if (owner.status === 'active') throw conflict('The owner has already set up their account.');
  res.json({ invite: await sendOwnerInvite(owner.id, req.admin, { ip: clientIp(req) }) });
});

router.post('/clinics/:id/extend-trial', async (req, res) => {
  const { days } = parse(z.object({ days: z.coerce.number().int().min(1, 'At least 1 day').max(30, 'At most 30 days at a time') }), req.body);
  const c = await loadClinic(req.params.id);
  if (c.status !== 'trial') throw conflict('Only clinics on trial can have their trial extended.');
  const { rows } = await query(
    `UPDATE clinic_subscriptions
        SET trial_ends_at = GREATEST(trial_ends_at, current_date) + $2::int,
            renews_at = GREATEST(trial_ends_at, current_date) + $2::int,
            trial_days = trial_days + $2::int
      WHERE clinic_id = $1 RETURNING trial_ends_at`,
    [c.id, days],
  );
  await audit({ actorId: req.admin.id, action: 'clinic.trial_extended', clinicId: c.id, targetType: 'clinic', targetId: c.id, meta: { days, trialEndsAt: rows[0].trial_ends_at }, ip: clientIp(req) });
  res.json({ trialEndsAt: rows[0].trial_ends_at });
});

router.post('/clinics/:id/change-plan', async (req, res) => {
  const body = parse(
    z.object({
      planCode: z.string(),
      seats: z.coerce.number({ message: 'Enter a number' }).int().min(1).max(1000),
      billingCycle: z.enum(['monthly', 'yearly']),
    }),
    req.body,
  );
  const c = await loadClinic(req.params.id);
  const plan = await getPlan(body.planCode);
  if (!plan) throw new HttpError(422, 'VALIDATION', 'Choose a plan', { fields: { planCode: 'Choose a plan' } });
  // A clinic can stay on a plan that is no longer offered, but can't move to one.
  const current = (await query('SELECT plan_code FROM clinic_subscriptions WHERE clinic_id = $1', [c.id])).rows[0]?.plan_code;
  if (!plan.available && plan.code !== current) {
    throw new HttpError(422, 'VALIDATION', 'Choose a plan', { fields: { planCode: `The ${plan.name} plan is no longer offered` } });
  }
  const fields = {};
  if (body.seats < plan.min_practitioners || (plan.max_practitioners != null && body.seats > plan.max_practitioners)) {
    const { min_practitioners: min, max_practitioners: max } = plan;
    const range = max == null ? `${min}+` : min === max ? `exactly ${min}` : `${min} to ${max}`;
    fields.seats = `The ${plan.name} plan allows ${range} seat${max === 1 ? '' : 's'}`;
  }
  const used = (await query(`SELECT count(*)::int AS n FROM clinic_users WHERE clinic_id = $1 AND is_practitioner AND status <> 'disabled'`, [c.id])).rows[0].n;
  if (body.seats < used) fields.seats = `${used} practitioners already use seats; remove some in the clinic first`;
  const specialty = (await query('SELECT module_key FROM clinic_modules WHERE clinic_id = $1', [c.id])).rows.filter(
    (m) => MODULE_BY_KEY[m.module_key]?.group === 'specialty',
  ).length;
  if (plan.specialty_module_limit != null && specialty > plan.specialty_module_limit) {
    fields.planCode = `The clinic has ${specialty} specialty modules; ${plan.name} allows ${plan.specialty_module_limit}. Switch some off first.`;
  }
  if (Object.keys(fields).length) throw new HttpError(422, 'VALIDATION', 'Check the highlighted fields.', { fields });
  await query(
    `UPDATE clinic_subscriptions SET plan_code = $2, practitioner_seats = $3, billing_cycle = $4, staff_logins_included = $5 WHERE clinic_id = $1`,
    [c.id, plan.code, body.seats, body.billingCycle, plan.staff_logins_included],
  );
  await audit({ actorId: req.admin.id, action: 'clinic.plan_changed', clinicId: c.id, targetType: 'clinic', targetId: c.id, meta: body, ip: clientIp(req) });
  res.json({ ok: true });
});

/** PA-20: the platform limits of one clinic, changed from its plan's defaults. Staff logins (besides practitioners) are kept when left out. */
router.put('/clinics/:id/limits', async (req, res) => {
  const n = (max) => z.coerce.number({ message: 'Enter a number' }).int('Enter a whole number').min(0, 'Enter 0 or more').max(max, `At most ${max}`);
  const body = parse(z.object({ storageGb: n(10000), smsPerMonth: n(1000000), whatsappPerMonth: n(1000000), staffLogins: n(1000).optional() }), req.body);
  const c = await loadClinic(req.params.id);
  const before = (await query('SELECT storage_gb, sms_per_month, whatsapp_per_month, staff_logins_included FROM clinic_subscriptions WHERE clinic_id = $1', [c.id])).rows[0];
  const changed = [
    ['Storage', before.storage_gb, body.storageGb, ' GB'], ['SMS a month', before.sms_per_month, body.smsPerMonth, ''], ['WhatsApp a month', before.whatsapp_per_month, body.whatsappPerMonth, ''],
    ['Staff logins', before.staff_logins_included, body.staffLogins ?? before.staff_logins_included, ''],
  ].filter(([, a, b]) => Number(a) !== b).map(([l, a, b, u]) => `${l}: ${a}${u} → ${b}${u}`);
  await tx(async (t) => {
    await t.query(
      'UPDATE clinic_subscriptions SET storage_gb = $2, sms_per_month = $3, whatsapp_per_month = $4, staff_logins_included = COALESCE($5, staff_logins_included) WHERE clinic_id = $1',
      [c.id, body.storageGb, body.smsPerMonth, body.whatsappPerMonth, body.staffLogins ?? null],
    );
    if (changed.length) await audit({ actorId: req.admin.id, action: 'clinic.modules_changed', clinicId: c.id, targetType: 'clinic', targetId: c.id, meta: { limits: changed }, ip: clientIp(req) }, t);
  });
  res.json({ ok: true, changed });
});

// ---------------------------------------------------------------- support access (services/supportAccess.js)
router.post('/clinics/:id/support-access', async (req, res) => {
  res.status(201).json(await requestSupport({ clinic: await loadClinic(req.params.id), admin: req.admin, ip: clientIp(req) }, req.body));
});
router.post('/clinics/:id/support-access/open', async (req, res) => {
  const c = await loadClinic(req.params.id);
  const token = await openSupport({ clinic: c, admin: req.admin, ip: clientIp(req), userAgent: req.get('user-agent')?.slice(0, 300) ?? null });
  res.cookie(CLINIC_SESSION_COOKIE, token, clinicCookieOptions());
  res.json({ url: clinicSignInUrl(c.slug) });
});

router.post('/clinics/:id/suspend', async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(5, 'Give a short reason (shown in the activity log)').max(500) }), req.body);
  const c = await loadClinic(req.params.id);
  if (c.status === 'suspended') throw conflict('This clinic is already suspended.');
  await tx(async (t) => {
    await t.query(`UPDATE clinics SET status = 'suspended', status_before_suspension = status, suspended_at = now() WHERE id = $1 AND status <> 'suspended'`, [c.id]);
    // Everyone on its staff is signed out at once; nothing is deleted.
    await t.query('DELETE FROM clinic_sessions WHERE clinic_user_id IN (SELECT id FROM clinic_users WHERE clinic_id = $1)', [c.id]);
    await audit({ actorId: req.admin.id, action: 'clinic.suspended', clinicId: c.id, targetType: 'clinic', targetId: c.id, meta: { reason }, ip: clientIp(req) }, t);
  });
  res.json({ ok: true });
});

router.post('/clinics/:id/reactivate', async (req, res) => {
  const c = await loadClinic(req.params.id);
  if (c.status !== 'suspended') throw conflict('This clinic is not suspended.');
  await tx(async (t) => {
    await t.query(
      `UPDATE clinics SET status = COALESCE(status_before_suspension, 'active'), status_before_suspension = NULL, suspended_at = NULL WHERE id = $1`,
      [c.id],
    );
    await audit({ actorId: req.admin.id, action: 'clinic.reactivated', clinicId: c.id, targetType: 'clinic', targetId: c.id, ip: clientIp(req) }, t);
  });
  res.json({ ok: true });
});

// Permanently delete a clinic and everything in it. Super-admins only, and the workspace name must be typed to confirm.
// Its users, subscription, modules, services, roles, templates, forms, invites and patient documents (rows and the
// encrypted files) go with it (ON DELETE CASCADE);
// the audit trail is kept (clinic_id becomes NULL) and gains a "clinic.deleted" entry naming the clinic.
router.delete('/clinics/:id', async (req, res) => {
  if (req.admin.role !== 'super_admin') throw new HttpError(403, 'FORBIDDEN', 'Only super-admins can delete a clinic.');
  const { confirmSlug } = parse(z.object({ confirmSlug: z.string({ message: 'Type the workspace name to confirm' }).trim().toLowerCase() }), req.body ?? {});
  const c = await loadClinic(req.params.id);
  if (confirmSlug !== c.slug) throw validationError({ confirmSlug: `Type ${c.slug} to confirm` });
  let files = [];
  let photos = [];
  await tx(async (t) => {
    // Patient documents, files on tasks and bills on expenses (encrypted), and the photos of the staff.
    files = (await t.query(
      `SELECT storage_key FROM patient_documents WHERE clinic_id = $1 UNION ALL SELECT storage_key FROM clinic_task_files WHERE clinic_id = $1
       UNION ALL SELECT file->>'storageKey' FROM expenses WHERE clinic_id = $1 AND file IS NOT NULL`,
      [c.id],
    )).rows.map((r) => r.storage_key);
    photos = (await t.query('SELECT photo_path FROM clinic_users WHERE clinic_id = $1 AND photo_path IS NOT NULL', [c.id])).rows.map((r) => r.photo_path);
    await audit(
      { actorId: req.admin.id, action: 'clinic.deleted', targetType: 'clinic', targetId: c.id, meta: { name: c.display_name, slug: c.slug }, ip: clientIp(req) },
      t,
    );
    await t.query('DELETE FROM clinic_drafts WHERE clinic_id = $1', [c.id]);
    await t.query('DELETE FROM clinics WHERE id = $1', [c.id]);
  });
  if (c.logo_path) fs.rm(path.join(UPLOADS_DIR, c.logo_path), { force: true }, () => {});
  for (const p of photos) fs.rm(path.join(UPLOADS_DIR, p), { force: true }, () => {});
  files.forEach(discardDocument);
  res.json({ ok: true, name: c.display_name });
});

export default router;
