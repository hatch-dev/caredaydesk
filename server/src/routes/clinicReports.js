// Reports API of the clinic app (A01), mounted at /api/clinic/:slug after sign-in. reports.view: all, or own only.
import { Router } from 'express';
import { homeStats, reports } from '../services/reports.js';
import { myDashboard } from '../services/myDashboard.js';

const router = Router({ mergeParams: true });

router.get('/reports', async (req, res) => {
  res.json(await reports(req.clinic, req.clinicUser, req.query));
});

// The clinic home's charts (reports.view, like Reports).
router.get('/home/stats', async (req, res) => {
  res.json(await homeStats(req.clinic, req.clinicUser));
});

// The Dashboard of staff without the clinic-wide one: figures for their own job (any signed-in staff member).
router.get('/home/mine', async (req, res) => {
  res.json(await myDashboard(req.clinic, req.clinicUser));
});

export default router;
