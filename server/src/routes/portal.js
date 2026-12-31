// Patient portal API (P01–P10), mounted at /api/portal. Browsing clinics and holding a time need no sign-in; a hold
// made before signing in is continued with its hold token (header X-Hold-Token). Everything about the patient's own
// bookings, family and profile needs the patient session cookie.
import { Router } from 'express';
import { formToFill, submitForm } from '../services/clinicForms.js';
import { config } from '../config.js';
import { WORLD_COUNTRIES } from '../worldCountries.js';
import { clientIp, HttpError } from '../lib/http.js';
import { loadPatient, PATIENT_COOKIE, patientCookieOptions, patientStillIn, requirePatient } from '../middleware/patientAuth.js';
import {
  CANCEL_REASONS, calendarFile, cancelBooking, getHold, joinWaitlist, leaveWaitlist, myBookings, ownSkips, paymentEvent, paymentState, placeHold,
  receipt, releaseHold, checkEmailCode, saveDetails, sendEmailCode, startCheckout, testCheckout,
} from '../services/booking.js';
import {
  addFamily, changePassword, consents, exportData, forgotPassword, login, me, removeFamily, requestClose, resetPassword, saveSelf, savePrefs, signOut,
  updateFamily, GENDERS,
} from '../services/patientAccount.js';
import { bills, decidePlan, exportRecords, payBalance, portalPlan, portalReceipt, sharedDocument, sharedLetter, sharedResult, signedForm, visitSummary } from '../services/portalBills.js';
import { depositReceiptPdf, portalReceiptPdf } from '../services/receiptPdf.js';
import { sendDocument } from '../lib/documentStore.js';
import { declineOffer } from '../services/waitlist.js';
import { payLink, payPage } from '../services/payLinks.js';
import { requestCallback, requestStatus, urgentInfo } from '../services/urgent.js';
import { queueScreen } from '../services/queueScreen.js';
import { ask, myQuestions, questionsRead } from '../services/questions.js';
import { giveFeedback, sayArrival } from '../services/visitDay.js';
import { sendFromPatient } from '../services/documents.js';
import { takeFile } from '../lib/takeFile.js';
import { openStream } from '../services/live.js';
import { markPatientRead, patientNotifications, savePatientGroups } from '../services/patientNotifications.js';
import {
  clinicBySlug, clinicInfo, clinicServices, nearOf, requirePublished, searchClinics, serviceDays, serviceFor, servicePractitioners, serviceTimes,
} from '../services/portal.js';

const router = Router();
router.use(loadPatient);

const holdToken = (req) => req.get('X-Hold-Token') || null;

// ---------------------------------------------------------------- browsing (P01–P04)
// Countries and their dialling codes for the sign-in phone box. The same for everyone, so cached for a day.
const SIGN_IN_COUNTRIES = WORLD_COUNTRIES.map(({ code, name, dialCode, phoneExample, phoneDigits }) => ({ code, name, dialCode, phoneExample, phoneDigits }));
router.get('/countries', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=86400').json({ countries: SIGN_IN_COUNTRIES });
});

router.get('/clinics', async (req, res) => {
  res.json(await searchClinics({ q: req.query.q ?? '', specialty: req.query.specialty ?? '', near: nearOf(req.query.lat, req.query.lng) }));
});

router.get('/c/:slug', async (req, res) => {
  res.json({ clinic: clinicInfo(await clinicBySlug(req.params.slug)) });
});

// The waiting-room screen (every practitioner, or one's own): opened by its secret link on a TV, queue numbers only.
router.get(['/queue/:slug/:key', '/queue/:slug/:key/:practitionerId'], async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await queueScreen(req.params.slug, req.params.key, req.params.practitionerId));
});

const published = async (req) => {
  const c = await clinicBySlug(req.params.slug);
  requirePublished(c);
  return c;
};

router.get('/c/:slug/services', async (req, res) => {
  const c = await published(req);
  res.json({ clinic: clinicInfo(c), services: await clinicServices(c) });
});

