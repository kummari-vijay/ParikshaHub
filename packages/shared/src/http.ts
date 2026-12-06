import { Router } from 'express';
import type { Server } from 'node:http';
import type { Logger } from './logger.js';

export type ReadinessCheck = () => Promise<boolean>;

export function createHealthRouter(
  serviceName: string,
  checkReady: ReadinessCheck = async () => true,
): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', service: serviceName });
  });

  router.get('/ready', async (_req, res) => {
    try {
      const ready = await checkReady();
      if (!ready) {
        res.status(503).json({ status: 'not_ready', service: serviceName });
        return;
      }
      res.status(200).json({ status: 'ready', service: serviceName });
    } catch {
      res.status(503).json({ status: 'not_ready', service: serviceName });
    }
  });

  return router;
}

export function registerGracefulShutdown(
  server: Server,
  logger: Logger,
  onShutdown?: () => Promise<void>,
): void {
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Received shutdown signal, closing gracefully');

    server.close(async (err) => {
      if (err) {
        logger.error({ err }, 'Error closing HTTP server');
        process.exit(1);
      }
      if (onShutdown) {
        try {
          await onShutdown();
        } catch (cleanupErr) {
          logger.error({ err: cleanupErr }, 'Error during shutdown cleanup');
          process.exit(1);
        }
      }
      logger.info('Graceful shutdown complete');
      process.exit(0);
    });

    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}
