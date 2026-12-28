// The Clinical section's list pages, mounted at /api/clinic/:slug after sign-in: My visits (practitioners) and
// Treatment plans (clinical.write; clinical.view all or own).
import { Router } from 'express';
import { clientIp } from '../lib/http.js';
import { myVisits, treatmentPlans } from '../services/clinical.js';
import { listLetters, shareLetter, withdrawLetter, writeLetter } from '../services/letters.js';
import { prescribingHelp, removeRxSet, saveRxSet } from '../services/prescribing.js';
import { queueScreenLink } from '../services/queueScreen.js';

const router = Router({ mergeParams: true });

router.get('/my-visits', async (req, res) => {
  res.json(await myVisits(req.clinic, req.clinicUser, req.query));
});
router.get('/treatment-plans', async (req, res) => {
  res.json(await treatmentPlans(req.clinic, req.clinicUser, req.query));
});

const ctx = (req) => ({ clinic: req.clinic, user: req.clinicUser, ip: clientIp(req) });

// ---------------------------------------------------------------- prescribing help and saved sets
router.get('/prescribing', async (req, res) => {
  res.json(await prescribingHelp(req.clinic, req.clinicUser));
});
router.post('/prescribing/sets', async (req, res) => {
  res.status(201).json(await saveRxSet(ctx(req), req.body));
});
router.delete('/prescribing/sets/:setId', async (req, res) => {
  res.json(await removeRxSet(ctx(req), req.params.setId));
});

// ---------------------------------------------------------------- letters on a patient's record
router.get('/patients/:patientId/letters', async (req, res) => {
  res.json(await listLetters(req.clinic, req.clinicUser, req.params.patientId));
});
router.post('/patients/:patientId/letters', async (req, res) => {
  res.status(201).json(await writeLetter(ctx(req), req.params.patientId, req.body));
});
router.post('/patients/:patientId/letters/:letterId/share', async (req, res) => {
  res.json(await shareLetter(ctx(req), req.params.patientId, req.params.letterId, req.body));
});
router.post('/patients/:patientId/letters/:letterId/withdraw', async (req, res) => {
  res.json(await withdrawLetter(ctx(req), req.params.patientId, req.params.letterId));
});

// The waiting-room screen's secret link (the screen itself is public: portal.js).
router.post('/queue-screen', async (req, res) => {
  res.json(await queueScreenLink(ctx(req), req.body));
});

export default router;
