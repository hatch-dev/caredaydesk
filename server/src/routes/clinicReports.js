// Reports API of the clinic app (A01), mounted at /api/clinic/:slug after sign-in. reports.view: all, or own only.
import { Router } from 'express';
import { query } from '../db.js';
import { homeStats, reports } from '../services/reports.js';
import { reportSection } from '../services/reportSections.js';
import { myDashboard } from '../services/myDashboard.js';

const router = Router({ mergeParams: true });

router.get('/reports', async (req, res) => {
  res.json(await reports(req.clinic, req.clinicUser, req.query));
});

// One more section of Reports, loaded when its tab is opened: tax, discounts, cancellations, patients, hours, waiting, booked.
router.get('/reports/sections/:section', async (req, res) => {
  const clinic = (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
  res.json(await reportSection(clinic, req.clinicUser, req.params.section, req.query));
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
