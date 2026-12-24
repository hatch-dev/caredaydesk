// Billing API of the clinic app (Invoices list, B03 credit notes and refunds, B04 collections and close of day),
// mounted at /api/clinic/:slug after sign-in. billing.invoices (view / full) to see and request; billing.refunds to
// approve refunds, reconcile payments and close the day.
import { Router } from 'express';
import { query } from '../db.js';
import { HttpError, clientIp } from '../lib/http.js';
import { isUuid } from '../services/overview.js';
import {
  closeDay, collections, decideCreditNote, flagMismatch, invoicePayments, listInvoices, payOutRefund, reconcile, refundsPage, requestCreditNote,
} from '../services/billing.js';
import { getInvoice, invoiceForm, linkInvoice, payInvoice, raiseInvoice } from '../services/invoices.js';

const router = Router({ mergeParams: true });
for (const name of ['invoiceId', 'creditNoteId']) {
  router.param(name, (_req, _res, next, id) => {
    if (!isUuid(id)) throw new HttpError(404, 'NOT_FOUND', "That item doesn't exist.");
    next();
  });
}
const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = async (req) => ({ clinic: await fresh(req), user: req.clinicUser, ip: clientIp(req) });

router.get('/invoices', async (req, res) => {
  res.json(await listInvoices(req.clinic, req.clinicUser, req.query));
});
// An invoice outside a visit, from the patient record.
router.get('/patients/:patientId/new-invoice', async (req, res) => {
  res.json(await invoiceForm(req.clinic, req.clinicUser, req.params.patientId));
});
router.post('/patients/:patientId/invoices', async (req, res) => {
  res.status(201).json(await raiseInvoice(await ctx(req), req.params.patientId, req.body));
});
router.get('/invoices/:invoiceId', async (req, res) => {
  res.json(await getInvoice(await fresh(req), req.clinicUser, req.params.invoiceId));
});
router.post('/invoices/:invoiceId/payments', async (req, res) => {
  res.json(await payInvoice(await ctx(req), req.params.invoiceId, req.body));
});
router.post('/invoices/:invoiceId/pay-link', async (req, res) => {
  res.json(await linkInvoice(await ctx(req), req.params.invoiceId));
});
router.get('/invoices/:invoiceId/payments', async (req, res) => {
  res.json(await invoicePayments(req.clinic, req.clinicUser, req.params.invoiceId));
});
router.get('/refunds', async (req, res) => {
  res.json(await refundsPage(req.clinic, req.clinicUser));
});
router.post('/credit-notes', async (req, res) => {
  res.status(201).json(await requestCreditNote(await ctx(req), req.body));
});
router.post('/credit-notes/:creditNoteId/decide', async (req, res) => {
  res.json(await decideCreditNote(await ctx(req), req.params.creditNoteId, req.body));
});
router.post('/credit-notes/:creditNoteId/pay-out', async (req, res) => {
  res.json(await payOutRefund(await ctx(req), req.params.creditNoteId, req.body));
});
router.get('/collections', async (req, res) => {
  res.json(await collections(await fresh(req), req.clinicUser, req.query));
});
router.post('/collections/reconcile', async (req, res) => {
  res.json(await reconcile(await ctx(req), req.body));
});
router.post('/collections/mismatch', async (req, res) => {
  res.json(await flagMismatch(await ctx(req), req.body));
});
router.post('/collections/close', async (req, res) => {
  res.json(await closeDay(await ctx(req), req.body));
});

export default router;
