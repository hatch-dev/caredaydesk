// Reports API of the clinic app (A01), mounted at /api/clinic/:slug after sign-in. reports.view: all, or own only.
import { Router } from 'express';
import { reports } from '../services/reports.js';

const router = Router({ mergeParams: true });

router.get('/reports', async (req, res) => {
  res.json(await reports(req.clinic, req.clinicUser, req.query));
});

export default router;
