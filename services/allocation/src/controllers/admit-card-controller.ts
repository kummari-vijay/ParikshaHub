import type { Request, Response, NextFunction } from 'express';
import { parseWithZod, z } from '@parikshahub/shared';
import type { AdmitCardService } from '../services/admit-card-service.js';

const BulkSchema = z.object({
  chunkSize: z.number().int().min(100).max(5000).optional(),
});

export class AdmitCardController {
  constructor(private readonly service: AdmitCardService) {}

  runBulk = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseWithZod(BulkSchema, req.body ?? {});
      const result = await this.service.runBulkWithCursor({
        chunkSize: body.chunkSize,
        traceId: req.traceId,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  reissue = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const candidateId = String(req.params['candidateId'] ?? '');
      const result = await this.service.enqueueReissue({
        candidateId,
        traceId: req.traceId,
      });
      res.status(202).json(result);
    } catch (err) {
      next(err);
    }
  };

  status = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const candidateId = String(req.params['candidateId'] ?? '');
      const result = await this.service.getStatus(candidateId);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  download = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const candidateId = String(req.params['candidateId'] ?? '');
      const clientKey = req.ip ?? 'unknown';
      const result = await this.service.getDownloadUrl(candidateId, clientKey);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  verifyQr = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = String(req.query['token'] ?? '');
      const result = await this.service.verifyQrToken(token);
      res.status(result.valid ? 200 : 400).json(result);
    } catch (err) {
      next(err);
    }
  };
}
