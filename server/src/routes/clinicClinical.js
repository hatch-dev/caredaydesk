// The Clinical section's list pages, mounted at /api/clinic/:slug after sign-in: My visits (practitioners) and
// Treatment plans (clinical.write; clinical.view all or own).
import { Router } from 'express';
import { myVisits, treatmentPlans } from '../services/clinical.js';

const router = Router({ mergeParams: true });

router.get('/my-visits', async (req, res) => {
  res.json(await myVisits(req.clinic, req.clinicUser, req.query));
});
router.get('/treatment-plans', async (req, res) => {
  res.json(await treatmentPlans(req.clinic, req.clinicUser, req.query));
});

export default router;
