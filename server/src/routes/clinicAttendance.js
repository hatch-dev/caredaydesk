// Staff attendance, mounted at /api/clinic/:slug after sign-in. Everyone has their own; who sees and corrects everyone's
// is decided in services/attendance.js.
import { Router } from 'express';
import { query } from '../db.js';
import { HttpError, clientIp } from '../lib/http.js';
import { requireSetupRole } from '../middleware/clinicAuth.js';
import { askCorrection, decideRequest, waitingRequests, withdrawRequest } from '../services/attendanceRequests.js';
import { calendar, exportCalendar } from '../services/attendanceCalendar.js';
import { checkIn, checkOut, correctDay, dayDetail, exportAttendance, myState, records, saveSettings, settingsJson, todayList } from '../services/attendance.js';

const router = Router({ mergeParams: true });
// Read again for each request: its hours and settings may just have changed.
router.use('/attendance', async (req, _res, next) => {
  if (req.method !== 'GET' && req.clinic.status === 'suspended') throw new HttpError(403, 'SUSPENDED', 'This workspace is suspended. Contact CareDayDesk support.');
  req.now = (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
  next();
});
const ctx = (req) => ({ clinic: req.now, user: req.clinicUser, ip: clientIp(req), device: req.get('user-agent') });

router.get('/attendance/me', async (req, res) => res.json(await myState(req.now, req.clinicUser)));
router.post('/attendance/check-in', async (req, res) => res.json(await checkIn(ctx(req))));
router.post('/attendance/check-out', async (req, res) => res.json(await checkOut(ctx(req))));
router.get('/attendance/today', async (req, res) => res.json(await todayList(req.now, req.clinicUser)));
router.get('/attendance/calendar', async (req, res) => res.json(await calendar(req.now, req.clinicUser, req.query)));
router.get('/attendance/calendar/export', async (req, res) => res.json(await exportCalendar(ctx(req), req.query)));
router.get('/attendance/records', async (req, res) => res.json(await records(req.now, req.clinicUser, req.query)));
// Taking the report out of the app is written in the audit log.
router.get('/attendance/export', async (req, res) => res.json(await exportAttendance(ctx(req), req.query)));
router.get('/attendance/requests', async (req, res) => res.json(await waitingRequests(req.now, req.clinicUser)));
router.post('/attendance/requests', async (req, res) => res.json(await askCorrection(ctx(req), req.body)));
router.post('/attendance/requests/:id/decide', async (req, res) => res.json(await decideRequest(ctx(req), req.params.id, req.body)));
router.post('/attendance/requests/:id/withdraw', async (req, res) => res.json(await withdrawRequest(ctx(req), req.params.id)));
router.get('/attendance/settings', requireSetupRole, async (req, res) => res.json(settingsJson(ctx(req))));
router.put('/attendance/settings', requireSetupRole, async (req, res) => res.json(await saveSettings(ctx(req), req.body)));
router.get('/attendance/people/:userId/days/:day', async (req, res) => res.json(await dayDetail(req.now, req.clinicUser, req.params.userId, req.params.day)));
router.put('/attendance/people/:userId/days/:day', async (req, res) => res.json(await correctDay(ctx(req), req.params.userId, req.params.day, req.body)));

export default router;
