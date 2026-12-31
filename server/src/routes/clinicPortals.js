// The Lab, Pharmacy and Finance portals and referrals, mounted at /api/clinic/:slug after sign-in. Each service checks
// that the module is on and what the person's role allows (lab.*, pharmacy.*, finance.*, clinical.*).
import { Router } from 'express';
import { query } from '../db.js';
import { sendDocument } from '../lib/documentStore.js';
import { HttpError, clientIp } from '../lib/http.js';
import { isUuid } from '../lib/records.js';
import { takeFile } from '../lib/takeFile.js';
import {
  acceptOrder, addReport, amendOrder, cancelOrder, checkOrder, collectSamples, createOrder, enterResults, getOrder, listOrders, listTests, openReport, orderForm, rejectOrder, rejectSample, removeReport, reviewOrder, saveTest, shareOrder,
} from '../services/lab.js';
import { exportLabFinance, labFinance, recordPayout, removePayout } from '../services/labFinance.js';
import { batchesFor, cancelPrescription, closePrescription, dispense, getPrescription, listPrescriptions, takeBack } from '../services/pharmacy.js';
import {
  actOnPurchaseOrder, addBatch, adjustBatch, getPurchaseOrder, listPurchaseOrders, listSuppliers, medicineDetail, poForm, receiveGoods, saveMedicine, savePurchaseOrder, saveSupplier, searchMedicines, stockList,
} from '../services/stock.js';
import { approvals, attachFile, decideExpense, financeSummary, listExpenses, openFile, saveExpense } from '../services/expenses.js';
import { searchRecords } from '../services/search.js';
import { actOnReferral, createReferral, listReferrals, referralForm, referralLetter } from '../services/referrals.js';

const router = Router({ mergeParams: true });
for (const name of ['patientId', 'orderId', 'testId', 'sampleId', 'documentId', 'rxId', 'medicineId', 'batchId', 'supplierId', 'poId', 'expenseId', 'referralId', 'payoutId']) {
  router.param(name, (_req, _res, next, id) => {
    if (!isUuid(id)) throw new HttpError(404, 'NOT_FOUND', "That item doesn't exist.");
    next();
  });
}
// Every request reads the clinic again: a module may have just been turned off.
const ctx = async (req) => ({ clinic: (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0], user: req.clinicUser, ip: clientIp(req) });
const get = (path, fn) => router.get(path, async (req, res) => res.json(await fn(await ctx(req), req)));
const send = (method, path, fn, status = 200) => router[method](path, async (req, res) => res.status(status).json(await fn(await ctx(req), req)));

// The top bar's search beside patients: invoices, lab orders, prescriptions, purchase orders and medicines.
get('/search', (c, req) => searchRecords(c.clinic, c.user, req.query.q));

// ---------------------------------------------------------------- lab
get('/lab/tests', (c) => listTests(c.clinic, c.user));
send('post', '/lab/tests', (c, req) => saveTest(c, null, req.body), 201);
send('put', '/lab/tests/:testId', (c, req) => saveTest(c, req.params.testId, req.body));
get('/lab/finance', (c, req) => labFinance(c.clinic, c.user, req.query));
send('post', '/lab/finance/export', (c, req) => exportLabFinance(c, req.body));
send('post', '/lab/finance/payouts', (c, req) => recordPayout(c, req.body), 201);
send('post', '/lab/finance/payouts/:payoutId/remove', (c, req) => removePayout(c, req.params.payoutId, req.body));
get('/lab/orders', (c, req) => listOrders(c.clinic, c.user, req.query, c.ip));
get('/lab/orders/:orderId', (c, req) => getOrder(c, req.params.orderId));
get('/patients/:patientId/lab-form', (c, req) => orderForm(c.clinic, c.user, req.params.patientId));
send('post', '/patients/:patientId/lab-orders', (c, req) => createOrder(c, req.params.patientId, req.body), 201);
for (const [path, fn] of Object.entries({ accept: acceptOrder, reject: rejectOrder, cancel: cancelOrder, samples: collectSamples, results: enterResults, check: checkOrder, amend: amendOrder, review: reviewOrder, share: shareOrder })) {
  send('post', `/lab/orders/:orderId/${path}`, (c, req) => fn(c, req.params.orderId, req.body));
}
send('post', '/lab/orders/:orderId/samples/:sampleId/reject', (c, req) => rejectSample(c, req.params.orderId, req.params.sampleId, req.body));
router.post('/lab/orders/:orderId/reports', async (req, res) => {
  await takeFile(req, res);
  res.status(201).json(await addReport(await ctx(req), req.params.orderId, req.file, req.body));
});
router.get('/lab/orders/:orderId/reports/:documentId', async (req, res) => {
  const { d, buf } = await openReport(await ctx(req), req.params.orderId, req.params.documentId);
  sendDocument(res, d, buf, req.query.download === '1');
});
send('delete', '/lab/orders/:orderId/reports/:documentId', (c, req) => removeReport(c, req.params.orderId, req.params.documentId));