router.get('/c/:slug/services/:serviceId/practitioners', async (req, res) => {
  const c = await published(req);
  res.json(await servicePractitioners(c, await serviceFor(c, req.params.serviceId, req.query.care)));
});

const skipsOf = (req) => ownSkips({ holdId: req.query.hold, rescheduleOf: req.query.reschedule }, holdToken(req), req.patient);

router.get('/c/:slug/services/:serviceId/days', async (req, res) => {
  const c = await published(req);
  const s = await serviceFor(c, req.params.serviceId, req.query.care);
  res.json(await serviceDays(c, s, req.query.practitioner, req.query.from, { skip: await skipsOf(req) }));
});

router.get('/c/:slug/services/:serviceId/times', async (req, res) => {
  const c = await published(req);
  const s = await serviceFor(c, req.params.serviceId, req.query.care);
  res.json(await serviceTimes(c, s, req.query.practitioner, req.query.date, { skip: await skipsOf(req) }));
});

// ---------------------------------------------------------------- "Need to be seen today?" (chart 6)
router.get('/c/:slug/urgent', async (req, res) => {
  res.json(await urgentInfo(await published(req)));
});
router.post('/c/:slug/urgent', async (req, res) => {
  res.status(201).json(await requestCallback(await published(req), req.patient, req.body, clientIp(req)));
});
router.get('/urgent/:token', async (req, res) => {
  res.json(await requestStatus(req.params.token));
});

// ---------------------------------------------------------------- holds and details (P04–P05)
router.post('/c/:slug/holds', async (req, res) => {
  res.status(201).json(await placeHold(req.params.slug, { ...req.body, holdToken: req.body?.holdToken || holdToken(req) }, req.patient));
});
router.get('/holds/:id', async (req, res) => {
  res.json({ hold: await getHold(req.params.id, holdToken(req), req.patient) });
});
router.delete('/holds/:id', async (req, res) => {
  await releaseHold(req.params.id, holdToken(req), req.patient);
  res.json({ ok: true });
});
// A first booking confirms its email: a code is sent to it, then typed back.
router.post('/holds/:id/email-code', async (req, res) => {
  res.json(await sendEmailCode(req.params.id, holdToken(req), req.body, clientIp(req)));
});
router.post('/holds/:id/email-verify', async (req, res) => {
  res.json(await checkEmailCode(req.params.id, holdToken(req), req.body));
});
// Signed in, or a first booking: then the account is made from the email on the form, and the patient is signed in.
router.post('/holds/:id/details', async (req, res) => {
  const { session, ...out } = await saveDetails(req.params.id, holdToken(req), req.patient, req.body, { ip: clientIp(req), userAgent: req.get('user-agent') });
  if (session) res.cookie(PATIENT_COOKIE, session, patientCookieOptions());
  res.json(out);
});

