// The HR portal, mounted at /api/clinic/:slug after sign-in: /hr for those who look after it (each service checks the
// permission), /my-hr for everyone's own. Leave has its own routes (clinicLeave.js), attendance too.
import { Router } from 'express';
import { query } from '../db.js';
import { sendDocument } from '../lib/documentStore.js';
import { HttpError, clientIp } from '../lib/http.js';
import { isUuid } from '../lib/records.js';
import { takeFile } from '../lib/takeFile.js';
import * as hiring from '../services/hr/hiring.js';
import * as notices from '../services/hr/notices.js';
import { myHome, myOverview, overview } from '../services/hr/overview.js';
import * as pay from '../services/hr/payroll.js';
import * as people from '../services/hr/people.js';
import * as perf from '../services/hr/performance.js';
import { exportReport, hrReport } from '../services/hr/reports.js';
import * as shifts from '../services/hr/shifts.js';

const router = Router({ mergeParams: true });
router.param('hrId', (_req, _res, next, id) => {
  if (!isUuid(id)) throw new HttpError(404, 'NOT_FOUND', "That item doesn't exist.");
  next();
});
// Read again for each request: its settings may just have changed.
router.use(['/hr', '/my-hr'], async (req, _res, next) => {
  if (req.method !== 'GET' && req.clinic.status === 'suspended') throw new HttpError(403, 'SUSPENDED', 'This workspace is suspended. Contact CareDayDesk support.');
  req.hr = { clinic: (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0], user: req.clinicUser, ip: clientIp(req) };
  next();
});
const on = (method, path, run) => router[method](path, async (req, res) => { res.json(await run(req.hr, req)); });
const file = (path, run) => router.get(path, async (req, res) => { const { d, buf } = await run(req.hr, req.params.hrId); sendDocument(res, d, buf); });
const upload = (path, run) => router.post(path, async (req, res) => { await takeFile(req, res); res.json(await run(req.hr, req)); });
const id = (req) => req.params.hrId;

// ---------------------------------------------------------------- everyone's own
on('get', '/my-hr', (c) => myOverview(c));
on('get', '/my-hr/home', (c) => myHome(c));
on('get', '/my-hr/details', (c) => people.personDetail(c, c.user.id));
on('put', '/my-hr/details', (c, r) => people.saveOwn(c, r.body));
on('get', '/my-hr/shifts', (c, r) => shifts.planOf(c, r.query, true));
on('post', '/my-hr/shifts/requests', (c, r) => shifts.askChange(c, r.body));
on('post', '/my-hr/shifts/requests/:hrId/answer', (c, r) => shifts.answerSwap(c, id(r), r.body));
on('post', '/my-hr/shifts/requests/:hrId/withdraw', (c, r) => shifts.withdrawChange(c, id(r)));
on('get', '/my-hr/payslips', (c) => pay.mySlips(c));
on('get', '/my-hr/performance', (c) => perf.performancePage(c, {}, true));
on('get', '/my-hr/interviews', (c) => hiring.myInterviews(c));

on('get', '/hr', (c) => overview(c));
// ---------------------------------------------------------------- employees
on('get', '/hr/people', (c, r) => people.listPeople(c, r.query));
on('put', '/hr/onboarding-steps', (c, r) => people.saveSteps(c, r.body));
on('get', '/hr/onboarding-steps', (c) => { people.canSteps(c); return { steps: people.stepsOf(c.clinic) }; });
on('get', '/hr/people/:hrId', (c, r) => people.personDetail(c, id(r)));
on('put', '/hr/people/:hrId', (c, r) => people.savePerson(c, id(r), r.body));
on('put', '/hr/people/:hrId/bank', (c, r) => people.saveBank(c, id(r), r.body));
upload('/hr/people/:hrId/documents', (c, r) => people.addDocument(c, id(r), r.body, r.file));
on('post', '/hr/people/:hrId/onboarding', (c, r) => people.startOnboarding(c, id(r)));
on('put', '/hr/onboarding/:hrId', (c, r) => people.tickStep(c, id(r), r.body));
file('/hr/documents/:hrId', people.openDocument);
on('delete', '/hr/documents/:hrId', (c, r) => people.deleteDocument(c, id(r)));
on('post', '/hr/departments', (c, r) => people.saveDepartment(c, null, r.body));
on('put', '/hr/departments/:hrId', (c, r) => people.saveDepartment(c, id(r), r.body));
on('delete', '/hr/departments/:hrId', (c, r) => people.deleteDepartment(c, id(r)));

// ---------------------------------------------------------------- shifts
on('get', '/hr/schedule', (c, r) => shifts.planOf(c, r.query));
on('put', '/hr/schedule', (c, r) => shifts.savePlan(c, r.body));
on('post', '/hr/shifts', (c, r) => shifts.saveShift(c, null, r.body));
on('put', '/hr/shifts/:hrId', (c, r) => shifts.saveShift(c, id(r), r.body));
on('delete', '/hr/shifts/:hrId', (c, r) => shifts.removeShift(c, id(r)));
on('post', '/hr/shift-requests/:hrId/decide', (c, r) => shifts.decideChange(c, id(r), r.body));

