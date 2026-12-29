// Staff & roles API of the clinic app, at /api/clinic/:slug/staff. Roles with "Clinic setup, staff and roles" only.
import { Router } from 'express';
import { HttpError, clientIp } from '../lib/http.js';
import { isUuid } from '../services/overview.js';
import { requireStaffRole } from '../middleware/clinicAuth.js';
import { createRole, deleteRole, listRoles, resetRole, roleDetail, updateRole } from '../services/roles.js';
import { query } from '../db.js';
import { saveSchedule } from '../services/clinicWorkspace.js';
import { handleUpcoming, outsideHoursFor, upcomingFor } from '../services/affected.js';
import { upload } from './drafts.js';
import { forInvite, hired } from '../services/hr/hiring.js';
import { loadBookingData, timesOn } from '../services/availability.js';
import {
  addLeave, cancelInvite, changeRole, checkDetails, deactivate, deleteLeave, hoursPage, inviteForm, inviteLink, handOverTask, inviteStaff, listStaff, reactivate,
  removePhoto, resendInvite, seatUsage, sendPasswordReset, setAttendanceCounted, setPhoto, signOutEverywhere, staffDetail, staffTasks, transferCandidates, transferOwnership, updateAssists,
  updateLeave, updateProfile,
} from '../services/staff.js';

const router = Router({ mergeParams: true });
// A practitioner keeps their own working hours and leave (A03.5a) without Staff & roles; everything else needs it.
const OWN_SCHEDULE = /^\/([0-9a-f-]{36})\/(hours|leave|slots)(\/|$)/i;
// HR invites staff and looks after their access; whoever plans shifts looks after working hours and leave. Neither
// touches roles, passwords or booking profiles. (Each service still leaves those who manage the clinic to the owner.)
const HR_STAFF = /^\/(invite-form|check|)$|^\/[0-9a-f-]{36}(\/(upcoming|tasks|deactivate|reactivate|invite|invite-link|photo|attendance)(\/|$)|$)/i;
const hrMay = (req) => {
  const p = req.clinicUser?.permissions ?? {};
  if (req.clinic.settings?.modules?.hr === false) return false;
  return (p['hr.people'] === 'manage' && HR_STAFF.test(req.path.replace(/\/$/, '') || '/')) || (p['hr.shifts'] === true && OWN_SCHEDULE.test(req.path));
};
const notSuspended = (req) => {
  if (req.method !== 'GET' && req.clinic.status === 'suspended') throw new HttpError(403, 'SUSPENDED', 'This workspace is suspended. Contact CareDayDesk support.');
};
router.use((req, res, next) => {
  if (!req.clinicUser?.canManageStaff && hrMay(req)) { notSuspended(req); return next(); }
  const own = OWN_SCHEDULE.exec(req.path);
  if (!own || !req.clinicUser?.isPractitioner || own[1].toLowerCase() !== req.clinicUser.id) return requireStaffRole(req, res, next);
  notSuspended(req);
  next();
});
const uuidParam = (_req, _res, next, id) => {
  if (!isUuid(id)) throw new HttpError(404, 'NOT_FOUND', "That person isn't on this clinic's staff.");
  next();
};
router.param('id', uuidParam);
router.param('leaveId', uuidParam);

// Re-read the clinic for each request: another staff member may have changed its hours or specialties.
const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = async (req) => ({ clinic: await fresh(req), user: req.clinicUser, ip: clientIp(req) });

router.get('/', async (req, res) => {
  const { roles } = await listRoles(req.clinic, req.clinicUser);
  res.json({ staff: await listStaff(req.clinic.id), seats: await seatUsage(req.clinic.id), roles: roles.map((r) => ({ key: r.key, label: r.name })) });
});

// ---------------------------------------------------------------- roles & permissions
router.param('key', (_req, _res, next, key) => {
  if (!/^[a-z0-9_]{2,40}$/.test(key)) throw new HttpError(404, 'NOT_FOUND', 'That role doesn’t exist. It may have been deleted.');
  next();
});
router.get('/roles', async (req, res) => {
  res.json(await listRoles(req.clinic, req.clinicUser));
});
router.post('/roles', async (req, res) => {
  res.status(201).json(await createRole(await ctx(req), req.body));
});
router.get('/roles/:key', async (req, res) => {
  res.json(await roleDetail(req.clinic, req.params.key, req.clinicUser));
});
router.put('/roles/:key', async (req, res) => {
  res.json(await updateRole(await ctx(req), req.params.key, req.body));
});
router.post('/roles/:key/reset', async (req, res) => {
  res.json(await resetRole(await ctx(req), req.params.key));
});
router.delete('/roles/:key', async (req, res) => {
  res.json(await deleteRole(await ctx(req), req.params.key));
});

// ---------------------------------------------------------------- invite
router.get('/invite-form', async (req, res) => {
  res.json(await inviteForm(await fresh(req), req.clinicUser));
});
/** Step 1 of the invite on its own, so the form can say what's wrong before step 2. */
router.post('/check', async (req, res) => {
  await checkDetails(await fresh(req), req.body, req.clinicUser);
  res.json({ ok: true });
});
// `candidate`: hired from the HR portal's recruitment; what is known about them follows onto their record.
router.post('/', async (req, res) => {
  const c = await ctx(req);
  const from = req.body?.candidate ? (await forInvite(c, req.body.candidate)).candidate.id : null;
  const made = await inviteStaff(c, req.body);
  if (from) await hired(c, from, made.staff.id);
  res.status(201).json(made);
});

