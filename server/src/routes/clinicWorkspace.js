// The clinic app's API (A01 home, A02 setup). Mounted at /api/clinic/:slug after loadClinic.
// Reading needs a signed-in member of this clinic; changing the setup needs the owner, a manager or a clinic admin.
import { Router } from 'express';
import { SPECIALTIES, describeSpecialties } from '../catalog.js';
import { clinicSignInUrl } from '../config.js';
import { WORLD_COUNTRIES } from '../worldCountries.js';
import { HttpError, clientIp } from '../lib/http.js';
import { isUuid } from '../services/overview.js';
import { idleMinutesOf, requireClinicUser, requireSetupRole } from '../middleware/clinicAuth.js';
import {
  addHoliday, deleteHoliday, listHolidays, logoUrl, profileJson, removeLogo, saveLogo, saveProfile, setBookingPublished, setupOverview, updateHoliday,
} from '../services/clinicSettings.js';
import { saveSpecialties } from '../services/clinicProfile.js';
import { UPLOADS_DIR, sniffLogo, upload } from './drafts.js';
import { regionFor } from '../services/region.js';
import { RULE_OPTIONS, rulesJson, saveBookingRules } from '../services/bookingRules.js';
import { saveSpecialBookings, specialBookings } from '../services/specialBookings.js';
import { clinicToday } from '../services/staff.js';
import { TIMINGS, addForm, deleteForm, getForm, listForms, updateForm } from '../services/clinicForms.js';
import { paymentSettings, savePaymentMethods, setOnlinePayments } from '../services/clinicPayments.js';
import { addTaxRate, deleteTaxRate, ensureTaxRates, saveTaxSettings, taxSettings, updateTaxRate } from '../services/taxInvoices.js';
import {
  DAYS, DAY_LABEL, ROOM_KINDS, addRoom, roomSuggestions, addService, deleteRoom, listPractitioners, listRooms, listServices,
  saveOpeningHours, saveSchedule, saveServices, setupChecklist, updateRoom, getService, serviceForm, updateService,
} from '../services/clinicWorkspace.js';
import { query } from '../db.js';
import { clinicalRecordsOn } from '../services/availability.js';
import { liveSupportRequest } from '../services/supportAccess.js';
import { outsideHoursFor, roomBookings } from '../services/affected.js';
import staffRoutes from './clinicStaff.js';
import deskListRoutes from './clinicDeskLists.js';
import deskRoutes from './clinicDesk.js';
import { deskSelfRegistration } from './selfRegistration.js';
import billingRoutes from './clinicBilling.js';
import messageRoutes from './clinicMessages.js';
import questionRoutes from './clinicQuestions.js';
import reportRoutes from './clinicReports.js';
import clinicalRoutes from './clinicClinical.js';
import auditRoutes from './clinicAudit.js';
import taskRoutes from './clinicTasks.js';
import leaveRoutes from './clinicLeave.js';
import portalRoutes from './clinicPortals.js';
import { moduleOn, MODULES } from '../lib/records.js';
import { saveModules } from '../services/modules.js';
import { approvalsWaiting } from '../services/expenses.js';
import { changeMyPassword, myProfile, saveMyMobile, signOutOthers } from '../services/myProfile.js';
import { waitingForMe } from '../services/leave.js';
import { dueSoonFor } from '../services/tasks.js';

const router = Router({ mergeParams: true });
const notFound = (_req, _res, next, id) => {
  if (!isUuid(id)) throw new HttpError(404, 'NOT_FOUND', "That item doesn't exist.");
  next();
};
router.param('id', notFound);
router.param('userId', notFound);

/** Public: what the sign-in and booking pages show (name, logo and how patients reach the clinic), nothing else. */
router.get('/info', (req, res) => {
  const c = req.clinic;
  res.json({
    clinic: {
      name: c.display_name, slug: c.slug, logoUrl: logoUrl(c), suspended: c.status === 'suspended', address: clinicSignInUrl(c.slug),
      phone: c.phone, email: c.email,
    },
  });
});

router.use(requireClinicUser);

// Re-read the clinic for each request: another staff member may have changed it.
const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = (req, clinic = req.clinic) => ({ clinic, user: req.clinicUser, ip: clientIp(req) });

