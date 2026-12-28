// Teams and tasks API of the clinic app, mounted at /api/clinic/:slug after sign-in. Everyone sees and updates the
// tasks given to them; giving and tracking tasks follows the role's "Give and track tasks" permission and the
// clinic's teams and departments (services/taskTeams.js). Also the person's in-app notifications.
import { Router } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { query } from '../db.js';
import { HttpError, clientIp } from '../lib/http.js';
import { sendDocument } from '../lib/documentStore.js';
import { isUuid } from '../services/overview.js';
import { markRead, notificationPage, notificationSettings, notificationsFor, saveNotificationSettings } from '../services/notifications.js';
import { openStream } from '../services/live.js';
import { loadClinicSession } from '../middleware/clinicAuth.js';
import {
  bulkTasks, cancelTask, createTasks, listTasks, openTaskFile, removeTaskFile, setTaskStatus, taskCalendar, taskDetail, taskOptions, updateTask, uploadTaskFile,
} from '../services/tasks.js';
import { taskOverview, taskReports } from '../services/taskInsights.js';
import {
  listSchedules, listTemplates, removeTemplate, runTaskSweep, saveTemplate, setScheduleStatus, updateSchedule, uploadScheduleFile,
} from '../services/taskSchedules.js';
import { mayGiveTasks, removeDepartment, removeTeam, saveCategory, saveDepartment, savePerson, saveTeam, teamsPage } from '../services/taskTeams.js';

const router = Router({ mergeParams: true });
const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = async (req) => ({ clinic: await fresh(req), user: req.clinicUser, ip: clientIp(req) });

router.use('/tasks', (req, _res, next) => {
  if (req.method !== 'GET' && req.clinic.status === 'suspended') {
    throw new HttpError(403, 'SUSPENDED', 'This workspace is suspended. Contact CareDayDesk support.');
  }
  next();
});
const NOT_FOUND = { taskId: 'task', scheduleId: 'schedule', templateId: 'template', teamId: 'team', departmentId: 'department', categoryId: 'category', userId: 'person', fileId: 'file' };
for (const [param, what] of Object.entries(NOT_FOUND)) {
  router.param(param, (_req, _res, next, id) => {
    if (!isUuid(id)) throw new HttpError(404, 'NOT_FOUND', `We couldn’t find that ${what}.`);
    next();
  });
}

const fileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.documentMaxMb * 1024 * 1024, files: 1, fields: 5 } }).single('file');
const takeFile = (req, res) => new Promise((resolve, reject) => fileUpload(req, res, (err) => {
  if (err?.code === 'LIMIT_FILE_SIZE') reject(new HttpError(413, 'FILE_TOO_LARGE', `The file is larger than ${config.documentMaxMb} MB.`, { fields: { file: `Up to ${config.documentMaxMb} MB` } }));
  else if (err) reject(new HttpError(400, 'BAD_UPLOAD', 'Upload one file at a time.'));
  else resolve();
}));

// ---------------------------------------------------------------- lists and pages
router.get('/tasks', async (req, res) => res.json(await listTasks(await fresh(req), req.clinicUser, req.query)));
router.get('/tasks/options', async (req, res) => res.json(await taskOptions(await fresh(req), req.clinicUser)));
router.get('/tasks/overview', async (req, res) => res.json(await taskOverview(await fresh(req), req.clinicUser)));
router.get('/tasks/calendar', async (req, res) => res.json(await taskCalendar(await fresh(req), req.clinicUser, req.query)));
router.get('/tasks/reports', async (req, res) => res.json(await taskReports(await fresh(req), req.clinicUser, req.query)));
router.post('/tasks/bulk', async (req, res) => res.json(await bulkTasks(await ctx(req), req.body)));
// The scheduler's work for this clinic, now (it also runs every minute unless TASK_SCHEDULER=off).
router.post('/tasks/run-due', async (req, res) => {
  if (!mayGiveTasks(req.clinicUser) && !req.clinicUser.canManageSetup) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t give tasks.');
  res.json(await runTaskSweep(await fresh(req)));
});

