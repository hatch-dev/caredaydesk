// Messages API of the clinic app (A04), mounted at /api/clinic/:slug after sign-in. Managers change the automatic
// messages and their wording; they and the staff who reply to patient messages see the delivery log and send failed
// messages again.
import { Router } from 'express';
import { config } from '../config.js';
import { query } from '../db.js';
import { HttpError, clientIp } from '../lib/http.js';
import { requireSetupRole } from '../middleware/clinicAuth.js';
import { isUuid } from '../services/overview.js';
import {
  mayOpenMessages, messageLog, messagesPage, resendMessage, saveMessageSettings, saveTemplate, sendDueMessages,
} from '../services/messages.js';

const router = Router({ mergeParams: true });
const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = async (req) => ({ clinic: await fresh(req), user: req.clinicUser, ip: clientIp(req) });
const mayOpen = (req, _res, next) => {
  if (!mayOpenMessages(req.clinicUser)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include Messages.');
  next();
};

router.get('/messages', mayOpen, async (req, res) => {
  res.json(await messagesPage(await fresh(req), req.clinicUser));
});
router.put('/messages/settings', requireSetupRole, async (req, res) => {
  res.json(await saveMessageSettings(await ctx(req), req.body));
});
router.put('/messages/templates/:key', requireSetupRole, async (req, res) => {
  res.json(await saveTemplate(await ctx(req), req.params.key, req.body));
});
router.get('/messages/log', mayOpen, async (req, res) => {
  res.json(await messageLog(req.clinic, req.clinicUser, req.query));
});
router.post('/messages/log/:id/resend', mayOpen, async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that message.');
  res.json(await resendMessage(await ctx(req), req.params.id, req.body));
});
// Development only: send this clinic's due reminders now, instead of waiting for the scheduler (used by the tests).
router.post('/messages/run-due', mayOpen, async (req, res) => {
  if (config.isProd) throw new HttpError(404, 'NOT_FOUND', 'Unknown API route.');
  res.json(await sendDueMessages(await fresh(req)));
});

export default router;
