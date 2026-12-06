import express from 'express';
import {
  createHealthRouter,
  createLogger,
  registerGracefulShutdown,
  traceMiddleware,
} from '@parikshahub/shared';

const NAME = 'department-sim';
const PORT = Number(process.env['DEPARTMENT_PORT'] ?? 4005);
const logger = createLogger(NAME);

const app = express();
app.use(express.json());
app.use(traceMiddleware);
app.use(createHealthRouter(NAME));

const server = app.listen(PORT, () => {
  logger.info({ port: PORT }, `${NAME} listening`);
});

registerGracefulShutdown(server, logger);