/** Reference data the clinic app's forms need. */
router.get('/meta', async (req, res) => {
  const c = req.clinic;
  const region = await regionFor(c.country);
  res.json({
    worldCountries: WORLD_COUNTRIES,
    currency: region.currency,
    specialties: describeSpecialties(c.specialties).map((s) => ({ key: s.key, label: s.label, practitioner: s.practitioner })),
    roomKinds: ROOM_KINDS,
    days: DAYS.map((d) => ({ key: d, label: DAY_LABEL[d] })),
    timezone: c.timezone,
    country: c.country,
    clinicalRecords: clinicalRecordsOn(c),
    // The Lab, Pharmacy and Expenses parts of the workspace that are on.
    modules: Object.fromEntries(MODULES.map((m) => [m.key, moduleOn(c, m.key)])),
    idleMinutes: idleMinutesOf(c),
  });
});

// ---------------------------------------------------------------- My profile
const mine = (req) => ({ ...ctx(req), session: req.clinicSession });
router.get('/me', async (req, res) => res.json(await myProfile(mine(req))));
router.put('/me/mobile', async (req, res) => res.json(await saveMyMobile(mine(req), req.body)));
router.post('/me/password', async (req, res) => res.json(await changeMyPassword(mine(req), req.body)));
router.post('/me/sign-out-others', async (req, res) => res.json(await signOutOthers(mine(req))));

/**
 * The top bar's alerts: what needs doing, for the people who can do it. Setup steps left (setup roles) and expired
 * staff invites (staff managers), and tasks given to the person that are overdue or due today (everyone).
 */
router.get('/alerts', async (req, res) => {
  const c = await fresh(req);
  const u = req.clinicUser;
  const alerts = [];
  if (u.canManageSetup) {
    for (const item of (await setupChecklist(c)).items) {
      if (!item.done && !item.soon && item.path) alerts.push({ key: `setup:${item.key}`, title: item.label, detail: item.blocked ?? item.detail, path: item.path });
    }
  }
  if (u.role === 'owner') {
    const s = await liveSupportRequest(c.id);
    if (s?.status === 'requested') alerts.push({ key: 'support', title: 'CareDayDesk support asks to look at your setup', detail: `${s.reason} · for ${s.hours} hour${s.hours === 1 ? '' : 's'}`, path: 'audit#support' });
  }
  if (u.canManageStaff) {
    const { rows } = await query(
      `SELECT u.id, u.name FROM clinic_users u
         JOIN LATERAL (SELECT expires_at FROM clinic_invites WHERE clinic_user_id = u.id AND accepted_at IS NULL AND revoked_at IS NULL
                        ORDER BY created_at DESC LIMIT 1) i ON true
        WHERE u.clinic_id = $1 AND u.status = 'invited' AND i.expires_at < now() ORDER BY lower(u.name)`,
      [c.id],
    );
    for (const r of rows) alerts.push({ key: `invite:${r.id}`, title: `Invite to ${r.name} expired`, detail: 'Resend it so they can set up their account.', path: `staff/${r.id}` });
  }
  const leave = await waitingForMe(c, u);
  if (leave) {
    alerts.push({ key: 'leave:approve', title: `${leave} leave ${leave === 1 ? 'request' : 'requests'} to approve`, detail: 'See who else is off and the patients booked, then approve or turn it down.', path: 'leave' });
  }
  const spend = await approvalsWaiting(c, u);
  if (spend) alerts.push({ key: 'spend:approve', title: `${spend} expense${spend === 1 ? '' : 's'} or purchase order${spend === 1 ? '' : 's'} to approve`, detail: 'Check the bill or the order, then approve or turn it down.', path: 'approvals' });
  const tasks = await dueSoonFor(c, u);
  if (tasks.overdue || tasks.today) {
    const n = tasks.overdue + tasks.today;
    alerts.push({
      key: 'tasks:due',
      title: tasks.overdue ? `${tasks.overdue} overdue ${tasks.overdue === 1 ? 'task' : 'tasks'}` : `${n} ${n === 1 ? 'task' : 'tasks'} due today`,
      detail: tasks.overdue && tasks.today ? `And ${tasks.today} more due today.` : 'Given to you. Mark each one done when it’s finished.',
      path: 'tasks',
    });
  }
  res.json({ alerts });
});

router.use('/staff', staffRoutes);
router.use(deskListRoutes);
router.use(deskRoutes);
router.use(deskSelfRegistration);
router.use(billingRoutes);
router.use(messageRoutes);
router.use(questionRoutes);
router.use(reportRoutes);
router.use(clinicalRoutes);
router.use(auditRoutes);
router.use(taskRoutes);
router.use(leaveRoutes);
router.use(portalRoutes);

router.get('/home', async (req, res) => {
  const c = await fresh(req);
  res.json({
    user: req.clinicUser,
    clinic: { name: c.display_name, slug: c.slug, logoUrl: logoUrl(c), status: c.status, address: clinicSignInUrl(c.slug) },
    checklist: await setupChecklist(c),
  });
});

