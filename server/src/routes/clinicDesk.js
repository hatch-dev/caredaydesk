// Front desk API of the clinic app (R01 Today, R02 Calendar, R03 Book, R04 Register, R05 Patient record), mounted at
// /api/clinic/:slug after sign-in. Each service checks the person's role: patients.view / patients.edit for records,
// calendar.view for the day and the calendar, appointments.manage to book and change appointments.
import { Router } from 'express';
import { takeFile } from '../lib/takeFile.js';
import { sendDocument } from '../lib/documentStore.js';
import { listDocuments, openDocument, removeDocument, shareDocument, uploadDocument } from '../services/documents.js';
import { HttpError, clientIp } from '../lib/http.js';
import { isUuid } from '../services/overview.js';
import { query } from '../db.js';
import {
  ALERT_KINDS, GENDERS, LANGUAGES, RELATIONS, deskForm, listPatients, patientRecord, patientScope, registerPatient, searchPatients, signedPatientForm, submitDeskForm, updatePatient,
} from '../services/patients.js';
import {
  addToWaitlist, appointmentDetail, askDeposit, bookAppointment, bookForm, dropHold, holdTime, calendarDay, calendarMonth, calendarWeek, callPatient, deskDays, deskPractitioners, deskTimes, offerWaitlist, removeFromWaitlist, saveDeskNote, setDeskNote, setStatus, today,
} from '../services/desk.js';
import {
  addAddendum, checkIn, closeVisit, dismissRecall, editInvoiceLines, getVisit, issueInvoice, markReady, planStatus, revisePrescription, saveInvoice, saveNotes, savePlan, saveProcedureDraft, sendEstimate, sendReceipt, shareSummary, signVisit, stepDone, takePayment, visitReport,
} from '../services/visits.js';

import { bookUrgent, handleRequest, openRequests, squeezePreview, urgentDesk } from '../services/urgent.js';

const router = Router({ mergeParams: true });
for (const name of ['patientId', 'appointmentId', 'formId', 'entryId', 'receiptId', 'recallId', 'documentId']) {
  router.param(name, (_req, _res, next, id) => {
    if (!isUuid(id)) throw new HttpError(404, 'NOT_FOUND', "That item doesn't exist.");
    next();
  });
}

const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = (req, clinic = req.clinic) => ({ clinic, user: req.clinicUser, ip: clientIp(req) });

// ---------------------------------------------------------------- patients
router.get('/patients/search', async (req, res) => {
  res.json({ patients: await searchPatients(req.clinic, req.clinicUser, req.query.q) });
});
router.get('/patients', async (req, res) => {
  res.json(await listPatients(req.clinic, req.clinicUser, { q: req.query.q, page: req.query.page, show: req.query.show }));
});
/** What the register / edit form offers. */
router.get('/patients/form', async (req, res) => {
  patientScope(req.clinicUser);
  const privacy = (await query(`SELECT title, version, status FROM clinic_forms WHERE clinic_id = $1 AND key = 'privacy_notice'`, [req.clinic.id])).rows[0];
  res.json({
    relations: RELATIONS, alertKinds: ALERT_KINDS, genders: GENDERS, languages: LANGUAGES,
    privacy: privacy ? { title: privacy.title, version: privacy.version } : null,
    canEdit: req.clinicUser.permissions?.['patients.edit'] === true,
  });
});
router.post('/patients', async (req, res) => {
  res.status(201).json(await registerPatient(ctx(req, await fresh(req)), req.body));
});
router.get('/patients/:patientId', async (req, res) => {
  const record = await patientRecord(req.clinic, req.clinicUser, req.params.patientId);
  res.json({ ...record, documents: await listDocuments(req.clinic, req.clinicUser, req.params.patientId) });
});
router.put('/patients/:patientId', async (req, res) => {
  res.json(await updatePatient(ctx(req, await fresh(req)), req.params.patientId, req.body));
});
router.get('/patients/:patientId/forms/:formId', async (req, res) => {
  res.json(await deskForm(req.clinic, req.clinicUser, req.params.patientId, req.params.formId, req.query.appointment));
});
router.get('/patients/:patientId/signed-forms/:responseId', async (req, res) => {
  res.json(await signedPatientForm(ctx(req), req.params.patientId, req.params.responseId));
});
router.post('/patients/:patientId/forms/:formId', async (req, res) => {
  res.json(await submitDeskForm(ctx(req), req.params.patientId, req.params.formId, req.body));
});

// ---------------------------------------------------------------- documents on the record
router.post('/patients/:patientId/documents', async (req, res) => {
  await takeFile(req, res);
  res.status(201).json(await uploadDocument(ctx(req), req.params.patientId, req.file, req.body));
});
router.get('/patients/:patientId/documents/:documentId', async (req, res) => {
  const { d, buf } = await openDocument(ctx(req), req.params.patientId, req.params.documentId);
  sendDocument(res, d, buf, req.query.download === '1');
});
router.post('/patients/:patientId/documents/:documentId/share', async (req, res) => {
  res.json(await shareDocument(ctx(req), req.params.patientId, req.params.documentId, req.body));
});
router.delete('/patients/:patientId/documents/:documentId', async (req, res) => {
  res.json(await removeDocument(ctx(req), req.params.patientId, req.params.documentId));
});

