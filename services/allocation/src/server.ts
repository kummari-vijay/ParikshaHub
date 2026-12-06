import express, { type Express } from 'express';
import {
  createHealthRouter,
  createLogger,
  errorHandler,
  registerGracefulShutdown,
  traceMiddleware,
} from '@parikshahub/shared';
import { checkDbReady, pool } from './db.js';

const SERVICE_NAME = 'allocation-service';
const PORT = Number(process.env['ALLOCATION_PORT'] ?? 3002);
const logger = createLogger(SERVICE_NAME);

export function createApp(): Express {
  const app = express();
  app.use(express.json());
  app.use(traceMiddleware);

  app.use(createHealthRouter(SERVICE_NAME, checkDbReady));

  app.get('/api/v1/hello', (req, res) => {
    logger.info({ traceId: req.traceId }, 'Hello from allocation-service');
    res.json({
      service: SERVICE_NAME,
      message: 'Hello from allocation-service',
      traceId: req.traceId,
    });
  });

  app.use(errorHandler);
  return app;
}

const isMain = process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts');
if (isMain) {
  const app = createApp();
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, `${SERVICE_NAME} listening`);
  });
  registerGracefulShutdown(server, logger, async () => {
    await pool.end();
  });
}