// ---------------------------------------------------------------- prescriptions and dispensing
get('/prescriptions', (c, req) => listPrescriptions(c.clinic, c.user, req.query));
get('/prescriptions/:rxId', (c, req) => getPrescription(c, req.params.rxId));
for (const [path, fn] of Object.entries({ dispense, close: closePrescription, 'take-back': takeBack, cancel: cancelPrescription })) {
  send('post', `/prescriptions/:rxId/${path}`, (c, req) => fn(c, req.params.rxId, req.body));
}
get('/medicines/search', (c, req) => searchMedicines(c.clinic, c.user, req.query.q));
get('/medicines/:medicineId/batches', (c, req) => batchesFor(c.clinic, c.user, req.params.medicineId));

// ---------------------------------------------------------------- stock, suppliers, purchase orders
get('/stock', (c, req) => stockList(c.clinic, c.user, req.query));
send('post', '/stock', (c, req) => saveMedicine(c, null, req.body), 201);
send('post', '/stock/batches/:batchId/adjust', (c, req) => adjustBatch(c, req.params.batchId, req.body));
get('/stock/:medicineId', (c, req) => medicineDetail(c.clinic, c.user, req.params.medicineId));
send('put', '/stock/:medicineId', (c, req) => saveMedicine(c, req.params.medicineId, req.body));
send('post', '/stock/:medicineId/batches', (c, req) => addBatch(c, req.params.medicineId, req.body), 201);
get('/suppliers', (c) => listSuppliers(c.clinic, c.user));
send('post', '/suppliers', (c, req) => saveSupplier(c, null, req.body), 201);
send('put', '/suppliers/:supplierId', (c, req) => saveSupplier(c, req.params.supplierId, req.body));
get('/purchase-orders', (c, req) => listPurchaseOrders(c.clinic, c.user, req.query));
get('/purchase-orders/form', (c) => poForm(c.clinic, c.user));
send('post', '/purchase-orders', (c, req) => savePurchaseOrder(c, null, req.body), 201);
get('/purchase-orders/:poId', (c, req) => getPurchaseOrder(c.clinic, c.user, req.params.poId));
send('put', '/purchase-orders/:poId', (c, req) => savePurchaseOrder(c, req.params.poId, req.body));
send('post', '/purchase-orders/:poId/act', (c, req) => actOnPurchaseOrder(c, req.params.poId, req.body));
send('post', '/purchase-orders/:poId/receive', (c, req) => receiveGoods(c, req.params.poId, req.body));

// ---------------------------------------------------------------- expenses, approvals, the finance summary
get('/expenses', (c, req) => listExpenses(c.clinic, c.user, req.query));
send('post', '/expenses', (c, req) => saveExpense(c, null, req.body), 201);
send('put', '/expenses/:expenseId', (c, req) => saveExpense(c, req.params.expenseId, req.body));
send('post', '/expenses/:expenseId/decide', (c, req) => decideExpense(c, req.params.expenseId, req.body));
router.post('/expenses/:expenseId/file', async (req, res) => {
  await takeFile(req, res);
  res.status(201).json(await attachFile(await ctx(req), req.params.expenseId, req.file));
});
router.get('/expenses/:expenseId/file', async (req, res) => {
  const { d, buf } = await openFile(await ctx(req), req.params.expenseId);
  sendDocument(res, d, buf, req.query.download === '1');
});
get('/approvals', (c) => approvals(c.clinic, c.user));
get('/finance/summary', (c, req) => financeSummary(c.clinic, c.user, req.query));

// ---------------------------------------------------------------- referrals
get('/referrals', (c, req) => listReferrals(c.clinic, c.user, req.query));
get('/referrals/:referralId/letter', (c, req) => referralLetter(c.clinic, c.user, req.params.referralId, c.ip));
get('/patients/:patientId/referral-form', (c, req) => referralForm(c.clinic, c.user, req.params.patientId));
send('post', '/patients/:patientId/referrals', (c, req) => createReferral(c, req.params.patientId, req.body), 201);
send('post', '/referrals/:referralId/act', (c, req) => actOnReferral(c, req.params.referralId, req.body));

export default router;
