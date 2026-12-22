// Teams and tasks API of the clinic app, mounted at /api/clinic/:slug after sign-in. Everyone sees and completes the
// tasks given to them; giving tasks and keeping a team needs the role's "Give tasks" permission (services/tasks.js).
import { Router } from 'express';
import { query } from '../db.js';
import { HttpError, clientIp } from '../lib/http.js';
import { isUuid } from '../services/overview.js';
import { cancelTask, completeTask, createTasks, listTasks, reopenTask, saveTeam, teamPage, updateTask } from '../services/tasks.js';

const router = Router({ mergeParams: true });
const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = async (req) => ({ clinic: await fresh(req), user: req.clinicUser, ip: clientIp(req) });

router.use('/tasks', (req, _res, next) => {
  if (req.method !== 'GET' && req.clinic.status === 'suspended') {
    throw new HttpError(403, 'SUSPENDED', 'This workspace is suspended and read-only. Contact CareDayDesk support.');
  }
  next();
});
router.param('taskId', (_req, _res, next, id) => {
  if (!isUuid(id)) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that task. It may have been cancelled.');
  next();
});

router.get('/tasks', async (req, res) => {
  res.json(await listTasks(await fresh(req), req.clinicUser, req.query));
});
router.post('/tasks', async (req, res) => {
  res.status(201).json(await createTasks(await ctx(req), req.body));
});
router.get('/tasks/team', async (req, res) => {
  res.json(await teamPage(req.clinic, req.clinicUser));
});
router.put('/tasks/team', async (req, res) => {
  res.json(await saveTeam(await ctx(req), req.body));
});
router.put('/tasks/:taskId', async (req, res) => {
  res.json(await updateTask(await ctx(req), req.params.taskId, req.body));
});
router.post('/tasks/:taskId/done', async (req, res) => {
  res.json(await completeTask(await ctx(req), req.params.taskId, req.body));
});
router.post('/tasks/:taskId/reopen', async (req, res) => {
  res.json(await reopenTask(await ctx(req), req.params.taskId));
});
router.post('/tasks/:taskId/cancel', async (req, res) => {
  res.json(await cancelTask(await ctx(req), req.params.taskId, req.body));
});

export default router;
