import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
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
  getDb();

  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  // Basic hardening headers compatible with embedded previews
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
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
  if (process.env.NODE_ENV !== 'production') {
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

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nexus Connect server running on http://0.0.0.0:${PORT}`);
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