// ---------------------------------------------------------------- transfer ownership (A03.11), owner only
router.get('/transfer-ownership', async (req, res) => {
  res.json(await transferCandidates(req.clinic, req.clinicUser));
});
router.post('/transfer-ownership', async (req, res) => {
  res.json(await transferOwnership(await ctx(req), req.body));
});

// ---------------------------------------------------------------- one person
router.get('/:id', async (req, res) => {
  res.json(await staffDetail(await fresh(req), req.params.id, req.clinicUser));
});
router.put('/:id/role', async (req, res) => {
  res.json(await changeRole(await ctx(req), req.params.id, req.body));
});
router.put('/:id/profile', async (req, res) => {
  res.json(await updateProfile(await ctx(req), req.params.id, req.body));
});
router.put('/:id/assists', async (req, res) => {
  res.json(await updateAssists(await ctx(req), req.params.id, req.body));
});
router.put('/:id/attendance', async (req, res) => {
  res.json(await setAttendanceCounted(await ctx(req), req.params.id, req.body));
});
// Their upcoming appointments, to move to someone else or cancel before deactivating or a role change (A03.6, A03.7).
router.get('/:id/upcoming', async (req, res) => {
  res.json(await upcomingFor(await fresh(req), req.params.id));
});
router.post('/:id/upcoming/:apptId', async (req, res) => {
  res.json(await handleUpcoming(await ctx(req), req.params.id, req.params.apptId, req.body));
});
// Their open tasks, to give to someone else or cancel before deactivating.
router.get('/:id/tasks', async (req, res) => {
  res.json(await staffTasks(await ctx(req), req.params.id));
});
router.post('/:id/tasks/:taskId', async (req, res) => {
  res.json(await handOverTask(await ctx(req), req.params.id, req.params.taskId, req.body));
});
router.post('/:id/deactivate', async (req, res) => {
  res.json(await deactivate(await ctx(req), req.params.id, req.body));
});
router.post('/:id/reactivate', async (req, res) => {
  res.json(await reactivate(await ctx(req), req.params.id));
});
router.post('/:id/invite', async (req, res) => {
  res.json(await resendInvite(await ctx(req), req.params.id));
});
router.get('/:id/invite-link', async (req, res) => {
  res.json(await inviteLink(req.clinic, req.params.id, req.clinicUser));
});
router.delete('/:id/invite', async (req, res) => {
  res.json(await cancelInvite(await ctx(req), req.params.id));
});
router.post('/:id/password-reset', async (req, res) => {
  res.json(await sendPasswordReset(await ctx(req), req.params.id));
});
router.post('/:id/sign-out', async (req, res) => {
  res.json(await signOutEverywhere(await ctx(req), req.params.id));
});
router.post('/:id/photo', upload.single('photo'), async (req, res) => {
  res.json(await setPhoto(await ctx(req), req.params.id, req.file));
});
router.delete('/:id/photo', async (req, res) => {
  res.json(await removePhoto(await ctx(req), req.params.id));
});

// ---------------------------------------------------------------- working hours and leave
// Each answer lists the upcoming bookings now outside their hours, to move or keep (nothing is cancelled by itself).
const outside = async (req) => ({ outside: await outsideHoursFor(await fresh(req), req.clinicUser, { practitionerId: req.params.id }) });
router.get('/:id/hours', async (req, res) => {
  res.json({ ...(await hoursPage(await fresh(req), req.params.id)), ...(await outside(req)) });
});
// The booking engine's times for one service on one day (A03.5a preview): free ones, and those already booked.
router.get('/:id/slots', async (req, res) => {
  const clinic = await fresh(req);
  const { serviceId, date } = req.query;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date ?? ''))) throw new HttpError(422, 'VALIDATION', 'Choose a date');
  const service = isUuid(serviceId) ? (await query('SELECT * FROM clinic_services WHERE id = $1 AND clinic_id = $2 AND is_active', [serviceId, clinic.id])).rows[0] : null;
  if (!service) throw new HttpError(404, 'NOT_FOUND', 'That service isn’t offered.');
  const data = await loadBookingData(clinic, date, date, undefined, { desk: true });
  const r = timesOn(data, service, date, { practitionerId: req.params.id, notice: 0 });
  res.json({ date, closed: r.closed, holiday: r.holiday, times: r.times.map((t) => ({ time: t.time, free: t.free })) });
});
router.put('/:id/hours', async (req, res) => {
  const c = await ctx(req);
  res.json({ ...(await saveSchedule(c, req.params.id, req.body)), ...(await outside(req)) });
});
router.post('/:id/leave', async (req, res) => {
  res.status(201).json({ ...(await addLeave(await ctx(req), req.params.id, req.body)), ...(await outside(req)) });
});
router.put('/:id/leave/:leaveId', async (req, res) => {
  res.json({ ...(await updateLeave(await ctx(req), req.params.id, req.params.leaveId, req.body)), ...(await outside(req)) });
});
router.delete('/:id/leave/:leaveId', async (req, res) => {
  res.json({ ...(await deleteLeave(await ctx(req), req.params.id, req.params.leaveId)), ...(await outside(req)) });
});

export default router;
