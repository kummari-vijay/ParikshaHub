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
import { PaymentsRepository } from './repositories/payments-repository.js';
import {
  HttpGatewayClient,
  PaymentsService,
  type GatewayClient,
} from './services/payments-service.js';
import { PaymentsController } from './controllers/payments-controller.js';
import { createPaymentsRouter } from './routes/payments-routes.js';

const SERVICE_NAME = 'payments-service';
const PORT = Number(process.env['PAYMENTS_PORT'] ?? 3001);
const GATEWAY_URL = process.env['PAYMENT_GATEWAY_URL'] ?? 'http://payment-gateway-sim:4001';
const CALLBACK_URL =
  process.env['PAYMENT_CALLBACK_URL'] ?? `http://payments-service:${PORT}/api/v1/payments/callback`;

const logger = createLogger(SERVICE_NAME);

export interface PaymentsAppDeps {
  db?: SqlExecutor & TransactionRunner;
  gateway?: GatewayClient;
  clock?: Clock;
}

export function createApp(deps: PaymentsAppDeps = {}): {
  app: Express;
  service: PaymentsService;
} {
  const clock = deps.clock ?? new SystemClock();
  const executor = deps.db ?? db;
  const gateway = deps.gateway ?? new HttpGatewayClient(GATEWAY_URL);

  const repo = new PaymentsRepository(executor);
  const service = new PaymentsService(repo, gateway, clock, logger, CALLBACK_URL);
  const controller = new PaymentsController(service);

  const app = express();
  app.use(express.json());
  app.use(traceMiddleware);

  app.use(createHealthRouter(SERVICE_NAME, checkDbReady));

  app.get('/api/v1/hello', (req, res) => {
    logger.info({ traceId: req.traceId }, 'Hello from payments-service');
    res.json({
      service: SERVICE_NAME,
      message: 'Hello from payments-service',
      traceId: req.traceId,
    });
  });

  app.use(createPaymentsRouter(controller, executor, clock));
  app.use(errorHandler);
  return { app, service };
}

const isMain = process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts');
if (isMain) {
  const { app, service } = createApp();
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, `${SERVICE_NAME} listening`);
  });

  // Background reconciliation every 30s for payments stuck in INITIATED
  const reconcileTimer = setInterval(() => {
    void service.reconcileStuckPayments().catch((err) => {
      logger.error({ err }, 'Scheduled payment reconciliation failed');
    });
  }, 30_000);
  reconcileTimer.unref();

  registerGracefulShutdown(server, logger, async () => {
    clearInterval(reconcileTimer);
    await pool.end();
  });
}
