import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { config, SERVER_ROOT } from './config.js';
import { errorHandler, HttpError } from './lib/http.js';
import { csrfGuard, requireAdmin } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import inviteRoutes from './routes/invites.js';
import { publicSelfRegistration } from './routes/selfRegistration.js';
import draftRoutes, { UPLOADS_DIR } from './routes/drafts.js';
import clinicRoutes from './routes/clinics.js';
import platformRoutes from './routes/platform.js';
import geoRoutes from './routes/geo.js';
import clinicAuthRoutes from './routes/clinicAuth.js';
import clinicWorkspaceRoutes from './routes/clinicWorkspace.js';
import { loadClinic } from './middleware/clinicAuth.js';
import portalRoutes from './routes/portal.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  // Every route sits under BASE_PATH (empty when the app is at the root of its domain).
  const site = express.Router();
  app.use(config.basePath || '/', site);

  // Helmet's defaults, plus blob: images: a logo or photo is previewed from the chosen file before it is uploaded.
  site.use(helmet({ contentSecurityPolicy: { directives: { 'img-src': ["'self'", 'data:', 'blob:'] } } }));
  // The logo in emails is loaded by mail apps from their own sites: let any site show it.
  site.use('/email-logo.png', (_req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  });
  // Text (JS, CSS, JSON) travels at about a quarter of its size. Live streams are left alone: they say no-transform.
  site.use(compression());
  site.use(express.json({ limit: '200kb' }));
  site.use(cookieParser());

  // Uploaded logos: never executable, even SVGs opened directly.
  site.use(
    '/uploads',
    (_req, res, next) => {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      next();
    },
    express.static(UPLOADS_DIR, { fallthrough: false, maxAge: '1d' }),
  );

  // Per IP address. Everyone in a clinic usually shares one, so each panel has its own allowance (see below).
  const limiter = (limit, skip = () => false) =>
    rateLimit({
      windowMs: 15 * 60_000,
      limit,
      skip,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait a few minutes and try again.' } },
    });

  site.get('/api/health', (_req, res) => res.json({ ok: true }));
  site.use('/api', csrfGuard);
  site.use('/api/auth', limiter(100), authRoutes);
  site.use('/api/invites', limiter(120), inviteRoutes);
  // The clinic app and the portal have their own limits: counted here too, a busy front desk (several people behind one
  // address, each page a few requests) would use this one up and lock the whole clinic out.
  const hasOwnLimit = (req) => /^\/(clinic|portal)\//.test(req.path);
  site.use('/api', limiter(1000, hasOwnLimit), geoRoutes);
  // The patient portal: browsing and booking (no sign-in), then the patient's own bookings and profile.
  site.use('/api/portal/auth', limiter(60));
  site.use('/api/portal/register', limiter(60), publicSelfRegistration);
  site.use('/api/portal/pay', limiter(120));
  site.use('/api/portal/c/:slug/urgent', limiter(20, (req) => req.method === 'GET'));
  site.use('/api/portal/c/:slug/waitlist', limiter(20));
  site.use('/api/portal/holds/:id/email-code', limiter(40));
  site.use('/api/portal', limiter(1500), portalRoutes);
  // The clinic app: /api/clinic/<clinic slug>/...
  site.use('/api/clinic/:slug', limiter(6000), loadClinic);
  // Sign-in attempts are limited tightly; asking "am I signed in?" (once per page load) isn't an attempt.
  const isSessionCheck = (req) => req.method === 'GET' && req.path === '/session';
  site.use('/api/clinic/:slug/auth', limiter(100, isSessionCheck), clinicAuthRoutes);
  site.use('/api/clinic/:slug', clinicWorkspaceRoutes);
  site.use('/api', requireAdmin, draftRoutes, clinicRoutes, platformRoutes);
  site.use('/api', () => {
    throw new HttpError(404, 'NOT_FOUND', 'Unknown API route.');
  });

  // Production: serve the built React app.
  const dist = path.resolve(SERVER_ROOT, '..', 'client', 'dist');
  if (fs.existsSync(dist)) {
    // Built files carry a hash of their content in the name: a browser that has one never needs to ask for it again.
    site.use('/assets', express.static(path.join(dist, 'assets'), { index: false, immutable: true, maxAge: '1y' }));
    site.use(express.static(dist, { index: false }));
    site.get('/{*splat}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  site.use(errorHandler);
  return app;
}
