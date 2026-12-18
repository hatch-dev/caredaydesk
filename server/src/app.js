import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { config, SERVER_ROOT } from './config.js';
import { errorHandler, HttpError } from './lib/http.js';
import { csrfGuard, requireAdmin } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import inviteRoutes from './routes/invites.js';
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

  app.use(helmet());
  app.use(express.json({ limit: '200kb' }));
  app.use(cookieParser());

  // Uploaded logos: never executable, even SVGs opened directly.
  app.use(
    '/uploads',
    (_req, res, next) => {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      next();
    },
    express.static(UPLOADS_DIR, { fallthrough: false, maxAge: '1d' }),
  );

  const limiter = (limit) =>
    rateLimit({
      windowMs: 15 * 60_000,
      limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait a few minutes and try again.' } },
    });

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api', csrfGuard);
  app.use('/api/auth', limiter(100), authRoutes);
  app.use('/api/invites', limiter(60), inviteRoutes);
  app.use('/api', limiter(1000), geoRoutes);
  // The patient portal: browsing and booking (no sign-in), then the patient's own bookings and profile.
  app.use('/api/portal/auth', limiter(60));
  app.use('/api/portal', limiter(1500), portalRoutes);
  // The clinic app: /api/clinic/<clinic slug>/...
  app.use('/api/clinic/:slug', loadClinic);
  app.use('/api/clinic/:slug/auth', limiter(100), clinicAuthRoutes);
  app.use('/api/clinic/:slug', clinicWorkspaceRoutes);
  app.use('/api', requireAdmin, draftRoutes, clinicRoutes, platformRoutes);
  app.use('/api', () => {
    throw new HttpError(404, 'NOT_FOUND', 'Unknown API route.');
  });

  // Production: serve the built React app.
  const dist = path.resolve(SERVER_ROOT, '..', 'client', 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false }));
    app.get('/{*splat}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
