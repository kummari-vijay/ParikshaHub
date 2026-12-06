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

const NAME = 'sms-vendor-sim';
const PORT = Number(process.env['SMS_VENDOR_PORT'] ?? 4002);
const logger = createLogger(NAME);

const SwitchSchema = z.object({ dropRate: z.number().min(0).max(1) });
const SendSmsSchema = z.object({ candidateId: z.string().min(1), message: z.string().min(1) });

export function createSmsVendorApp(): {
  app: Express;
  state: { dropRate: number };
  receipts: Map<string, boolean>;
} {
  const state = { dropRate: 0.02 }; // 2% silent drop by default
  const receipts = new Map<string, boolean>();
  let counter = 0;

  const app = express();
  app.use(express.json());
  app.use(traceMiddleware);
  app.use(createHealthRouter(NAME));

  app.post('/api/v1/sms/switches', (req, res) => {
    const body = parseWithZod(SwitchSchema, req.body);
    state.dropRate = body.dropRate;
    res.json(state);
  });

  app.post('/api/v1/sms/send', (req, res) => {
    parseWithZod(SendSmsSchema, req.body);
    counter += 1;
    const messageId = `sms_${crypto.randomUUID()}`;
    const dropped = (counter % 50 === 0 && state.dropRate >= 0.02) || state.dropRate === 1;
    receipts.set(messageId, !dropped);
    // Silently accepts even when dropped!
    res.status(202).json({ messageId, accepted: true });
  });

  app.get('/api/v1/sms/receipt/:messageId', (req, res) => {
    const id = String(req.params['messageId'] ?? '');
    const delivered = receipts.get(id) ?? false;
    res.json({ messageId: id, delivered });
  });

  app.use(errorHandler);
  return { app, state, receipts };
}

const isMain = process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts');
if (isMain) {
  const { app } = createSmsVendorApp();
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, `${NAME} listening`);
  });
  registerGracefulShutdown(server, logger);
}
