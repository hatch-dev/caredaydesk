// "Ask the clinic" and patient feedback in the clinic app, mounted at /api/clinic/:slug after sign-in. Who may do what
// is checked in the services (messages.reply; reports.view or the practitioner's own patients).
import { Router } from 'express';
import { query } from '../db.js';
import { clientIp } from '../lib/http.js';
import { answer, questionDone, questionList, questionThread, switchQuestions } from '../services/questions.js';
import { clinicFeedback } from '../services/visitDay.js';

const router = Router({ mergeParams: true });
const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = async (req) => ({ clinic: await fresh(req), user: req.clinicUser, ip: clientIp(req) });

router.get('/questions', async (req, res) => {
  res.json(await questionList(await fresh(req), req.clinicUser, req.query));
});
router.put('/questions/settings', async (req, res) => {
  res.json(await switchQuestions(await ctx(req), req.body));
});
router.get('/questions/:patientId', async (req, res) => {
  res.json(await questionThread(req.clinic, req.clinicUser, req.params.patientId));
});
router.post('/questions/:patientId', async (req, res) => {
  res.json(await answer(await ctx(req), req.params.patientId, req.body));
});
router.post('/questions/:patientId/done', async (req, res) => {
  res.json(await questionDone(await ctx(req), req.params.patientId));
});
router.get('/feedback', async (req, res) => {
  res.json(await clinicFeedback(req.clinic, req.clinicUser, req.query));
});

export default router;
