// Leave requests API of the clinic app, mounted at /api/clinic/:slug after sign-in: everyone applies for leave and
// sees their own; approvers decide; whoever approves leave sees everyone's and changes the types (services/leave.js).
import { Router } from 'express';
import { query } from '../db.js';
import { HttpError, clientIp } from '../lib/http.js';
import { isUuid } from '../services/overview.js';
import { applyForLeave, cancelLeave, decideLeave, leaveCalendar, leaveHistory, leavePage, saveLeaveSettings } from '../services/leave.js';

const router = Router({ mergeParams: true });
const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = async (req) => ({ clinic: await fresh(req), user: req.clinicUser, ip: clientIp(req) });

router.use('/leave', (req, _res, next) => {
  if (req.method !== 'GET' && req.clinic.status === 'suspended') {
    throw new HttpError(403, 'SUSPENDED', 'This workspace is suspended. Contact CareDayDesk support.');
  }
  next();
});
router.param('leaveId', (_req, _res, next, id) => {
  if (!isUuid(id)) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that leave request.');
  next();
});

router.get('/leave', async (req, res) => {
  res.json(await leavePage(await fresh(req), req.clinicUser));
});
router.get('/leave/calendar', async (req, res) => {
  res.json(await leaveCalendar(await fresh(req), req.clinicUser, req.query));
});
router.get('/leave/history', async (req, res) => {
  res.json(await leaveHistory(await fresh(req), req.clinicUser, req.query));
});
router.post('/leave', async (req, res) => {
  res.status(201).json(await applyForLeave(await ctx(req), req.body));
});
router.put('/leave/settings', async (req, res) => {
  res.json(await saveLeaveSettings(await ctx(req), req.body));
});
router.post('/leave/:leaveId/approve', async (req, res) => {
  res.json(await decideLeave(await ctx(req), req.params.leaveId, 'approved', req.body));
});
router.post('/leave/:leaveId/reject', async (req, res) => {
  res.json(await decideLeave(await ctx(req), req.params.leaveId, 'rejected', req.body));
});
router.post('/leave/:leaveId/cancel', async (req, res) => {
  res.json(await cancelLeave(await ctx(req), req.params.leaveId));
});

export default router;
