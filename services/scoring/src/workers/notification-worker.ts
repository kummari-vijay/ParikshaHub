import express from 'express';
import {
  createHealthRouter,
  createLogger,
  registerGracefulShutdown,
} from '@parikshahub/shared';
import { checkDbReady, pool } from '../db.js';

const WORKER_NAME = 'notification-worker';
const HEALTH_PORT = Number(process.env['WORKER_HEALTH_PORT'] ?? 3104);
const logger = createLogger(WORKER_NAME);

const app = express();
app.use(createHealthRouter(WORKER_NAME, checkDbReady));

const server = app.listen(HEALTH_PORT, () => {
  logger.info({ port: HEALTH_PORT }, `${WORKER_NAME} health server listening`);
});

registerGracefulShutdown(server, logger, async () => {
  await pool.end();
});
