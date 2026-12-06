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

const NAME = 'scan-hub-sim';
const PORT = Number(process.env['SCAN_HUB_PORT'] ?? 4004);
const SCORING_URL = process.env['SCORING_SERVICE_URL'] ?? 'http://scoring-service:3003';
const logger = createLogger(NAME);

export interface ScanHubSwitches {
  breakUploadAfterChunk: number | null;
  repeatBatch: boolean;
  sendCorrupt: boolean;
  sendUnreadable: boolean;
}

const SwitchesSchema = z.object({
  breakUploadAfterChunk: z.number().int().min(1).nullable().optional(),
  repeatBatch: z.boolean().optional(),
  sendCorrupt: z.boolean().optional(),
  sendUnreadable: z.boolean().optional(),
});

const GenerateBatchSchema = z.object({
  batchId: z.string().min(1),
  seed: z.number().int().default(123),
  count: z.number().int().min(1).max(500).default(10),
  chunkSizeBytes: z.number().int().min(256).default(1024),
  upload: z.boolean().default(false),
});

export function generateSeededBatch(params: {
  seed: number;
  count: number;
  sendCorrupt?: boolean;
  sendUnreadable?: boolean;
}) {
  let state = params.seed >>> 0;
  const nextRand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const choices = ['A', 'B', 'C', 'D', null];

  return Array.from({ length: params.count }, (_, idx) => {
    const candidateId = `00000000-0000-4000-8000-${String(params.seed * 1000 + idx + 1).padStart(12, '0')}`;
    let quality: 'READABLE' | 'UNREADABLE' | 'CORRUPT' = 'READABLE';
    if (params.sendCorrupt && idx === 0) quality = 'CORRUPT';
    else if (params.sendUnreadable && idx === 1) quality = 'UNREADABLE';

    const answers = Array.from({ length: 150 }, () => choices[Math.floor(nextRand() * choices.length)]!);
    return {
      candidateId,
      shiftNumber: ((idx % 3) + 1) as 1 | 2 | 3,
      imageBase64: Buffer.from(`img-${candidateId}-${quality}`).toString('base64'),
      quality,
      answers: quality === 'READABLE' ? answers : undefined,
    };
  });
}

export function createScanHubApp(): { app: Express; switches: ScanHubSwitches } {
  const switches: ScanHubSwitches = {
    breakUploadAfterChunk: null,
    repeatBatch: false,
    sendCorrupt: false,
    sendUnreadable: false,
  };

  const app = express();
  app.use(express.json());
  app.use(traceMiddleware);
  app.use(createHealthRouter(NAME));

  app.get('/api/v1/scan-hub/switches', (_req, res) => {
    res.json(switches);
  });

  app.post('/api/v1/scan-hub/switches', (req, res) => {
    const body = parseWithZod(SwitchesSchema, req.body);
    Object.assign(switches, body);
    res.json(switches);
  });

  app.post('/api/v1/scan-hub/batches', async (req, res, next) => {
    try {
      const body = parseWithZod(GenerateBatchSchema, req.body);
      const seed = body.seed ?? 123;
      const count = body.count ?? 10;
      const chunkSizeBytes = body.chunkSizeBytes ?? 1024;
      const sheets = generateSeededBatch({
        seed,
        count,
        sendCorrupt: switches.sendCorrupt,
        sendUnreadable: switches.sendUnreadable,
      });

      const payloadBuf = Buffer.from(JSON.stringify(sheets), 'utf8');
      const contentHash = crypto.createHash('sha256').update(payloadBuf).digest('hex');

      const chunks: Buffer[] = [];
      for (let offset = 0; offset < payloadBuf.length; offset += chunkSizeBytes) {
        chunks.push(payloadBuf.subarray(offset, offset + chunkSizeBytes));
      }

      if (!body.upload) {
        res.json({ batchId: body.batchId, contentHash, totalChunks: chunks.length, sheetsCount: sheets.length });
        return;
      }

      const initRes = await fetch(`${SCORING_URL}/api/v1/scans/uploads/init`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-trace-id': req.traceId },
        body: JSON.stringify({ batchId: body.batchId, totalChunks: chunks.length, contentHash }),
      });
      const initJson = (await initRes.json()) as {
        uploadId: string | null;
        alreadyIngested: boolean;
        uploadedChunkIndices: number[];
      };

      if (initJson.alreadyIngested || !initJson.uploadId) {
        res.json({ batchId: body.batchId, alreadyIngested: true });
        return;
      }

      const uploadedSet = new Set(initJson.uploadedChunkIndices);
      for (let i = 0; i < chunks.length; i++) {
        if (uploadedSet.has(i)) continue;
        if (switches.breakUploadAfterChunk !== null && i >= switches.breakUploadAfterChunk) {
          res.status(206).json({
            batchId: body.batchId,
            uploadId: initJson.uploadId,
            pausedAfterChunk: i,
          });
          return;
        }
        const chunk = chunks[i]!;
        const checksumSha256 = crypto.createHash('sha256').update(chunk).digest('hex');
        await fetch(
          `${SCORING_URL}/api/v1/scans/uploads/${initJson.uploadId}/chunks/${i}`,
          {
            method: 'PUT',
            headers: { 'content-type': 'application/json', 'x-trace-id': req.traceId },
            body: JSON.stringify({ checksumSha256, dataBase64: chunk.toString('base64') }),
          },
        );
      }

      const completeRes = await fetch(
        `${SCORING_URL}/api/v1/scans/uploads/${initJson.uploadId}/complete`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-trace-id': req.traceId },
        },
      );
      const summary = await completeRes.json();
      res.json({ batchId: body.batchId, summary });
    } catch (err) {
      next(err);
    }
  });

  app.use(errorHandler);
  return { app, switches };
}

const isMain = process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts');
if (isMain) {
  const { app } = createScanHubApp();
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, `${NAME} listening`);
  });
  registerGracefulShutdown(server, logger);
}
