import type { Request, Response, NextFunction } from 'express';
import { parseWithZod, z } from '@parikshahub/shared';
import type { ScanIngestService } from '../services/scan-ingest-service.js';

const InitUploadSchema = z.object({
  batchId: z.string().min(1),
  totalChunks: z.number().int().positive(),
  contentHash: z.string().min(16),
});

const UploadChunkSchema = z.object({
  checksumSha256: z.string().min(16),
  dataBase64: z.string(),
});

const ResolveReviewSchema = z.object({
  answers: z.array(z.string().nullable()),
});

export class ScanIngestController {
  constructor(private readonly service: ScanIngestService) {}

  initUpload = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseWithZod(InitUploadSchema, req.body);
      const result = await this.service.initUpload(body);
      res.status(result.alreadyIngested ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  };

  uploadChunk = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const uploadId = String(req.params['uploadId'] ?? '');
      const chunkIndex = Number(req.params['chunkIndex']);
      const body = parseWithZod(UploadChunkSchema, req.body);
      const result = await this.service.uploadChunk({
        uploadId,
        chunkIndex,
        checksumSha256: body.checksumSha256,
        data: Buffer.from(body.dataBase64, 'base64'),
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  completeUpload = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const uploadId = String(req.params['uploadId'] ?? '');
      const result = await this.service.completeUpload({ uploadId, traceId: req.traceId });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  resolveReview = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const sheetId = String(req.params['sheetId'] ?? '');
      const body = parseWithZod(ResolveReviewSchema, req.body);
      const result = await this.service.resolveUnreadableSheet({
        sheetId,
        resolvedAnswers: body.answers,
        traceId: req.traceId,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  listReviewQueue = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const items = await this.service.listReviewQueue();
      res.status(200).json({ items });
    } catch (err) {
      next(err);
    }
  };
}
