// The person's in-app notifications, mounted at /api/clinic/:slug after sign-in: the list, what they want to hear
// about, and the stream that tells their open screens when it changes.
import { Router } from 'express';
import { markRead, notificationPage, notificationSettings, notificationsFor, saveNotificationSettings } from '../services/notifications.js';
import { openStream } from '../services/live.js';
import { loadClinicSession } from '../middleware/clinicAuth.js';

const router = Router({ mergeParams: true });

router.get('/notifications', async (req, res) => res.json(await notificationsFor(req.clinic, req.clinicUser)));
router.get('/notifications/all', async (req, res) => res.json(await notificationPage(req.clinic, req.clinicUser, req.query)));
router.get('/notifications/settings', async (req, res) => res.json(await notificationSettings(req.clinic, req.clinicUser)));
router.put('/notifications/settings', async (req, res) => res.json(await saveNotificationSettings(req.clinic, req.clinicUser, req.body)));
// Stays open: tells this person's screens when their list changes. It isn't activity, so it keeps nobody signed in.
router.get('/notifications/stream', (req, res) => openStream(req, res, `staff:${req.clinicUser.id}`, async () => {
  const s = await loadClinicSession(req);
  return !!s && !s.expired && s.stage === 'active' && s.clinic_user_id === req.clinicUser.id;
}));
router.post('/notifications/read', async (req, res) => res.json(await markRead(req.clinic, req.clinicUser, req.body)));

export default router;
