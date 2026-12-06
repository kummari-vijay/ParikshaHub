import crypto from 'node:crypto';
import express, { type Express } from 'express';
import {
  createHealthRouter,
  createLogger,
  errorHandler,
  parseWithZod,
  registerGracefulShutdown,
  traceMiddleware,
  z,
} from '@parikshahub/shared';

const NAME = 'department-sim';
const PORT = Number(process.env['DEPARTMENT_PORT'] ?? 4005);
const DEFAULT_SECRET = 'dev-dept-hmac-secret-change-in-prod';
const logger = createLogger(NAME);

const SwitchSchema = z.object({ down: z.boolean() });

export function verifyDepartmentSignature(
  payload: Record<string, unknown>,
  signature: string,
  secret = process.env['DEPARTMENT_HMAC_SECRET'] ?? DEFAULT_SECRET,
): boolean {
  const expected = crypto.createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createDepartmentApp(): {
  app: Express;
  state: { down: boolean };
  received: Array<{ departmentId: string; payload: Record<string, unknown> }>;
} {
  const state = { down: false };
  const received: Array<{ departmentId: string; payload: Record<string, unknown> }> = [];

  const app = express();
  app.use(express.json());
  app.use(traceMiddleware);
  app.use(createHealthRouter(NAME));

  app.post('/api/v1/department/switches', (req, res) => {
    const body = parseWithZod(SwitchSchema, req.body);
    state.down = body.down;
    res.json(state);
  });

  app.post('/api/v1/department/:departmentId/notify', (req, res) => {
    if (state.down) {
      res.status(503).json({ error: 'DEPARTMENT_ENDPOINT_DOWN' });
      return;
    }
    const sig = req.header('x-pariksha-signature') ?? '';
    const payload = (req.body ?? {}) as Record<string, unknown>;
    if (!verifyDepartmentSignature(payload, sig)) {
      res.status(401).json({ error: 'INVALID_HMAC_SIGNATURE' });
      return;
    }
    const departmentId = String(req.params['departmentId'] ?? '');
    received.push({ departmentId, payload });
    res.status(200).json({ accepted: true, departmentId });
  });

  app.use(errorHandler);
  return { app, state, received };
}

const isMain = process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts');
if (isMain) {
  const { app } = createDepartmentApp();
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, `${NAME} listening`);
  });
  registerGracefulShutdown(server, logger);
}
