// Audit & data API of the clinic app (A05), mounted at /api/clinic/:slug after sign-in. audit.view to read the trail
// and handle patients' data requests; clinic setup to change the security and retention settings. Nothing here
// changes or deletes audit entries.
import { Router } from 'express';
import { query } from '../db.js';
import { clientIp } from '../lib/http.js';
import { requireSetupRole } from '../middleware/clinicAuth.js';
import { auditDataPage, auditTrail, exportTrail, handleDataRequest, saveDataSettings } from '../services/auditData.js';
import { decideSupport } from '../services/supportAccess.js';

const router = Router({ mergeParams: true });
const fresh = async (req) => (await query('SELECT * FROM clinics WHERE id = $1', [req.clinic.id])).rows[0];
const ctx = async (req) => ({ clinic: await fresh(req), user: req.clinicUser, ip: clientIp(req) });

router.get('/audit', async (req, res) => {
  res.json(await auditTrail(req.clinic, req.clinicUser, req.query));
});
router.post('/audit/export', async (req, res) => {
  res.json(await exportTrail(await ctx(req), req.body ?? {}));
});
router.get('/audit/data', async (req, res) => {
  res.json(await auditDataPage(await fresh(req), req.clinicUser));
});
router.put('/audit/data', requireSetupRole, async (req, res) => {
  res.json(await saveDataSettings(await ctx(req), req.body));
});
router.post('/audit/requests/:accountId/handle', async (req, res) => {
  res.json(await handleDataRequest(await ctx(req), req.params.accountId, req.body));
});

router.post('/support-access/:requestId', async (req, res) => {
  res.json(await decideSupport(await ctx(req), req.params.requestId, req.body));
});

export default router;
