import 'dotenv/config';
import { getConfig } from './src/backend/config';
import { attachFrontend, createApiApp } from './src/backend/app';
import { startScheduler, stopScheduler } from './src/backend/services/Scheduler';
import { nodeExecutor } from './src/backend/services/NodeExecutor';

async function startServer() {
  const config = getConfig();
  const app = createApiApp();
  await attachFrontend(app);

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
