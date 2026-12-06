import express, { type Express } from 'express';
import { Redis } from 'ioredis';
import {
  SystemClock,
  TRACE_HEADER,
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
import { ScanIngestRepository } from './repositories/scan-ingest-repository.js';
import { ScanIngestService } from './services/scan-ingest-service.js';
import { S3ScanObjectStorage, type ScanObjectStorage } from './services/scan-storage.js';
import { ScanIngestController } from './controllers/scan-ingest-controller.js';
import { createScanIngestRouter } from './routes/scan-ingest-routes.js';
import { ScoringRepository } from './repositories/scoring-repository.js';
import { ScoringService } from './services/scoring-service.js';
import { ScoringController } from './controllers/scoring-controller.js';
import { createScoringRouter } from './routes/scoring-routes.js';
import { ResultsService, type ResultCache } from './services/results-service.js';
import { ResultsController } from './controllers/results-controller.js';
import { createResultsRouter } from './routes/results-routes.js';

const SERVICE_NAME = 'scoring-service';
const PORT = Number(process.env['SCORING_PORT'] ?? 3003);
const PAYMENTS_URL = process.env['PAYMENTS_SERVICE_URL'] ?? 'http://payments-service:3001';
const ALLOCATION_URL = process.env['ALLOCATION_SERVICE_URL'] ?? 'http://allocation-service:3002';
const logger = createLogger(SERVICE_NAME);

export interface ScoringAppDeps {
  db?: SqlExecutor & TransactionRunner;
  storage?: ScanObjectStorage;
  cache?: ResultCache;
  clock?: Clock;
}

export function createApp(deps: ScoringAppDeps = {}): {
  app: Express;
  scanIngestService: ScanIngestService;
  scoringService: ScoringService;
  resultsService: ResultsService;
} {
  const clock = deps.clock ?? new SystemClock();
  const executor = deps.db ?? db;
  const storage = deps.storage ?? new S3ScanObjectStorage();
  const redis = deps.cache
    ? null
    : new Redis(process.env['REDIS_URL'] ?? 'redis://redis:6379', {
        lazyConnect: true,
        maxRetriesPerRequest: null,
      });
  const cache: ResultCache = deps.cache ?? {
    async get(key) {
      return redis!.get(key);
    },
    async set(key, value, ttl) {
      await redis!.set(key, value, 'EX', ttl);
    },
    async incrWithTtl(key, ttl) {
      const c = await redis!.incr(key);
      if (c === 1) await redis!.expire(key, ttl);
      return c;
    },
  };

  const scanRepo = new ScanIngestRepository(executor);
  const scanIngestService = new ScanIngestService(scanRepo, storage, clock, logger);
  const scanController = new ScanIngestController(scanIngestService);

  const scoringRepo = new ScoringRepository(executor);
  const scoringService = new ScoringService(scoringRepo, clock, logger);
  const scoringController = new ScoringController(scoringService);

  const resultsService = new ResultsService(executor, cache, clock, logger);
  const resultsController = new ResultsController(resultsService);

  const app = express();
  app.use(express.json({ limit: '10mb' }));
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

  app.use(createScanIngestRouter(scanController));
  app.use(createScoringRouter(scoringController));
  app.use(createResultsRouter(resultsController));
  app.use(errorHandler);
  return { app, scanIngestService, scoringService, resultsService };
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
