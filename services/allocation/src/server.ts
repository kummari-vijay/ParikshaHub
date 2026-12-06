import express, { type Express } from 'express';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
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
import { AdmitCardRepository } from './repositories/admit-card-repository.js';
import {
  ADMIT_CARD_QUEUE_NAME,
  AdmitCardService,
  type AdmitCardJobPayload,
  type AdmitCardQueue,
  type CacheAndRateLimiter,
} from './services/admit-card-service.js';
import { S3ObjectStorage, type ObjectStorage } from './services/object-storage.js';
import { RedisCacheAndRateLimiter } from './services/redis-cache.js';
import { AdmitCardController } from './controllers/admit-card-controller.js';
import { createAdmitCardRouter } from './routes/admit-card-routes.js';

const SERVICE_NAME = 'allocation-service';
const PORT = Number(process.env['ALLOCATION_PORT'] ?? 3002);
const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://redis:6379';
const logger = createLogger(SERVICE_NAME);

export interface AllocationAppDeps {
  db?: SqlExecutor & TransactionRunner;
  clock?: Clock;
  storage?: ObjectStorage;
  cache?: CacheAndRateLimiter;
  queue?: AdmitCardQueue;
}

export function createApp(deps: AllocationAppDeps = {}): {
  app: Express;
  service: AllocationService;
  admitCardService: AdmitCardService;
  cleanup: () => Promise<void>;
} {
  const clock = deps.clock ?? new SystemClock();
  const executor = deps.db ?? db;

  const redis = deps.cache && deps.queue ? null : new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: null });
  const cache = deps.cache ?? new RedisCacheAndRateLimiter(redis!);
  const storage = deps.storage ?? new S3ObjectStorage();
  const queue: AdmitCardQueue | undefined =
    deps.queue ??
    (redis
      ? new Queue<AdmitCardJobPayload>(ADMIT_CARD_QUEUE_NAME, {
          connection: redis,
        })
      : undefined);

  const repo = new AllocationRepository(executor);
  const service = new AllocationService(repo, clock, logger);
  const controller = new AllocationController(service);

  const admitRepo = new AdmitCardRepository(executor);
  const admitCardService = new AdmitCardService(admitRepo, storage, cache, clock, logger, queue);
  const admitController = new AdmitCardController(admitCardService);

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
  app.use(createAdmitCardRouter(admitController));
  app.use(errorHandler);

  const cleanup = async () => {
    if (redis) {
      await redis.quit();
    }
  };

  return { app, service, admitCardService, cleanup };
}

const isMain = process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts');
if (isMain) {
  const { app, cleanup } = createApp();
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, `${SERVICE_NAME} listening`);
  });
  registerGracefulShutdown(server, logger, async () => {
    await cleanup();
    await pool.end();
  });
}
