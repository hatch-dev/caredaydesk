// Front desk lists, mounted at /api/clinic/:slug before clinicDesk.js: the Appointments page and its download, merging
// duplicate patients, and telling today's patients that a practitioner is running late. Each service checks the role.
import { Router } from 'express';
import { query } from '../db.js';
import { HttpError, clientIp } from '../lib/http.js';
import { exportAppointments, listAppointments } from '../services/appointmentsList.js';
import { isUuid } from '../services/overview.js';
import { mergePatients, mergePreview } from '../services/patientMerge.js';
import { runningLateForm, sendRunningLate } from '../services/runningLate.js';

const router = Router({ mergeParams: true });
router.param('patientId', (_req, _res, next, id) => {
  if (!isUuid(id)) throw new HttpError(404, 'NOT_FOUND', "That item doesn't exist.");
  next();
});

const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = async (req) => ({ clinic: await fresh(req), user: req.clinicUser, ip: clientIp(req) });

router.get('/appointments', async (req, res) => {
  res.json(await listAppointments(await fresh(req), req.clinicUser, req.query));
});
router.post('/appointments/export', async (req, res) => {
  res.json(await exportAppointments(await ctx(req), req.body ?? {}));
});

router.get('/patients/:patientId/merge', async (req, res) => {
  res.json(await mergePreview(await fresh(req), req.clinicUser, req.params.patientId, req.query.other));
});
router.post('/patients/:patientId/merge', async (req, res) => {
  res.json(await mergePatients(await ctx(req), req.params.patientId, req.body));
});

router.get('/running-late', async (req, res) => {
  res.json(await runningLateForm(await fresh(req), req.clinicUser));
});
router.post('/running-late', async (req, res) => {
  res.json(await sendRunningLate(await ctx(req), req.body));
});

export default router;
