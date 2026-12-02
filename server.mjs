import { fileURLToPath } from 'node:url';
import { createApp } from './src/app.mjs';

const instance = createApp();
const { app, config, logger, closeResources } = instance;

export { app, createApp };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = app.listen(config.port, () => {
    logger.info('server_started', {
      port: config.port,
      environment: config.nodeEnv,
      url: `http://localhost:${config.port}`
    });
  });

  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('server_shutting_down', { signal });

    const forceTimer = setTimeout(() => {
      logger.error('forced_shutdown_timeout');
      closeResources();
      process.exit(1);
    }, 10000);
    forceTimer.unref?.();

    server.close(() => {
      closeResources();
      logger.info('server_stopped');
      process.exit(0);
    });
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
