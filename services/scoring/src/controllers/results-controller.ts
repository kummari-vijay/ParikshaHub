import type { Request, Response, NextFunction } from 'express';
import { parseWithZod, z } from '@parikshahub/shared';
import type { ResultsService } from '../services/results-service.js';

const PublishResultsSchema = z.object({
  announcedAtIso: z.string().datetime(),
  finalKeyVersion: z.number().int().positive(),
  reason: z.string().min(1),
  dobByCandidate: z.record(z.string()).optional(),
});

export class ResultsController {
  constructor(private readonly service: ResultsService) {}

  publish = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseWithZod(PublishResultsSchema, req.body);
      const result = await this.service.publishResults({
        ...body,
        traceId: req.traceId,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  lookup = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const candidateId = String(req.params['candidateId'] ?? '');
      const requesterCandidateId = req.header('x-candidate-id') ?? undefined;
      const requesterRole = req.header('x-role') ?? 'CANDIDATE';
      const result = await this.service.getCandidateResult({
        candidateId,
        requesterCandidateId,
        requesterRole,
        clientIp: req.ip ?? 'unknown',
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}
