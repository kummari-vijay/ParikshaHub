import type { SqlExecutor, TransactionRunner } from '@parikshahub/shared';
import type { AnswerKeyQuestion, QuestionBreakdown } from '../services/scoring-engine.js';

export interface AnswerKeyRow extends Record<string, unknown> {
  id: string;
  shift_number: number;
  version: number;
  status: 'PROVISIONAL' | 'FINAL';
  questions: AnswerKeyQuestion[];
}

export interface SheetScoreRow extends Record<string, unknown> {
  id: string;
  sheet_id: string;
  candidate_id: string;
  shift_number: number;
  sheet_image_key: string;
  key_version: number;
  normalisation_version: number;
  raw_marks: number;
  wrong_count: number;
  normalised_marks: number | null;
  breakdown: QuestionBreakdown[];
}

export interface RescoreSagaRow extends Record<string, unknown> {
  id: string;
  shift_number: number;
  from_key_version: number;
  to_key_version: number;
  status: 'RESCORING' | 'NORMALISING' | 'COMPLETED' | 'PARKED_ALERT';
  last_sheet_id: string | null;
  processed_count: number;
  last_error: string | null;
}

export interface ReadableSheetRow extends Record<string, unknown> {
  id: string;
  candidate_id: string;
  shift_number: number;
  image_key: string;
  answers: Array<string | null>;
}

export class ScoringRepository {
  constructor(private readonly db: SqlExecutor & TransactionRunner) {}

  withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return this.db.withTransaction(fn);
  }

  async insertAnswerKey(
    tx: SqlExecutor,
    key: {
      id: string;
      shiftNumber: number;
      version: number;
      status: 'PROVISIONAL' | 'FINAL';
      questions: AnswerKeyQuestion[];
      nowIso: string;
    },
  ): Promise<AnswerKeyRow> {
    const res = await tx.query<AnswerKeyRow>(
      `INSERT INTO answer_keys (id, shift_number, version, status, questions, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       RETURNING *`,
      [key.id, key.shiftNumber, key.version, key.status, JSON.stringify(key.questions), key.nowIso],
    );
    return res.rows[0]!;
  }

  async findAnswerKey(
    tx: SqlExecutor,
    shiftNumber: number,
    version: number,
  ): Promise<AnswerKeyRow | null> {
    const res = await tx.query<AnswerKeyRow>(
      `SELECT * FROM answer_keys WHERE shift_number = $1 AND version = $2`,
      [shiftNumber, version],
    );
    return res.rows[0] ?? null;
  }

  async findSheetById(tx: SqlExecutor, sheetId: string): Promise<ReadableSheetRow | null> {
    const res = await tx.query<ReadableSheetRow>(
      `SELECT id, candidate_id, shift_number, image_key, answers FROM sheets WHERE id = $1 AND status = 'READABLE'`,
      [sheetId],
    );
    return res.rows[0] ?? null;
  }

  async fetchReadableSheetsChunk(
    tx: SqlExecutor,
    shiftNumber: number,
    afterSheetId: string | null,
    limit: number,
  ): Promise<ReadableSheetRow[]> {
    const res = await tx.query<ReadableSheetRow>(
      `SELECT id, candidate_id, shift_number, image_key, answers
       FROM sheets
       WHERE status = 'READABLE'
         AND shift_number = $1
         AND ($2::uuid IS NULL OR id > $2::uuid)
       ORDER BY id ASC
       LIMIT $3`,
      [shiftNumber, afterSheetId, limit],
    );
    return res.rows;
  }

  async insertSheetScoreIdempotent(
    tx: SqlExecutor,
    score: {
      id: string;
      sheetId: string;
      candidateId: string;
      shiftNumber: number;
      sheetImageKey: string;
      keyVersion: number;
      normalisationVersion: number;
      rawMarks: number;
      wrongCount: number;
      breakdown: QuestionBreakdown[];
      nowIso: string;
    },
  ): Promise<SheetScoreRow | null> {
    const res = await tx.query<SheetScoreRow>(
      `INSERT INTO sheet_scores (
        id, sheet_id, candidate_id, shift_number, sheet_image_key, key_version,
        normalisation_version, raw_marks, wrong_count, breakdown, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
      ON CONFLICT (sheet_id, key_version) DO NOTHING
      RETURNING *`,
      [
        score.id,
        score.sheetId,
        score.candidateId,
        score.shiftNumber,
        score.sheetImageKey,
        score.keyVersion,
        score.normalisationVersion,
        score.rawMarks,
        score.wrongCount,
        JSON.stringify(score.breakdown),
        score.nowIso,
      ],
    );
    return res.rows[0] ?? null;
  }

  async findSheetScore(
    tx: SqlExecutor,
    sheetId: string,
    keyVersion: number,
  ): Promise<SheetScoreRow | null> {
    const res = await tx.query<SheetScoreRow>(
      `SELECT * FROM sheet_scores WHERE sheet_id = $1 AND key_version = $2`,
      [sheetId, keyVersion],
    );
    return res.rows[0] ?? null;
  }

  async fetchScoresForKeyVersion(tx: SqlExecutor, keyVersion: number): Promise<SheetScoreRow[]> {
    const res = await tx.query<SheetScoreRow>(
      `SELECT id, sheet_id, candidate_id, shift_number, raw_marks FROM sheet_scores WHERE key_version = $1`,
      [keyVersion],
    );
    return res.rows;
  }

  async updateNormalisedScore(
    tx: SqlExecutor,
    scoreId: string,
    normalisedMarks: number,
    normalisationVersion: number,
  ): Promise<void> {
    await tx.query(
      `UPDATE sheet_scores SET normalised_marks = $2, normalisation_version = $3 WHERE id = $1`,
      [scoreId, normalisedMarks, normalisationVersion],
    );
  }

  async insertNormalisationRun(
    tx: SqlExecutor,
    run: {
      id: string;
      version: number;
      keyVersion: number;
      overallMean: number;
      overallSd: number;
      shiftStats: Record<string, { mean: number; sd: number }>;
      nowIso: string;
    },
  ): Promise<void> {
    await tx.query(
      `INSERT INTO normalisation_runs (
        id, version, key_version, overall_mean, overall_sd, shift_stats, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        run.id,
        run.version,
        run.keyVersion,
        run.overallMean,
        run.overallSd,
        JSON.stringify(run.shiftStats),
        run.nowIso,
      ],
    );
  }

  async createSaga(
    tx: SqlExecutor,
    saga: {
      id: string;
      shiftNumber: number;
      fromKeyVersion: number;
      toKeyVersion: number;
      nowIso: string;
    },
  ): Promise<RescoreSagaRow> {
    const res = await tx.query<RescoreSagaRow>(
      `INSERT INTO rescore_sagas (
        id, shift_number, from_key_version, to_key_version, status, processed_count, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, 'RESCORING', 0, $5, $5)
      RETURNING *`,
      [saga.id, saga.shiftNumber, saga.fromKeyVersion, saga.toKeyVersion, saga.nowIso],
    );
    return res.rows[0]!;
  }

  async findSaga(tx: SqlExecutor, sagaId: string): Promise<RescoreSagaRow | null> {
    const res = await tx.query<RescoreSagaRow>(`SELECT * FROM rescore_sagas WHERE id = $1`, [
      sagaId,
    ]);
    return res.rows[0] ?? null;
  }

  async updateSagaProgress(
    tx: SqlExecutor,
    sagaId: string,
    lastSheetId: string,
    addedCount: number,
    nowIso: string,
  ): Promise<void> {
    await tx.query(
      `UPDATE rescore_sagas
       SET last_sheet_id = $2,
           processed_count = processed_count + $3,
           updated_at = $4
       WHERE id = $1`,
      [sagaId, lastSheetId, addedCount, nowIso],
    );
  }

  async updateSagaStatus(
    tx: SqlExecutor,
    sagaId: string,
    status: 'RESCORING' | 'NORMALISING' | 'COMPLETED' | 'PARKED_ALERT',
    lastError: string | null,
    nowIso: string,
  ): Promise<void> {
    await tx.query(
      `UPDATE rescore_sagas SET status = $2, last_error = $3, updated_at = $4 WHERE id = $1`,
      [sagaId, status, lastError, nowIso],
    );
  }

  async insertExplanationIdempotent(
    tx: SqlExecutor,
    exp: {
      id: string;
      candidateId: string;
      fromKeyVersion: number;
      toKeyVersion: number;
      oldRaw: number;
      newRaw: number;
      reasons: Array<{ questionNumber: number; oldDelta: number; newDelta: number; reason: string }>;
      nowIso: string;
    },
  ): Promise<void> {
    await tx.query(
      `INSERT INTO score_explanations (
        id, candidate_id, from_key_version, to_key_version, old_raw, new_raw, reasons, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
      ON CONFLICT (candidate_id, from_key_version, to_key_version) DO NOTHING`,
      [
        exp.id,
        exp.candidateId,
        exp.fromKeyVersion,
        exp.toKeyVersion,
        exp.oldRaw,
        exp.newRaw,
        JSON.stringify(exp.reasons),
        exp.nowIso,
      ],
    );
  }
}
