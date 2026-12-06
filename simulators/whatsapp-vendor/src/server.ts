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

const NAME = 'whatsapp-vendor-sim';
const PORT = Number(process.env['WHATSAPP_VENDOR_PORT'] ?? 4003);
const logger = createLogger(NAME);

const SendWhatsappSchema = z.object({ candidateId: z.string().min(1), message: z.string().min(1) });

export function createWhatsappVendorApp(): {
  app: Express;
  sent: Array<{ messageId: string; candidateId: string; message: string }>;
} {
  const sent: Array<{ messageId: string; candidateId: string; message: string }> = [];

  const app = express();
  app.use(express.json());
  app.use(traceMiddleware);
  app.use(createHealthRouter(NAME));

  app.post('/api/v1/whatsapp/send', (req, res) => {
    const body = parseWithZod(SendWhatsappSchema, req.body);
    const messageId = `wa_${crypto.randomUUID()}`;
    sent.push({ messageId, candidateId: body.candidateId, message: body.message });
    res.status(200).json({ messageId, delivered: true });
  });

  app.use(errorHandler);
  return { app, sent };
}

const isMain = process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts');
if (isMain) {
  const { app } = createWhatsappVendorApp();
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, `${NAME} listening`);
  });
  registerGracefulShutdown(server, logger);
}