router.get('/setup', async (req, res) => {
  const c = await fresh(req);
  res.json({ checklist: await setupChecklist(c), overview: await setupOverview(c) });
});

// ---------------------------------------------------------------- A02.6 booking rules
router.get('/booking-rules', async (req, res) => {
  res.json({ rules: rulesJson(await fresh(req)), options: RULE_OPTIONS });
});
router.put('/booking-rules', requireSetupRole, async (req, res) => {
  res.json(await saveBookingRules(ctx(req, await fresh(req)), req.body));
});
// Emergency booking and "Others" (specialBookings.js).
router.get('/special-bookings', async (req, res) => {
  res.json(await specialBookings(await fresh(req)));
});
router.put('/special-bookings', requireSetupRole, async (req, res) => {
  res.json(await saveSpecialBookings(ctx(req, await fresh(req)), req.body));
});

// ---------------------------------------------------------------- modules: lab, pharmacy, expenses
router.get('/modules', requireSetupRole, async (req, res) => {
  const c = await fresh(req);
  res.json({ clinicalRecords: clinicalRecordsOn(c), modules: MODULES.map((m) => ({ ...m, on: c.settings?.modules?.[m.key] !== false, needsRecords: m.key !== 'expenses' })) });
});
router.put('/modules', requireSetupRole, async (req, res) => {
  res.json(await saveModules(ctx(req, await fresh(req)), req.body));
});

// ---------------------------------------------------------------- A02.7 tax & invoices
router.get('/tax', async (req, res) => {
  res.json(await taxSettings(await fresh(req)));
});
router.put('/tax', requireSetupRole, async (req, res) => {
  res.json(await saveTaxSettings(ctx(req, await fresh(req)), req.body));
});
router.post('/tax-rates', requireSetupRole, async (req, res) => {
  res.status(201).json(await addTaxRate(ctx(req, await fresh(req)), req.body));
});
router.put('/tax-rates/:id', requireSetupRole, async (req, res) => {
  res.json(await updateTaxRate(ctx(req, await fresh(req)), req.params.id, req.body));
});
router.delete('/tax-rates/:id', requireSetupRole, async (req, res) => {
  res.json(await deleteTaxRate(ctx(req, await fresh(req)), req.params.id));
});

// ---------------------------------------------------------------- A02.8 payments
router.get('/payments', async (req, res) => {
  res.json(paymentSettings(await fresh(req)));
});
router.put('/payments', requireSetupRole, async (req, res) => {
  res.json(await savePaymentMethods(ctx(req, await fresh(req)), req.body));
});
router.put('/payments/online', requireSetupRole, async (req, res) => {
  res.json(await setOnlinePayments(ctx(req, await fresh(req)), req.body?.connected === true));
});

// ---------------------------------------------------------------- A02.9 forms & consent
router.get('/forms', async (req, res) => {
  res.json({ forms: await listForms(req.clinic), timings: TIMINGS });
});
router.post('/forms', requireSetupRole, async (req, res) => {
  res.status(201).json(await addForm(ctx(req, await fresh(req)), req.body));
});
router.get('/forms/:id', async (req, res) => {
  res.json({ form: await getForm(req.clinic, req.params.id), timings: TIMINGS });
});
router.put('/forms/:id', requireSetupRole, async (req, res) => {
  res.json(await updateForm(ctx(req, await fresh(req)), req.params.id, req.body));
});
router.delete('/forms/:id', requireSetupRole, async (req, res) => {
  await deleteForm(ctx(req, await fresh(req)), req.params.id);
  res.json({ ok: true });
});

router.put('/setup/booking-page', requireSetupRole, async (req, res) => {
  res.json(await setBookingPublished(ctx(req, await fresh(req)), req.body?.live === true));
});

// ---------------------------------------------------------------- A02.1 clinic profile
router.get('/profile', async (req, res) => {
  res.json({ profile: await profileJson(await fresh(req)) });
});
router.put('/profile', requireSetupRole, async (req, res) => {
  const result = await saveProfile(ctx(req, await fresh(req)), req.body);
  res.json({ ...result, profile: await profileJson(await fresh(req)) });
});
router.get('/profile/specialties', async (req, res) => {
  const c = await fresh(req);
  res.json({
    specialties: c.specialties, primarySpecialty: c.primary_specialty ?? '', canChange: req.clinicUser.role === 'owner',
    options: describeSpecialties([...new Set([...SPECIALTIES.map((s) => s.key), ...c.specialties])]).map((s) => ({ value: s.key, label: s.label })),
  });
});
router.put('/profile/specialties', requireSetupRole, async (req, res) => {
  res.json(await saveSpecialties(ctx(req, await fresh(req)), req.body));
});
// Logo: PNG or SVG, up to 2 MB, as when the clinic was created.
router.post('/profile/logo', requireSetupRole, upload.single('logo'), async (req, res) => {
  res.json(await saveLogo(ctx(req, await fresh(req)), req.file, { uploadsDir: UPLOADS_DIR, sniffLogo }));
});
router.delete('/profile/logo', requireSetupRole, async (req, res) => {
  res.json(await removeLogo(ctx(req, await fresh(req)), { uploadsDir: UPLOADS_DIR }));
});

