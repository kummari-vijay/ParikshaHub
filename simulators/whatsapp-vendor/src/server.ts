import express from 'express';
import {
  createHealthRouter,
  createLogger,
  registerGracefulShutdown,
  traceMiddleware,
} from '@parikshahub/shared';

const NAME = 'whatsapp-vendor-sim';
const PORT = Number(process.env['WHATSAPP_VENDOR_PORT'] ?? 4003);
const logger = createLogger(NAME);

const app = express();
app.use(express.json());
app.use(traceMiddleware);
app.use(createHealthRouter(NAME));

const server = app.listen(PORT, () => {
  logger.info({ port: PORT }, `${NAME} listening`);
});

registerGracefulShutdown(server, logger);
