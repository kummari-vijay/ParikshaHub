import express, { type Express } from 'express';
import {
  TRACE_HEADER,
  createHealthRouter,
  createLogger,
  errorHandler,
  registerGracefulShutdown,
  traceMiddleware,
} from '@parikshahub/shared';
import { checkDbReady, pool } from './db.js';

const SERVICE_NAME = 'scoring-service';
const PORT = Number(process.env['SCORING_PORT'] ?? 3003);
const PAYMENTS_URL = process.env['PAYMENTS_SERVICE_URL'] ?? 'http://payments-service:3001';
const ALLOCATION_URL = process.env['ALLOCATION_SERVICE_URL'] ?? 'http://allocation-service:3002';
const logger = createLogger(SERVICE_NAME);

export function createApp(): Express {
  const app = express();
  app.use(express.json());
  app.use(traceMiddleware);

  app.use(createHealthRouter(SERVICE_NAME, checkDbReady));

  app.get('/api/v1/hello', (req, res) => {
    logger.info({ traceId: req.traceId }, 'Hello from scoring-service');
    res.json({
      service: SERVICE_NAME,
      message: 'Hello from scoring-service',
      traceId: req.traceId,
    });
  });

  app.get('/api/v1/hello-chain', async (req, res, next) => {
    try {
      const headers = { [TRACE_HEADER]: req.traceId };
      const [paymentsRes, allocationRes] = await Promise.all([
        fetch(`${PAYMENTS_URL}/api/v1/hello`, { headers }),
        fetch(`${ALLOCATION_URL}/api/v1/hello`, { headers }),
      ]);
      const payments = await paymentsRes.json();
      const allocation = await allocationRes.json();
      res.json({
        traceId: req.traceId,
        chain: [
          payments,
          allocation,
          { service: SERVICE_NAME, message: 'Hello from scoring-service', traceId: req.traceId },
        ],
      });
    } catch (err) {
      next(err);
    }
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
