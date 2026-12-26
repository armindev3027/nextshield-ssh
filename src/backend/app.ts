import express from 'express';
import path from 'path';
import { getConfig } from './config';
import { getDb } from './db';
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import serverRoutes from './routes/servers';
import groupRoutes from './routes/groups';
import sessionRoutes from './routes/sessions';
import systemRoutes from './routes/system';
import planRoutes from './routes/plans';

export const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Create the Express application with security headers, all /api/* routes,
 * JSON 404 handling for unknown API paths, and safe error handling.
 * Frontend static/Vite middleware is attached separately by server.ts so tests
 * and callers can mount the API cleanly without Vite overhead.
 */
export function createApiApp(): express.Express {
  const config = getConfig();
  getDb();

  const app = express();

  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  // Security response headers
  app.use((req, res, next) => {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (config.isProduction) {
      res.setHeader('Content-Security-Policy', PRODUCTION_CSP);
    }
    if (req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Mount API routes
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/servers', serverRoutes);
  app.use('/api/groups', groupRoutes);
  app.use('/api/sessions', sessionRoutes);
  app.use('/api/system', systemRoutes);
  app.use('/api/plans', planRoutes);

  // Return JSON 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  // Never leak stack traces or internal parser errors on malformed JSON/runtime exceptions
  app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid request payload.' });
      return;
    }
    console.error('[Server Error]', err?.message || err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

/**
 * Attach Vite dev middleware in development, or serve the built SPA bundle
 * strictly from dist/public (never exposing dist/server.cjs or sourcemaps).
 */
export async function attachFrontend(app: express.Express): Promise<void> {
  const config = getConfig();
  if (!config.isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const publicDir = path.join(process.cwd(), 'dist', 'public');
    app.use(express.static(publicDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(publicDir, 'index.html'));
    });
  }
}