// ---------------------------------------------------------------- A02.2 hours and holidays
// Each answer lists the upcoming bookings that no longer fit (a new holiday, a shorter day, shorter opening hours), to
// move or keep: nothing is cancelled by itself.
const outside = async (req) => ({ outside: await outsideHoursFor(await fresh(req), req.clinicUser) });
router.get('/hours', async (req, res) => {
  const c = await fresh(req);
  res.json({ hours: c.opening_hours, timezone: c.timezone, holidays: await listHolidays(c), today: clinicToday(c), ...(await outside(req)) });
});
router.put('/hours', requireSetupRole, async (req, res) => {
  const result = await saveOpeningHours(ctx(req, await fresh(req)), req.body);
  res.json({ ...result, profile: await profileJson(await fresh(req)), ...(await outside(req)) });
});
router.post('/holidays', requireSetupRole, async (req, res) => {
  res.status(201).json({ ...(await addHoliday(ctx(req, await fresh(req)), req.body)), ...(await outside(req)) });
});
router.put('/holidays/:id', requireSetupRole, async (req, res) => {
  res.json({ ...(await updateHoliday(ctx(req, await fresh(req)), req.params.id, req.body)), ...(await outside(req)) });
});
router.delete('/holidays/:id', requireSetupRole, async (req, res) => {
  res.json({ ...(await deleteHoliday(ctx(req, await fresh(req)), req.params.id)), ...(await outside(req)) });
});

// ---------------------------------------------------------------- rooms
router.get('/rooms', async (req, res) => {
  const c = await fresh(req);
  const rooms = await listRooms(c.id);
  res.json({ rooms, suggestions: roomSuggestions(c, rooms) });
});
router.post('/rooms', requireSetupRole, async (req, res) => {
  res.status(201).json({ room: await addRoom(ctx(req), req.body) });
});
router.put('/rooms/:id', requireSetupRole, async (req, res) => {
  const room = await updateRoom(ctx(req), req.params.id, req.body);
  // Out of service: the bookings already made with it, to move (nothing is changed by itself).
  res.json({ room, outside: room.isActive ? [] : await roomBookings(req.clinic, room.id, room.outUntil) });
});
router.delete('/rooms/:id', requireSetupRole, async (req, res) => {
  const outside = isUuid(req.params.id) ? await roomBookings(req.clinic, req.params.id) : [];
  await deleteRoom(ctx(req), req.params.id);
  res.json({ ok: true, outside });
});

// ---------------------------------------------------------------- services and prices
router.get('/services', async (req, res) => {
  await ensureTaxRates(req.clinic);
  res.json({ services: await listServices(req.clinic.id) });
});
router.post('/services', requireSetupRole, async (req, res) => {
  res.status(201).json({ service: await addService(ctx(req, await fresh(req)), req.body) });
});
router.put('/services', requireSetupRole, async (req, res) => {
  const result = await saveServices(ctx(req), req.body);
  res.json({ ...result, services: await listServices(req.clinic.id) });
});
router.get('/service-form', async (req, res) => {
  res.json(await serviceForm(req.clinic));
});
router.get('/services/:id', async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, 'NOT_FOUND', "That service doesn't exist.");
  await ensureTaxRates(req.clinic);
  const service = await getService(req.clinic.id, req.params.id);
  res.json({ service, ...(await serviceForm(req.clinic, service)) });
});
router.put('/services/:id', requireSetupRole, async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, 'NOT_FOUND', "That service doesn't exist.");
  res.json(await updateService(ctx(req, await fresh(req)), req.params.id, req.body));
});

// ---------------------------------------------------------------- practitioner schedules
router.get('/schedules', async (req, res) => {
  const c = await fresh(req);
  res.json({ hours: c.opening_hours, practitioners: await listPractitioners(c.id), rooms: (await listRooms(c.id)).filter((r) => r.isActive) });
});
router.put('/schedules/:userId', requireSetupRole, async (req, res) => {
  const result = await saveSchedule(ctx(req, await fresh(req)), req.params.userId, req.body);
  res.json({ ...result, practitioners: await listPractitioners(req.clinic.id) });
});

export default router;
