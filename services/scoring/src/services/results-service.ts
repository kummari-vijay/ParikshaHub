import crypto from 'node:crypto';
import {
  AppError,
  ConflictError,
  NotFoundError,
  createEventEnvelope,
  insertOutboxEvent,
  type Clock,
  type Logger,
  type SqlExecutor,
  type TransactionRunner,
} from '@parikshahub/shared';
import { rankMerit } from './scoring-engine.js';
import { SCORING_STREAM } from './scan-ingest-service.js';

export interface ResultCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  incrWithTtl(key: string, ttlSeconds: number): Promise<number>;
}

export interface PublishedResultRow extends Record<string, unknown> {
  id: string;
  candidate_id: string;
  revision: number;
  reason: string;
  document: Record<string, unknown>;
  published_at: string | Date;
}

export class ResultsService {
  constructor(
    private readonly db: SqlExecutor & TransactionRunner,
    private readonly cache: ResultCache,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  async publishResults(params: {
    announcedAtIso: string;
    finalKeyVersion: number;
    reason: string;
    dobByCandidate?: Record<string, string>;
    traceId: string;
  }): Promise<{ revision: number; publishedCount: number }> {
    const announcedMs = new Date(params.announcedAtIso).getTime();
    if (this.clock.nowMs() < announcedMs) {
      throw new AppError(
        'Results cannot be published before the announced minute',
        403,
        'BEFORE_ANNOUNCED_MINUTE',
      );
    }

    const nowIso = this.clock.now().toISOString();

    const result = await this.db.withTransaction(async (tx) => {
      // Serialize concurrent publish calls to prevent duplicate revision numbers
      await tx.query(`SELECT pg_advisory_xact_lock(9001)`);
      const pendingReview = await tx.query<{ count: string | number }>(
        `SELECT COUNT(*)::int AS count FROM human_review_queue WHERE status = 'PENDING'`,
      );
      if (Number(pendingReview.rows[0]?.count ?? 0) > 0) {
        throw new ConflictError('Cannot publish: unresolved sheets remain in human review queue');
      }

      const unscored = await tx.query<{ count: string | number }>(
        `SELECT COUNT(*)::int AS count
         FROM sheets s
         LEFT JOIN sheet_scores sc ON sc.sheet_id = s.id AND sc.key_version = $1
         WHERE s.status = 'READABLE' AND sc.id IS NULL`,
        [params.finalKeyVersion],
      );
      if (Number(unscored.rows[0]?.count ?? 0) > 0) {
        throw new ConflictError(
          `Cannot publish: not all readable sheets are scored against key v${params.finalKeyVersion}`,
        );
      }

      const scoresRes = await tx.query<{
        candidate_id: string;
        shift_number: number;
        sheet_image_key: string;
        key_version: number;
        normalisation_version: number;
        raw_marks: number;
        wrong_count: number;
        normalised_marks: number | null;
      }>(
        `SELECT candidate_id, shift_number, sheet_image_key, key_version,
                normalisation_version, raw_marks, wrong_count, normalised_marks
         FROM sheet_scores
         WHERE key_version = $1`,
        [params.finalKeyVersion],
      );

      if (scoresRes.rows.length === 0) {
        throw new ConflictError('Cannot publish: zero scored sheets found');
      }

      const maxRevRes = await tx.query<{ max_rev: number | null }>(
        `SELECT MAX(revision) AS max_rev FROM published_results`,
      );
      const nextRevision = (maxRevRes.rows[0]?.max_rev ?? 0) + 1;

      const ranked = rankMerit(
        scoresRes.rows.map((s) => ({
          ...s,
          candidateId: s.candidate_id,
          normalisedMarks: Number(s.normalised_marks ?? s.raw_marks),
          wrongCount: Number(s.wrong_count),
          dobIso: params.dobByCandidate?.[s.candidate_id] ?? '2000-01-01',
        })),
      );

      for (const entry of ranked) {
        const doc = {
          candidateId: entry.candidateId,
          revision: nextRevision,
          reason: params.reason,
          rank: entry.rank,
          shiftNumber: entry.shift_number,
          rawMarks: Number(entry.raw_marks),
          normalisedMarks: entry.normalisedMarks,
          wrongCount: entry.wrongCount,
          keyVersion: entry.key_version,
          normalisationVersion: entry.normalisation_version,
          sheetImageKey: entry.sheet_image_key,
          publishedAt: nowIso,
        };

        await tx.query(
          `INSERT INTO published_results (id, candidate_id, revision, reason, document, published_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
          [crypto.randomUUID(), entry.candidateId, nextRevision, params.reason, JSON.stringify(doc), nowIso],
        );

        await this.cache.set(`result:${entry.candidateId}`, JSON.stringify(doc), 3600);
      }

      const ev = createEventEnvelope({
        type: 'ResultsPublished',
        version: 1,
        traceId: params.traceId,
        producer: 'scoring-service',
        payload: {
          revision: nextRevision,
          reason: params.reason,
          publishedCount: ranked.length,
          publishedAt: nowIso,
        },
        clock: this.clock,
      });
      await insertOutboxEvent(tx, SCORING_STREAM, ev, this.clock);

      return { revision: nextRevision, publishedCount: ranked.length };
    });

    this.logger.info({ traceId: params.traceId, ...result }, 'Results published to read model');
    return result;
  }

  async getCandidateResult(params: {
    candidateId: string;
    requesterCandidateId?: string;
    requesterRole?: string;
    clientIp: string;
  }): Promise<{ latest: Record<string, unknown>; history: PublishedResultRow[] }> {
    if (
      params.requesterRole !== 'ADMIN' &&
      params.requesterCandidateId !== params.candidateId
    ) {
      throw new AppError(
        'Forbidden: candidates may only view their own results',
        403,
        'FORBIDDEN',
      );
    }

    const hits = await this.cache.incrWithTtl(`ratelimit:result:${params.clientIp}`, 60);
    if (hits > 60) {
      throw new AppError('Rate limit exceeded for result lookups', 429, 'RATE_LIMITED');
    }

    const cached = await this.cache.get(`result:${params.candidateId}`);
    const historyRes = await this.db.query<PublishedResultRow>(
      `SELECT * FROM published_results WHERE candidate_id = $1 ORDER BY revision DESC`,
      [params.candidateId],
    );

    if (historyRes.rows.length === 0 && !cached) {
      throw new NotFoundError('No published result found for candidate');
    }

    const latest = cached
      ? (JSON.parse(cached) as Record<string, unknown>)
      : historyRes.rows[0]!.document;

    return { latest, history: historyRes.rows };
  }
}