// ---------------------------------------------------------------- sign-in with email and password
const ctxOf = (req) => ({ ip: clientIp(req), userAgent: req.get('user-agent') });
router.post('/auth/login', async (req, res) => {
  const { token } = await login(req.body, ctxOf(req));
  res.cookie(PATIENT_COOKIE, token, patientCookieOptions());
  res.json({ ok: true });
});
router.post('/auth/forgot', async (req, res) => {
  res.json(await forgotPassword(req.body, clientIp(req)));
});
router.post('/auth/reset', async (req, res) => {
  const { token } = await resetPassword(req.body, ctxOf(req));
  res.cookie(PATIENT_COOKIE, token, patientCookieOptions());
  res.json({ ok: true });
});
router.post('/auth/sign-out', async (req, res) => {
  const token = req.cookies?.[PATIENT_COOKIE];
  if (token) await signOut(token);
  res.clearCookie(PATIENT_COOKIE, { ...patientCookieOptions(), maxAge: undefined });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- profile & family (P10)
router.get('/me', async (req, res) => {
  // Signed out: the genders still, for the booking form of a first booking.
  res.json(req.patient ? { signedIn: true, ...(await me(req.patient)) } : { signedIn: false, genders: GENDERS });
});
router.put('/me', requirePatient, async (req, res) => {
  await saveSelf(req.patient, req.body, undefined, clientIp(req));
  res.json({ signedIn: true, ...(await me({ ...req.patient, email: req.body?.email !== undefined ? String(req.body.email).trim().toLowerCase() || null : req.patient.email })) });
});
router.put('/me/password', requirePatient, async (req, res) => {
  res.json(await changePassword(req.patient, req.body, clientIp(req), req.cookies?.[PATIENT_COOKIE]));
});
router.put('/me/prefs', requirePatient, async (req, res) => {
  res.json({ prefs: await savePrefs(req.patient, req.body, clientIp(req)) });
});
router.post('/me/family', requirePatient, async (req, res) => {
  res.status(201).json({ person: await addFamily(req.patient, req.body, undefined, clientIp(req)) });
});
router.put('/me/family/:id', requirePatient, async (req, res) => {
  res.json({ person: await updateFamily(req.patient, req.params.id, req.body, clientIp(req)) });
});
router.delete('/me/family/:id', requirePatient, async (req, res) => {
  await removeFamily(req.patient, req.params.id, clientIp(req));
  res.json({ ok: true });
});
router.get('/me/consents', requirePatient, async (req, res) => {
  res.json({ consents: await consents(req.patient) });
});
router.get('/me/export', requirePatient, async (req, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename="caredaydesk-my-data.json"');
  const [data, more] = await Promise.all([exportData(req.patient, clientIp(req)), exportRecords(req.patient)]);
  res.json({ ...data, ...more });
});
router.post('/me/close', requirePatient, async (req, res) => {
  res.json(await requestClose(req.patient, clientIp(req)));
});

// ---------------------------------------------------------------- my bookings (P08) and their forms (A02.9)
router.get('/bookings', requirePatient, async (req, res) => {
  res.json({ ...(await myBookings(req.patient)), cancelReasons: CANCEL_REASONS });
});
router.get('/bookings/:id/forms/:formId', requirePatient, async (req, res) => {
  res.json(await formToFill(req.patient, req.params.id, req.params.formId));
});
router.post('/bookings/:id/forms/:formId', requirePatient, async (req, res) => {
  res.status(201).json(await submitForm(req.patient, req.params.id, req.params.formId, req.body));
});
router.post('/bookings/:id/cancel', requirePatient, async (req, res) => {
  res.json(await cancelBooking(req.params.id, req.patient, req.body));
});
router.get('/bookings/:id/calendar.ics', requirePatient, async (req, res) => {
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="appointment.ics"');
  res.send(await calendarFile(req.params.id, req.patient));
});
router.post('/c/:slug/waitlist', async (req, res) => {
  res.status(201).json(await joinWaitlist(req.params.slug, req.patient, req.body));
});
router.post('/waitlist/:id/decline', requirePatient, async (req, res) => {
  await declineOffer(req.params.id, req.patient, clientIp(req));
  res.json({ ok: true });
});
router.delete('/waitlist/:id', requirePatient, async (req, res) => {
  await leaveWaitlist(req.params.id, req.patient);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- deposits (P06)
router.post('/payments/:id/checkout', requirePatient, async (req, res) => {
  res.json(await startCheckout(req.params.id, req.patient));
});
router.get('/payments/:id', requirePatient, async (req, res) => {
  res.json({ payment: await paymentState(req.params.id, req.patient) });
});
const sendPdf = (res, f) => sendDocument(res, { file_name: f.filename, mime: f.contentType }, f.content, true);
router.get('/payments/:id/receipt', requirePatient, async (req, res) => {
  if (req.query.format === 'pdf') return sendPdf(res, await depositReceiptPdf(req.patient, req.params.id));
  const text = await receipt(req.params.id, req.patient);
  if (req.query.format === 'json') return res.json({ lines: text.split('\n') }); // the page in the portal (PP-23)
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send(text);
});

// ---------------------------------------------------------------- bills & records (P09)
router.get('/bills', requirePatient, async (req, res) => {
  res.json(await bills(req.patient, req.query));
});
router.post('/bills/pay', requirePatient, async (req, res) => {
  res.json(await payBalance(req.patient, req.body));
});
router.get('/receipts/:id', requirePatient, async (req, res) => {
  res.json(await portalReceipt(req.patient, req.params.id));
});
router.get('/receipts/:id/pdf', requirePatient, async (req, res) => {
  sendPdf(res, await portalReceiptPdf(req.patient, req.params.id));
});
router.get('/plans/:id', requirePatient, async (req, res) => {
  res.json(await portalPlan(req.patient, req.params.id));
});
router.post('/plans/:id', requirePatient, async (req, res) => {
  res.json(await decidePlan(req.patient, req.params.id, req.body, clientIp(req)));
});
router.get('/records/forms/:id', requirePatient, async (req, res) => {
  res.json(await signedForm(req.patient, req.params.id));
});
router.get('/records/visits/:id', requirePatient, async (req, res) => {
  res.json(await visitSummary(req.patient, req.params.id));
});
router.get('/records/lab/:id', requirePatient, async (req, res) => {
  res.json(await sharedResult(req.patient, req.params.id, clientIp(req)));
});
router.get('/records/documents/:id', requirePatient, async (req, res) => {
  const { d, buf } = await sharedDocument(req.patient, req.params.id, clientIp(req));
  sendDocument(res, d, buf, req.query.download === '1');
});

router.post('/records/documents', requirePatient, async (req, res) => {
  await takeFile(req, res);
  res.status(201).json(await sendFromPatient(req.patient, req.file, req.body, clientIp(req)));
});
router.get('/records/letters/:id', requirePatient, async (req, res) => {
  res.json(await sharedLetter(req.patient, req.params.id));
});

// ---------------------------------------------------------------- notifications
router.get('/notifications', requirePatient, async (req, res) => {
  res.json(await patientNotifications(req.patient, req.query));
});
router.get('/notifications/stream', requirePatient, (req, res) => openStream(req, res, `patient:${req.patient.id}`, () => patientStillIn(req)));
router.post('/notifications/read', requirePatient, async (req, res) => {
  res.json(await markPatientRead(req.patient, req.body));
});
router.put('/notifications/settings', requirePatient, async (req, res) => {
  res.json(await savePatientGroups(req.patient, req.body));
});

// ---------------------------------------------------------------- questions to the clinic, the visit day and after
router.get('/messages', requirePatient, async (req, res) => {
  res.json(await myQuestions(req.patient));
});
router.post('/messages', requirePatient, async (req, res) => {
  res.status(201).json(await ask(req.patient, req.body, clientIp(req)));
});
router.post('/messages/read', requirePatient, async (req, res) => {
  res.json(await questionsRead(req.patient, req.body));
});
router.post('/bookings/:id/arrival', requirePatient, async (req, res) => {
  res.json(await sayArrival(req.patient, req.params.id, req.body, clientIp(req)));
});
router.post('/bookings/:id/feedback', requirePatient, async (req, res) => {
  res.status(201).json(await giveFeedback(req.patient, req.params.id, req.body, clientIp(req)));
});

// A payment link sent by the clinic: no account needed.
router.get('/pay/:token', async (req, res) => {
  res.json({ link: await payPage(req.params.token) });
});
router.post('/pay/:token', async (req, res) => {
  res.json(await payLink(req.params.token));
});

// The test payment provider's checkout (development only). A real provider calls a signed webhook instead.
router.get('/test-gateway/:id', async (req, res) => {
  res.json({ payment: await testCheckout(req.params.id) });
});
router.post('/test-gateway/:id', async (req, res) => {
  if (config.isProd) throw new HttpError(404, 'NOT_FOUND', 'Unknown API route.');
  const outcome = ['paid', 'failed', 'pending'].includes(req.body?.outcome) ? req.body.outcome : null;
  if (!outcome) throw new HttpError(422, 'VALIDATION', 'Choose an outcome.');
  res.json(await paymentEvent(req.params.id, outcome, `test_${Date.now()}`));
});

export default router;
