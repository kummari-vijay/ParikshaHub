import express from 'express';
import { Redis } from 'ioredis';
import { Worker } from 'bullmq';
import {
  SystemClock,
  createHealthRouter,
  createLogger,
  extractTraceIdFromJob,
  registerGracefulShutdown,
} from '@parikshahub/shared';
import { checkDbReady, db, pool } from '../db.js';
import { AdmitCardRepository } from '../repositories/admit-card-repository.js';
import {
  ADMIT_CARD_QUEUE_NAME,
  AdmitCardService,
  type AdmitCardJobPayload,
} from '../services/admit-card-service.js';
import { S3ObjectStorage } from '../services/object-storage.js';
import { RedisCacheAndRateLimiter } from '../services/redis-cache.js';

const WORKER_NAME = 'admit-card-worker';
const HEALTH_PORT = Number(process.env['WORKER_HEALTH_PORT'] ?? 3101);
const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://redis:6379';
const logger = createLogger(WORKER_NAME);

const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const service = new AdmitCardService(
  new AdmitCardRepository(db),
  new S3ObjectStorage(),
  new RedisCacheAndRateLimiter(redis),
  new SystemClock(),
  logger,
);

const worker = new Worker<AdmitCardJobPayload>(
  ADMIT_CARD_QUEUE_NAME,
  async (job) => {
    const traceId = extractTraceIdFromJob(job.data);
    await service.generateForCandidate({
      candidateId: job.data.candidateId,
      version: job.data.version,
      traceId,
    });
  },
  {
    connection: redis,
    concurrency: 5,
  },
);

worker.on('failed', (job, err) => {
  logger.error({ jobId: job?.id, err }, 'Admit card job failed');
});

const app = express();
app.use(createHealthRouter(WORKER_NAME, checkDbReady));

const server = app.listen(HEALTH_PORT, () => {
  logger.info({ port: HEALTH_PORT }, `${WORKER_NAME} health server and BullMQ worker listening`);
});

registerGracefulShutdown(server, logger, async () => {
  await worker.close();
  await redis.quit();
  await pool.end();
});
