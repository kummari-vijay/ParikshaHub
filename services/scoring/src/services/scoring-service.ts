import crypto from 'node:crypto';
import {
  NotFoundError,
  createEventEnvelope,
  insertOutboxEvent,
  type Clock,
  type Logger,
} from '@parikshahub/shared';
import {
  ScoringRepository,
  type AnswerKeyRow,
  type SheetScoreRow,
} from '../repositories/scoring-repository.js';
import {
  computeMeanAndSd,
  explainScoreChange,
  normaliseScore,
  scoreSheet,
  type AnswerKeyQuestion,
  type ShiftDistribution,
} from './scoring-engine.js';
import { SCORING_STREAM } from './scan-ingest-service.js';

export class ScoringService {
  constructor(
    private readonly repo: ScoringRepository,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  async publishAnswerKey(params: {
    shiftNumber: 1 | 2 | 3;
    version: number;
    status: 'PROVISIONAL' | 'FINAL';
    questions: AnswerKeyQuestion[];
    fromKeyVersion?: number;
    traceId: string;
  }): Promise<{ key: AnswerKeyRow; sagaId?: string }> {
    const nowIso = this.clock.now().toISOString();

    return this.repo.withTransaction(async (tx) => {
      const key = await this.repo.insertAnswerKey(tx, {
        id: crypto.randomUUID(),
        shiftNumber: params.shiftNumber,
        version: params.version,
        status: params.status,
        questions: params.questions,
        nowIso,
      });

      let sagaId: string | undefined;
      if (params.fromKeyVersion !== undefined) {
        const saga = await this.repo.createSaga(tx, {
          id: crypto.randomUUID(),
          shiftNumber: params.shiftNumber,
          fromKeyVersion: params.fromKeyVersion,
          toKeyVersion: params.version,
          nowIso,
        });
        sagaId = saga.id;

        const ev = createEventEnvelope({
          type: 'KeyRevised',
          version: 1,
          traceId: params.traceId,
          producer: 'scoring-service',
          payload: {
            sagaId: saga.id,
            shiftNumber: params.shiftNumber,
            fromKeyVersion: params.fromKeyVersion,
            toKeyVersion: params.version,
          },
          clock: this.clock,
        });
        await insertOutboxEvent(tx, SCORING_STREAM, ev, this.clock);
      }

      return { key, sagaId };
    });
  }

  async scoreSingleSheet(params: {
    sheetId: string;
    keyVersion: number;
    normalisationVersion?: number;
  }): Promise<{ score: SheetScoreRow; created: boolean }> {
    const nowIso = this.clock.now().toISOString();

    return this.repo.withTransaction(async (tx) => {
      const existing = await this.repo.findSheetScore(tx, params.sheetId, params.keyVersion);
      if (existing) {
        return { score: existing, created: false };
      }

      const sheet = await this.repo.findSheetById(tx, params.sheetId);
      if (!sheet) {
        throw new NotFoundError(`Readable sheet ${params.sheetId} not found`);
      }

      const key = await this.repo.findAnswerKey(tx, sheet.shift_number, params.keyVersion);
      if (!key) {
        throw new NotFoundError(
          `Answer key shift=${sheet.shift_number} v=${params.keyVersion} not found`,
        );
      }

      const result = scoreSheet(sheet.answers, key.questions);
      const inserted = await this.repo.insertSheetScoreIdempotent(tx, {
        id: crypto.randomUUID(),
        sheetId: sheet.id,
        candidateId: sheet.candidate_id,
        shiftNumber: sheet.shift_number,
        sheetImageKey: sheet.image_key,
        keyVersion: params.keyVersion,
        normalisationVersion: params.normalisationVersion ?? 1,
        rawMarks: result.rawMarks,
        wrongCount: result.wrongCount,
        breakdown: result.breakdown,
        nowIso,
      });

      if (!inserted) {
        const latest = await this.repo.findSheetScore(tx, params.sheetId, params.keyVersion);
        return { score: latest!, created: false };
      }
      return { score: inserted, created: true };
    });
  }

  async normaliseKeyVersion(params: {
    keyVersion: number;
    normalisationVersion: number;
  }): Promise<{ updated: number; overallMean: number; overallSd: number }> {
    const nowIso = this.clock.now().toISOString();

    return this.repo.withTransaction(async (tx) => {
      const scores = await this.repo.fetchScoresForKeyVersion(tx, params.keyVersion);
      if (scores.length === 0) {
        return { updated: 0, overallMean: 0, overallSd: 0 };
      }

      const overall = computeMeanAndSd(scores.map((s) => Number(s.raw_marks)));
      const byShift = new Map<number, number[]>();
      for (const s of scores) {
        const list = byShift.get(s.shift_number) ?? [];
        list.push(Number(s.raw_marks));
        byShift.set(s.shift_number, list);
      }

      const shiftStats: Record<string, ShiftDistribution> = {};
      for (const [shift, vals] of byShift.entries()) {
        shiftStats[String(shift)] = computeMeanAndSd(vals);
      }

      await this.repo.insertNormalisationRun(tx, {
        id: crypto.randomUUID(),
        version: params.normalisationVersion,
        keyVersion: params.keyVersion,
        overallMean: overall.mean,
        overallSd: overall.sd,
        shiftStats,
        nowIso,
      });

      for (const s of scores) {
        const norm = normaliseScore(
          Number(s.raw_marks),
          shiftStats[String(s.shift_number)]!,
          overall,
        );
        await this.repo.updateNormalisedScore(tx, s.id, norm, params.normalisationVersion);
      }

      return { updated: scores.length, overallMean: overall.mean, overallSd: overall.sd };
    });
  }

  /**
   * Resumable chunked re-scoring saga.
   * If a worker dies mid-run, resuming with the same sagaId picks up from `last_sheet_id`
   * with no gaps and no duplicates. If a step fails fatally, parks the saga in PARKED_ALERT.
   */
  async runRescoreSaga(params: {
    sagaId: string;
    normalisationVersion: number;
    chunkSize?: number;
    shouldAbortAfter?: number;
    simulateFailure?: boolean;
    traceId: string;
  }): Promise<{ status: string; processed: number; completed: boolean }> {
    const chunkSize = params.chunkSize ?? 1000;
    const saga = await this.repo.withTransaction((tx) => this.repo.findSaga(tx, params.sagaId));
    if (!saga) {
      throw new NotFoundError(`Rescore saga ${params.sagaId} not found`);
    }

    if (saga.status === 'COMPLETED') {
      return { status: 'COMPLETED', processed: saga.processed_count, completed: true };
    }

    let cursor = saga.last_sheet_id;
    let processedThisRun = 0;

    try {
      if (params.simulateFailure) {
        throw new Error('Simulated normalisation/scoring failure');
      }

      while (saga.status === 'RESCORING') {
        const chunk = await this.repo.withTransaction((tx) =>
          this.repo.fetchReadableSheetsChunk(tx, saga.shift_number, cursor, chunkSize),
        );
        if (chunk.length === 0) break;

        for (const sheet of chunk) {
          await this.repo.withTransaction(async (tx) => {
            const newKey = await this.repo.findAnswerKey(
              tx,
              sheet.shift_number,
              saga.to_key_version,
            );
            if (!newKey) {
              throw new NotFoundError(`Revised key v${saga.to_key_version} not found`);
            }

            const existingNew = await this.repo.findSheetScore(tx, sheet.id, saga.to_key_version);
            let newScore = existingNew;
            if (!newScore) {
              const result = scoreSheet(sheet.answers, newKey.questions);
              newScore = await this.repo.insertSheetScoreIdempotent(tx, {
                id: crypto.randomUUID(),
                sheetId: sheet.id,
                candidateId: sheet.candidate_id,
                shiftNumber: sheet.shift_number,
                sheetImageKey: sheet.image_key,
                keyVersion: saga.to_key_version,
                normalisationVersion: params.normalisationVersion,
                rawMarks: result.rawMarks,
                wrongCount: result.wrongCount,
                breakdown: result.breakdown,
                nowIso: this.clock.now().toISOString(),
              });
            }

            const oldScore = await this.repo.findSheetScore(tx, sheet.id, saga.from_key_version);
            if (oldScore && newScore) {
              const reasons = explainScoreChange(oldScore.breakdown, newScore.breakdown);
              await this.repo.insertExplanationIdempotent(tx, {
                id: crypto.randomUUID(),
                candidateId: sheet.candidate_id,
                fromKeyVersion: saga.from_key_version,
                toKeyVersion: saga.to_key_version,
                oldRaw: Number(oldScore.raw_marks),
                newRaw: Number(newScore.raw_marks),
                reasons,
                nowIso: this.clock.now().toISOString(),
              });
            }

            await this.repo.updateSagaProgress(
              tx,
              saga.id,
              sheet.id,
              1,
              this.clock.now().toISOString(),
            );
          });

          cursor = sheet.id;
          processedThisRun += 1;

          if (
            params.shouldAbortAfter !== undefined &&
            processedThisRun >= params.shouldAbortAfter
          ) {
            return { status: 'RESCORING', processed: processedThisRun, completed: false };
          }
        }

        if (chunk.length < chunkSize) break;
      }

      await this.repo.withTransaction((tx) =>
        this.repo.updateSagaStatus(tx, saga.id, 'NORMALISING', null, this.clock.now().toISOString()),
      );

      await this.normaliseKeyVersion({
        keyVersion: saga.to_key_version,
        normalisationVersion: params.normalisationVersion,
      });

      await this.repo.withTransaction((tx) =>
        this.repo.updateSagaStatus(tx, saga.id, 'COMPLETED', null, this.clock.now().toISOString()),
      );

      return { status: 'COMPLETED', processed: processedThisRun, completed: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Saga error';
      await this.repo.withTransaction(async (tx) => {
        await this.repo.updateSagaStatus(
          tx,
          saga.id,
          'PARKED_ALERT',
          msg,
          this.clock.now().toISOString(),
        );
        const alertEv = createEventEnvelope({
          type: 'ScoringSagaParkedAlert',
          version: 1,
          traceId: params.traceId,
          producer: 'scoring-service',
          payload: { sagaId: saga.id, error: msg },
          clock: this.clock,
        });
        await insertOutboxEvent(tx, SCORING_STREAM, alertEv, this.clock);
      });
      this.logger.error({ err, sagaId: saga.id, traceId: params.traceId }, 'Rescore saga parked');
      return { status: 'PARKED_ALERT', processed: processedThisRun, completed: false };
    }
  }
}