// ---------------------------------------------------------------- booking
router.get('/desk/book', async (req, res) => {
  res.json(await bookForm(await fresh(req), req.clinicUser, { patientId: req.query.patientId, rescheduleOf: req.query.reschedule }));
});
router.get('/desk/times', async (req, res) => {
  res.json(await deskTimes(await fresh(req), req.clinicUser, req.query));
});
router.get('/desk/practitioners', async (req, res) => {
  res.json(await deskPractitioners(await fresh(req), req.clinicUser, req.query));
});
router.get('/desk/days', async (req, res) => {
  res.json(await deskDays(await fresh(req), req.clinicUser, req.query));
});
router.post('/desk/hold', async (req, res) => {
  res.status(201).json(await holdTime(ctx(req, await fresh(req)), req.body));
});
router.delete('/desk/hold/:holdId', async (req, res) => {
  res.json(await dropHold(ctx(req), req.params.holdId));
});
router.post('/appointments', async (req, res) => {
  res.status(201).json(await bookAppointment(ctx(req, await fresh(req)), req.body));
});
router.get('/appointments/:appointmentId', async (req, res) => {
  res.json(await appointmentDetail(await fresh(req), req.clinicUser, req.params.appointmentId));
});
router.post('/appointments/:appointmentId/status', async (req, res) => {
  res.json(await setStatus(ctx(req, await fresh(req)), req.params.appointmentId, req.body));
});
router.post('/appointments/:appointmentId/call', async (req, res) => {
  res.json(await callPatient(ctx(req, await fresh(req)), req.params.appointmentId));
});
router.post('/appointments/:appointmentId/deposit-link', async (req, res) => {
  res.json(await askDeposit(ctx(req, await fresh(req)), req.params.appointmentId, req.body));
});
router.put('/appointments/:appointmentId/note', async (req, res) => {
  res.json(await setDeskNote(ctx(req), req.params.appointmentId, req.body));
});
router.post('/waitlist', async (req, res) => {
  res.status(201).json(await addToWaitlist(ctx(req, await fresh(req)), req.body));
});
router.post('/waitlist/:entryId/offer', async (req, res) => {
  res.json(await offerWaitlist(ctx(req, await fresh(req)), req.params.entryId));
});
router.delete('/waitlist/:entryId', async (req, res) => {
  res.json(await removeFromWaitlist(ctx(req), req.params.entryId));
});

// ---------------------------------------------------------------- urgent visits (chart 6)
router.get('/urgent', async (req, res) => {
  res.json(await urgentDesk(await fresh(req), req.clinicUser, req.query));
});
router.get('/urgent/delays', async (req, res) => {
  res.json(await squeezePreview(await fresh(req), req.clinicUser, req.query));
});
router.post('/urgent/book', async (req, res) => {
  res.status(201).json(await bookUrgent(ctx(req, await fresh(req)), req.body));
});
router.post('/urgent-requests/:requestId', async (req, res) => {
  res.json(await handleRequest(ctx(req, await fresh(req)), req.params.requestId, req.body));
});

// ---------------------------------------------------------------- the day
router.get('/today', async (req, res) => {
  const c = await fresh(req);
  const day = await today(c, req.clinicUser);
  res.json({ ...day, urgent: day.canBook ? await openRequests(c) : [], canSqueeze: day.canBook && req.clinicUser.permissions?.['appointments.urgent'] === true });
});
router.put('/desk-note', async (req, res) => {
  res.json(await saveDeskNote(ctx(req, await fresh(req)), req.body));
});
router.get('/calendar', async (req, res) => {
  const c = await fresh(req);
  const show = req.query.view === 'week' ? calendarWeek : req.query.view === 'month' ? calendarMonth : calendarDay;
  res.json(await show(c, req.clinicUser, req.query));
});
router.delete('/recalls/:recallId', async (req, res) => {
  res.json(await dismissRecall(ctx(req), req.params.recallId));
});

// ---------------------------------------------------------------- the visit (V01–V08), by appointment
const visit = (path, fn) => router.post(`/visits/:appointmentId${path}`, async (req, res) => {
  res.json(await fn(ctx(req, await fresh(req)), req.params.appointmentId, req.body));
});
router.get('/visits/:appointmentId', async (req, res) => {
  res.json(await getVisit(await fresh(req), req.clinicUser, req.params.appointmentId, clientIp(req)));
});
router.get('/visits/:appointmentId/report', async (req, res) => {
  res.json(await visitReport(await fresh(req), req.clinicUser, req.params.appointmentId, clientIp(req)));
});
visit('/check-in', checkIn);
visit('/notes', saveNotes);
visit('/ready', markReady);
visit('/prescription', revisePrescription);
visit('/share', shareSummary);
visit('/plan', savePlan);
visit('/plan/status', planStatus);
visit('/plan/send', sendEstimate);
visit('/step', stepDone);
visit('/sign', signVisit);
visit('/addendum', addAddendum);
visit('/procedures', saveProcedureDraft);
visit('/invoice/lines', editInvoiceLines);
visit('/invoice', saveInvoice);
visit('/invoice/issue', issueInvoice);
visit('/payments', takePayment);
visit('/close', closeVisit);
router.post('/visits/:appointmentId/receipts/:receiptId/send', async (req, res) => {
  res.json(await sendReceipt(ctx(req, await fresh(req)), req.params.appointmentId, req.params.receiptId, req.body));
});

export default router;