// ---------------------------------------------------------------- payroll
on('get', '/hr/payroll', (c) => pay.payrollPage(c));
on('post', '/hr/payroll', (c, r) => pay.startRun(c, r.body));
on('get', '/hr/payroll/:hrId', (c, r) => pay.runDetail(c, id(r)));
on('post', '/hr/payroll/:hrId/bank-list', (c, r) => pay.bankList(c, id(r)));
on('delete', '/hr/payroll/:hrId', (c, r) => pay.deleteRun(c, id(r)));
on('post', '/hr/payroll/:hrId/refresh', (c, r) => pay.refreshRun(c, id(r)));
on('post', '/hr/payroll/:hrId/submit', (c, r) => pay.submitRun(c, id(r)));
on('post', '/hr/payroll/:hrId/approve', (c, r) => pay.approveRun(c, id(r)));
on('post', '/hr/payroll/:hrId/send-back', (c, r) => pay.sendBackRun(c, id(r), r.body));
on('post', '/hr/payroll/:hrId/paid', (c, r) => pay.payRun(c, id(r), r.body));
on('get', '/hr/people/:hrId/payslips', (c, r) => pay.mySlips(c, id(r)));
on('get', '/hr/payslips/:hrId', (c, r) => pay.openSlip(c, id(r)));
on('put', '/hr/payslips/:hrId', (c, r) => pay.saveSlip(c, id(r), r.body));
on('get', '/hr/salaries/:hrId', (c, r) => pay.salaryHistory(c, id(r)));
on('post', '/hr/salaries/:hrId', (c, r) => pay.saveSalary(c, id(r), r.body));

// ---------------------------------------------------------------- performance
on('get', '/hr/performance', (c, r) => perf.performancePage(c, r.query));
on('post', '/hr/goals', (c, r) => perf.saveGoal(c, null, r.body));
on('put', '/hr/goals/:hrId', (c, r) => perf.saveGoal(c, id(r), r.body));
on('post', '/hr/goals/:hrId/progress', (c, r) => perf.goalProgress(c, id(r), r.body));
on('post', '/hr/feedback', (c, r) => perf.giveFeedback(c, r.body));
on('post', '/hr/reviews', (c, r) => perf.startReview(c, r.body));
on('delete', '/hr/reviews/:hrId', (c, r) => perf.removeReview(c, id(r)));
on('post', '/hr/reviews/:hrId/own-words', (c, r) => perf.writeOwn(c, id(r), r.body));
on('post', '/hr/reviews/:hrId/review', (c, r) => perf.writeReview(c, id(r), r.body));
on('post', '/hr/reviews/:hrId/close', (c, r) => perf.closeReview(c, id(r), r.body));

// ---------------------------------------------------------------- recruitment
on('get', '/hr/jobs', (c, r) => hiring.hiringPage(c, r.query));
on('post', '/hr/jobs', (c, r) => hiring.saveJob(c, null, r.body));
on('put', '/hr/jobs/:hrId', (c, r) => hiring.saveJob(c, id(r), r.body));
on('post', '/hr/candidates', (c, r) => hiring.saveCandidate(c, null, r.body));
on('put', '/hr/candidates/:hrId', (c, r) => hiring.saveCandidate(c, id(r), r.body));
on('delete', '/hr/candidates/:hrId', (c, r) => hiring.removeCandidate(c, id(r)));
on('post', '/hr/candidates/:hrId/stage', (c, r) => hiring.moveCandidate(c, id(r), r.body));
on('get', '/hr/candidates/:hrId/invite', (c, r) => hiring.forInvite(c, id(r)));
upload('/hr/candidates/:hrId/file', (c, r) => hiring.addCv(c, id(r), r.file));
file('/hr/candidates/:hrId/file', hiring.openCv);
on('post', '/hr/interviews', (c, r) => hiring.saveInterview(c, null, r.body));
on('put', '/hr/interviews/:hrId', (c, r) => hiring.saveInterview(c, id(r), r.body));
on('post', '/hr/interviews/:hrId/close', (c, r) => hiring.closeInterview(c, id(r), r.body));

// ---------------------------------------------------------------- announcements
on('get', '/hr/notices', (c) => notices.noticesPage(c));
upload('/hr/notices', (c, r) => notices.postNotice(c, r.body, r.file));
on('post', '/hr/notices/:hrId/read', (c, r) => notices.readNotice(c, id(r), r.body));
on('get', '/hr/notices/:hrId/readers', (c, r) => notices.whoRead(c, id(r)));
on('delete', '/hr/notices/:hrId', (c, r) => notices.removeNotice(c, id(r)));
file('/hr/notices/:hrId/file', notices.openNoticeFile);

// ---------------------------------------------------------------- reports
on('get', '/hr/reports', (c, r) => hrReport(c, r.query));
on('get', '/hr/reports/export', (c, r) => exportReport(c, r.query));

export default router;
