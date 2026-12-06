import type { Request, Response, NextFunction } from 'express';
import { parseWithZod, z } from '@parikshahub/shared';
import type { AllocationService } from '../services/allocation-service.js';

const RunAllocationSchema = z.object({
  chunkSize: z.number().int().min(100).max(5000).optional(),
  runId: z.string().uuid().optional(),
});

export class AllocationController {
  constructor(private readonly service: AllocationService) {}

  runAllocation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseWithZod(RunAllocationSchema, req.body ?? {});
      const result = await this.service.runChunkedAllocation({
        chunkSize: body.chunkSize,
        runId: body.runId,
        traceId: req.traceId,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  cancelCentre = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const centreId = String(req.params['centreId'] ?? '');
      const result = await this.service.cancelCentreAndReallocate({
        centreId,
        traceId: req.traceId,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  listCandidates = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.service.listCandidatesSummary();
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  listCentres = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const items = await this.service.listCentres();
      res.status(200).json({ items });
    } catch (err) {
      next(err);
    }
  };
}
