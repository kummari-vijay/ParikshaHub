import express from 'express';
import {
  createHealthRouter,
  createLogger,
  registerGracefulShutdown,
  traceMiddleware,
} from '@parikshahub/shared';

const NAME = 'payment-gateway-sim';
const PORT = Number(process.env['PAYMENT_GATEWAY_PORT'] ?? 4001);
const logger = createLogger(NAME);

const app = express();
app.use(express.json());
app.use(traceMiddleware);
app.use(createHealthRouter(NAME));

const server = app.listen(PORT, () => {
  logger.info({ port: PORT }, `${NAME} listening`);
});

registerGracefulShutdown(server, logger);
