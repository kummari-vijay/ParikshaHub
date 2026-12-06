import type { Request, Response, NextFunction } from 'express';
import { parseWithZod, z } from '@parikshahub/shared';
import type { ScoringService } from '../services/scoring-service.js';

const PublishKeySchema = z.object({
  shiftNumber: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  version: z.number().int().positive(),
  status: z.enum(['PROVISIONAL', 'FINAL']),
  fromKeyVersion: z.number().int().positive().optional(),
  questions: z.array(
    z.object({
      questionNumber: z.number().int().positive(),
      correctOptions: z.array(z.string().min(1)),
      dropped: z.boolean(),
    }),
  ),
});

const ScoreSheetSchema = z.object({
  sheetId: z.string().uuid(),
  keyVersion: z.number().int().positive(),
  normalisationVersion: z.number().int().positive().optional(),
});

const NormaliseSchema = z.object({
  keyVersion: z.number().int().positive(),
  normalisationVersion: z.number().int().positive(),
});

const RunSagaSchema = z.object({
  normalisationVersion: z.number().int().positive(),
  chunkSize: z.number().int().min(10).max(5000).optional(),
});

export class ScoringController {
  constructor(private readonly service: ScoringService) {}

  publishKey = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseWithZod(PublishKeySchema, req.body);
      const result = await this.service.publishAnswerKey({
        ...body,
        traceId: req.traceId,
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  };

  scoreSheet = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseWithZod(ScoreSheetSchema, req.body);
      const result = await this.service.scoreSingleSheet(body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  normalise = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseWithZod(NormaliseSchema, req.body);
      const result = await this.service.normaliseKeyVersion(body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  runRescoreSaga = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const sagaId = String(req.params['sagaId'] ?? '');
      const body = parseWithZod(RunSagaSchema, req.body);
      const result = await this.service.runRescoreSaga({
        sagaId,
        normalisationVersion: body.normalisationVersion,
        chunkSize: body.chunkSize,
        traceId: req.traceId,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}