// ---------------------------------------------------------------- recurring schedules
router.get('/tasks/schedules', async (req, res) => res.json(await listSchedules(await fresh(req), req.clinicUser, req.query)));
router.put('/tasks/schedules/:scheduleId', async (req, res) => res.json(await updateSchedule(await ctx(req), req.params.scheduleId, req.body)));
router.post('/tasks/schedules/:scheduleId/status', async (req, res) => res.json(await setScheduleStatus(await ctx(req), req.params.scheduleId, req.body)));
router.post('/tasks/schedules/:scheduleId/files', async (req, res) => {
  await takeFile(req, res);
  res.status(201).json(await uploadScheduleFile(await ctx(req), req.params.scheduleId, req.file));
});

// ---------------------------------------------------------------- templates
router.get('/tasks/templates', async (req, res) => res.json(await listTemplates(await fresh(req), req.clinicUser)));
router.post('/tasks/templates', async (req, res) => res.status(201).json(await saveTemplate(await ctx(req), null, req.body)));
router.put('/tasks/templates/:templateId', async (req, res) => res.json(await saveTemplate(await ctx(req), req.params.templateId, req.body)));
router.delete('/tasks/templates/:templateId', async (req, res) => res.json(await removeTemplate(await ctx(req), req.params.templateId)));

// ---------------------------------------------------------------- teams, departments, people, categories
router.get('/tasks/teams', async (req, res) => res.json(await teamsPage(await fresh(req), req.clinicUser)));
router.post('/tasks/teams', async (req, res) => res.status(201).json(await saveTeam(await ctx(req), null, req.body)));
router.put('/tasks/teams/:teamId', async (req, res) => res.json(await saveTeam(await ctx(req), req.params.teamId, req.body)));
router.delete('/tasks/teams/:teamId', async (req, res) => res.json(await removeTeam(await ctx(req), req.params.teamId)));
router.post('/tasks/departments', async (req, res) => res.status(201).json(await saveDepartment(await ctx(req), null, req.body)));
router.put('/tasks/departments/:departmentId', async (req, res) => res.json(await saveDepartment(await ctx(req), req.params.departmentId, req.body)));
router.delete('/tasks/departments/:departmentId', async (req, res) => res.json(await removeDepartment(await ctx(req), req.params.departmentId)));
router.put('/tasks/people/:userId', async (req, res) => res.json(await savePerson(await ctx(req), req.params.userId, req.body)));
router.post('/tasks/categories', async (req, res) => res.status(201).json(await saveCategory(await ctx(req), null, req.body)));
router.put('/tasks/categories/:categoryId', async (req, res) => res.json(await saveCategory(await ctx(req), req.params.categoryId, req.body)));

// ---------------------------------------------------------------- one task
router.post('/tasks', async (req, res) => res.status(201).json(await createTasks(await ctx(req), req.body)));
router.get('/tasks/:taskId', async (req, res) => res.json(await taskDetail(await fresh(req), req.clinicUser, req.params.taskId)));
router.put('/tasks/:taskId', async (req, res) => res.json(await updateTask(await ctx(req), req.params.taskId, req.body)));
router.post('/tasks/:taskId/status', async (req, res) => res.json(await setTaskStatus(await ctx(req), req.params.taskId, req.body)));
router.post('/tasks/:taskId/done', async (req, res) => res.json(await setTaskStatus(await ctx(req), req.params.taskId, { status: 'done', note: req.body?.note })));
router.post('/tasks/:taskId/reopen', async (req, res) => res.json(await setTaskStatus(await ctx(req), req.params.taskId, { status: 'open' })));
router.post('/tasks/:taskId/cancel', async (req, res) => res.json(await cancelTask(await ctx(req), req.params.taskId, req.body)));
router.post('/tasks/:taskId/files', async (req, res) => {
  await takeFile(req, res);
  res.status(201).json(await uploadTaskFile(await ctx(req), req.params.taskId, req.file, req.body));
});
router.get('/tasks/:taskId/files/:fileId', async (req, res) => {
  const { d, buf } = await openTaskFile(await ctx(req), req.params.taskId, req.params.fileId);
  sendDocument(res, d, buf, req.query.download === '1');
});
router.delete('/tasks/:taskId/files/:fileId', async (req, res) => res.json(await removeTaskFile(await ctx(req), req.params.taskId, req.params.fileId)));

// ---------------------------------------------------------------- notifications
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
