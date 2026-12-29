// Staff tasks, mounted at /api/clinic/:slug after sign-in. Who may do what is in services/tasks.js.
import { Router } from 'express';
import { HttpError, clientIp } from '../lib/http.js';
import { sendDocument } from '../lib/documentStore.js';
import { takeFile } from '../lib/takeFile.js';
import { addFile, openFile, removeFile } from '../services/taskFiles.js';
import { stopRepeat, updateRepeat } from '../services/taskRepeats.js';
import { actOnTask, createTask, dayOff, getTask, listTasks, taskCounts, taskForm, updateTask } from '../services/tasks.js';

const router = Router({ mergeParams: true });
const ctx = (req) => ({ clinic: req.clinic, user: req.clinicUser, ip: clientIp(req) });
router.use('/tasks', (req, _res, next) => {
  if (req.method !== 'GET' && req.clinic.status === 'suspended') throw new HttpError(403, 'SUSPENDED', 'This workspace is suspended. Contact CareDayDesk support.');
  next();
});

router.get('/tasks', async (req, res) => res.json(await listTasks(req.clinic, req.clinicUser, req.query)));
router.get('/tasks/counts', async (req, res) => res.json(await taskCounts(req.clinic, req.clinicUser)));
router.get('/tasks/form', async (req, res) => res.json(await taskForm(req.clinic, req.clinicUser, req.query)));
router.put('/tasks/repeats/:repeatId', async (req, res) => res.json(await updateRepeat(ctx(req), req.params.repeatId, req.body)));
router.post('/tasks/repeats/:repeatId/stop', async (req, res) => res.json(await stopRepeat(ctx(req), req.params.repeatId)));
router.get('/tasks/off', async (req, res) => res.json(await dayOff(req.clinic, req.clinicUser, req.query)));
router.post('/tasks', async (req, res) => res.status(201).json(await createTask(ctx(req), req.body)));
router.get('/tasks/:taskId', async (req, res) => res.json(await getTask(ctx(req), req.params.taskId)));
router.put('/tasks/:taskId', async (req, res) => res.json(await updateTask(ctx(req), req.params.taskId, req.body)));
router.post('/tasks/:taskId/files', async (req, res) => {
  await takeFile(req, res);
  res.status(201).json(await addFile(ctx(req), req.params.taskId, req.file));
});
router.get('/tasks/:taskId/files/:fileId', async (req, res) => {
  const { f, buf } = await openFile(ctx(req), req.params.taskId, req.params.fileId);
  sendDocument(res, f, buf, req.query.download === '1');
});
router.delete('/tasks/:taskId/files/:fileId', async (req, res) => res.json(await removeFile(ctx(req), req.params.taskId, req.params.fileId)));
router.post('/tasks/:taskId/act', async (req, res) => res.json(await actOnTask(ctx(req), req.params.taskId, req.body)));

export default router;
