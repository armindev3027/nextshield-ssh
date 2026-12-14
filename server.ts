import 'dotenv/config';
import express from 'express';
import path from 'path';
import { getConfig } from './src/backend/config';
import { getDb } from './src/backend/db';
import authRoutes from './src/backend/routes/auth';
import userRoutes from './src/backend/routes/users';
import serverRoutes from './src/backend/routes/servers';
import groupRoutes from './src/backend/routes/groups';
import sessionRoutes from './src/backend/routes/sessions';
import systemRoutes from './src/backend/routes/system';
import { startScheduler, stopScheduler } from './src/backend/services/Scheduler';
import { nodeExecutor } from './src/backend/services/NodeExecutor';

async function startServer() {
  const config = getConfig();
  getDb();

  const app = express();

  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  const productionCsp = [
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

  // Security response headers
  app.use((req, res, next) => {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (config.isProduction) {
      res.setHeader('Content-Security-Policy', productionCsp);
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

  // Vite dev middleware or production static build
  if (!config.isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  startScheduler();

  const server = app.listen(config.port, config.host, () => {
    console.log(`NextShield SSH server running on http://${config.host}:${config.port}`);
  });

  const shutdown = () => {
    stopScheduler();
    nodeExecutor.disposeAll();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch(err => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
