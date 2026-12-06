import express, { type Express } from 'express';
import {
  SystemClock,
  createHealthRouter,
  createLogger,
  errorHandler,
  registerGracefulShutdown,
  traceMiddleware,
  type Clock,
  type SqlExecutor,
  type TransactionRunner,
} from '@parikshahub/shared';
import { checkDbReady, db, pool } from './db.js';
import { AllocationRepository } from './repositories/allocation-repository.js';
import { AllocationService } from './services/allocation-service.js';
import { AllocationController } from './controllers/allocation-controller.js';
import { createAllocationRouter } from './routes/allocation-routes.js';

const SERVICE_NAME = 'allocation-service';
const PORT = Number(process.env['ALLOCATION_PORT'] ?? 3002);
const logger = createLogger(SERVICE_NAME);

export interface AllocationAppDeps {
  db?: SqlExecutor & TransactionRunner;
  clock?: Clock;
}

export function createApp(deps: AllocationAppDeps = {}): {
  app: Express;
  service: AllocationService;
} {
  const clock = deps.clock ?? new SystemClock();
  const executor = deps.db ?? db;
  const repo = new AllocationRepository(executor);
  const service = new AllocationService(repo, clock, logger);
  const controller = new AllocationController(service);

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

  app.use(createAllocationRouter(controller));
  app.use(errorHandler);
  return { app, service };
}

const isMain = process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts');
if (isMain) {
  const { app } = createApp();
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, `${SERVICE_NAME} listening`);
  });
  registerGracefulShutdown(server, logger, async () => {
    await pool.end();
  });
}
