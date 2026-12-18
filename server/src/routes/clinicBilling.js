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
