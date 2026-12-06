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

const NAME = 'payment-gateway-sim';
const PORT = Number(process.env['PAYMENT_GATEWAY_PORT'] ?? 4001);
const logger = createLogger(NAME);

export interface GatewaySwitches {
  timeout: boolean;
  duplicateCallback: boolean;
  delayedCallbackMs: number;
  disagreeWithCallback: boolean;
  forcedStatus: 'SUCCESS' | 'FAILED';
}

interface GatewayTx {
  gatewayRef: string;
  paymentId: string;
  amountPaise: number;
  authoritativeStatus: 'INITIATED' | 'SUCCESS' | 'FAILED';
}

const SwitchesSchema = z.object({
  timeout: z.boolean().optional(),
  duplicateCallback: z.boolean().optional(),
  delayedCallbackMs: z.number().int().min(0).optional(),
  disagreeWithCallback: z.boolean().optional(),
  forcedStatus: z.enum(['SUCCESS', 'FAILED']).optional(),
});

const ChargeSchema = z.object({
  paymentId: z.string().uuid(),
  amountPaise: z.number().int().positive(),
  callbackUrl: z.string().url().optional(),
});

export function createGatewayApp(): {
  app: Express;
  switches: GatewaySwitches;
  transactions: Map<string, GatewayTx>;
} {
  const switches: GatewaySwitches = {
    timeout: false,
    duplicateCallback: false,
    delayedCallbackMs: 0,
    disagreeWithCallback: false,
    forcedStatus: 'SUCCESS',
  };
  const transactions = new Map<string, GatewayTx>();

  const app = express();
  app.use(express.json());
  app.use(traceMiddleware);
  app.use(createHealthRouter(NAME));

  app.get('/api/v1/gateway/switches', (_req, res) => {
    res.json(switches);
  });

  app.post('/api/v1/gateway/switches', (req, res) => {
    const body = parseWithZod(SwitchesSchema, req.body);
    Object.assign(switches, body);
    logger.info({ switches }, 'Updated gateway fault switches');
    res.json(switches);
  });

  app.post('/api/v1/gateway/charge', (req, res) => {
    const body = parseWithZod(ChargeSchema, req.body);
    const gatewayRef = `gw_${crypto.randomUUID()}`;
    const authoritativeStatus = switches.forcedStatus;
    const callbackStatus = switches.disagreeWithCallback
      ? authoritativeStatus === 'SUCCESS'
        ? 'FAILED'
        : 'SUCCESS'
      : authoritativeStatus;

    const tx: GatewayTx = {
      gatewayRef,
      paymentId: body.paymentId,
      amountPaise: body.amountPaise,
      authoritativeStatus,
    };
    transactions.set(gatewayRef, tx);

    if (body.callbackUrl) {
      const sendCallback = async () => {
        try {
          await fetch(body.callbackUrl!, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-trace-id': req.traceId,
            },
            body: JSON.stringify({
              paymentId: body.paymentId,
              gatewayRef,
              status: callbackStatus,
              raw: { simulated: true, delayedMs: switches.delayedCallbackMs },
            }),
          });
        } catch (err) {
          logger.warn({ err, gatewayRef }, 'Simulated callback delivery failed');
        }
      };

      const fire = () => {
        void sendCallback();
        if (switches.duplicateCallback) {
          void sendCallback();
        }
      };

      if (switches.delayedCallbackMs > 0) {
        setTimeout(fire, switches.delayedCallbackMs).unref();
      } else {
        setTimeout(fire, 20).unref();
      }
    }

    if (switches.timeout) {
      res.status(504).json({ error: 'GATEWAY_TIMEOUT', gatewayRef });
      return;
    }

    res.status(202).json({ gatewayRef, status: 'INITIATED' });
  });

  app.get('/api/v1/gateway/status/:gatewayRef', (req, res) => {
    const ref = String(req.params['gatewayRef'] ?? '');
    const tx = transactions.get(ref);
    if (!tx) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    res.json({
      gatewayRef: tx.gatewayRef,
      paymentId: tx.paymentId,
      status: tx.authoritativeStatus,
    });
  });

  app.use(errorHandler);
  return { app, switches, transactions };
}

const isMain = process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts');
if (isMain) {
  const { app } = createGatewayApp();
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, `${NAME} listening`);
  });
  registerGracefulShutdown(server, logger);
}
