import crypto from 'node:crypto';
import {
  AppError,
  NotFoundError,
  attachTraceToJobData,
  type Clock,
  type Logger,
} from '@parikshahub/shared';
import {
  AdmitCardRepository,
  type AdmitCardRow,
  type AllocatedCandidateInfo,
} from '../repositories/admit-card-repository.js';
import type { ObjectStorage } from './object-storage.js';
import { generateAdmitCardPdf } from './pdf-generator.js';
import { signQrToken, verifyQrToken } from './qr-token.js';

export const ADMIT_CARD_QUEUE_NAME = 'admit-card-jobs';
export const ADMIT_CARDS_BUCKET = process.env['MINIO_BUCKET_ADMIT_CARDS'] ?? 'admit-cards';

export interface AdmitCardJobPayload extends Record<string, unknown> {
  kind: 'BULK_ITEM' | 'REISSUE_ITEM';
  candidateId: string;
  version: number;
  traceId: string;
}

export interface AdmitCardQueue {
  add(
    name: string,
    data: AdmitCardJobPayload,
    opts?: { priority?: number; jobId?: string },
  ): Promise<unknown>;
}

export interface CacheAndRateLimiter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  incrWithTtl(key: string, ttlSeconds: number): Promise<number>;
}

export class AdmitCardService {
  constructor(
    private readonly repo: AdmitCardRepository,
    private readonly storage: ObjectStorage,
    private readonly cache: CacheAndRateLimiter,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly queue?: AdmitCardQueue,
  ) {}

  async generateForCandidate(params: {
    candidateId: string;
    version: number;
    traceId: string;
  }): Promise<{ card: AdmitCardRow; created: boolean }> {
    const alloc = await this.repo.withTransaction((tx) =>
      this.repo.fetchCandidateAllocation(tx, params.candidateId),
    );
    if (!alloc) {
      throw new NotFoundError(`No active allocation for candidate ${params.candidateId}`);
    }

    return this.generateFromInfo(alloc, params.version, params.traceId);
  }

  async generateFromInfo(
    info: AllocatedCandidateInfo,
    version: number,
    traceId: string,
  ): Promise<{ card: AdmitCardRow; created: boolean }> {
    const existing = await this.repo.withTransaction((tx) =>
      this.repo.findCardByVersion(tx, info.candidate_id, version),
    );
    if (existing) {
      return { card: existing, created: false };
    }

    const qrToken = signQrToken({ cid: info.candidate_id, v: version });
    const photoKey = `photos/${info.candidate_id}.jpg`;
    const pdfBuffer = generateAdmitCardPdf({
      candidateId: info.candidate_id,
      centreCode: info.centre_code,
      shiftNumber: info.shift_number,
      seatNumber: info.seat_number,
      version,
      photoKey,
      qrToken,
    });

    const pdfKey = `cards/${info.candidate_id}/v${version}.pdf`;
    await this.storage.putObject(ADMIT_CARDS_BUCKET, pdfKey, pdfBuffer, 'application/pdf');

    const nowIso = this.clock.now().toISOString();
    const inserted = await this.repo.withTransaction(async (tx) => {
      await this.repo.invalidateOlderVersions(tx, info.candidate_id, version);
      return this.repo.insertAdmitCardIdempotent(tx, {
        id: crypto.randomUUID(),
        candidateId: info.candidate_id,
        allocationId: info.allocation_id,
        version,
        pdfKey,
        qrToken,
        nowIso,
      });
    });

    if (!inserted) {
      const latest = await this.repo.withTransaction((tx) =>
        this.repo.findCardByVersion(tx, info.candidate_id, version),
      );
      return { card: latest!, created: false };
    }

    await this.cache.set(
      `admit:status:${info.candidate_id}`,
      JSON.stringify({ status: 'GENERATED', version }),
      300,
    );
    this.logger.info({ traceId, candidateId: info.candidate_id, version }, 'Admit card generated');
    return { card: inserted, created: true };
  }

  /**
   * Processes a bulk run in chunks with a persisted cursor (`admit:bulk:cursor`).
   * If a worker crashes mid-chunk, another resumes from the cursor with no gaps or duplicates.
   */
  async runBulkWithCursor(params: {
    chunkSize?: number;
    traceId: string;
    shouldAbortAfter?: number;
  }): Promise<{ processed: number; created: number; completed: boolean }> {
    const chunkSize = params.chunkSize ?? 1000;
    let cursor = await this.cache.get('admit:bulk:cursor');
    let processed = 0;
    let created = 0;

    while (true) {
      const chunk = await this.repo.withTransaction((tx) =>
        this.repo.fetchAllocatedChunk(tx, cursor, chunkSize),
      );
      if (chunk.length === 0) {
        await this.cache.set('admit:bulk:cursor', '', 60);
        return { processed, created, completed: true };
      }

      for (const info of chunk) {
        const latest = await this.repo.withTransaction((tx) =>
          this.repo.findLatestCard(tx, info.candidate_id),
        );
        const targetVersion =
          latest && latest.status === 'INVALID' ? latest.version + 1 : (latest?.version ?? 1);
        const res = await this.generateFromInfo(info, targetVersion, params.traceId);
        processed += 1;
        if (res.created) created += 1;
        await this.cache.set('admit:bulk:cursor', info.candidate_id, 3600);

        if (params.shouldAbortAfter !== undefined && processed >= params.shouldAbortAfter) {
          return { processed, created, completed: false };
        }
      }

      cursor = chunk[chunk.length - 1]!.candidate_id;
      if (chunk.length < chunkSize) {
        return { processed, created, completed: true };
      }
    }
  }

  async enqueueReissue(params: {
    candidateId: string;
    traceId: string;
  }): Promise<{ version: number; enqueued: boolean }> {
    const nextVersion = await this.repo.withTransaction(async (tx) => {
      const latest = await this.repo.getLatestVersion(tx, params.candidateId);
      const next = latest + 1;
      await this.repo.invalidateOlderVersions(tx, params.candidateId, next);
      return next;
    });

    await this.cache.set(
      `admit:status:${params.candidateId}`,
      JSON.stringify({ status: 'PENDING', version: nextVersion }),
      300,
    );

    if (this.queue) {
      await this.queue.add(
        'reissue',
        attachTraceToJobData(
          {
            kind: 'REISSUE_ITEM',
            candidateId: params.candidateId,
            version: nextVersion,
          },
          params.traceId,
        ),
        { priority: 1, jobId: `reissue:${params.candidateId}:v${nextVersion}` },
      );
      return { version: nextVersion, enqueued: true };
    }

    await this.generateForCandidate({
      candidateId: params.candidateId,
      version: nextVersion,
      traceId: params.traceId,
    });
    return { version: nextVersion, enqueued: false };
  }

  async getStatus(candidateId: string): Promise<{ status: string; version: number }> {
    const cached = await this.cache.get(`admit:status:${candidateId}`);
    if (cached) {
      return JSON.parse(cached) as { status: string; version: number };
    }

    const latest = await this.repo.withTransaction((tx) =>
      this.repo.findLatestCard(tx, candidateId),
    );
    const result = latest
      ? { status: latest.status, version: latest.version }
      : { status: 'PENDING', version: 0 };

    await this.cache.set(`admit:status:${candidateId}`, JSON.stringify(result), 60);
    return result;
  }

  async getDownloadUrl(
    candidateId: string,
    clientKey: string,
  ): Promise<{ url: string; version: number }> {
    const hits = await this.cache.incrWithTtl(`ratelimit:admit:${clientKey}`, 60);
    if (hits > 30) {
      throw new AppError('Rate limit exceeded for admit card downloads', 429, 'RATE_LIMITED');
    }

    const urlCacheKey = `admit:url:${candidateId}`;
    const cached = await this.cache.get(urlCacheKey);
    if (cached) {
      return JSON.parse(cached) as { url: string; version: number };
    }

    const latest = await this.repo.withTransaction((tx) =>
      this.repo.findLatestCard(tx, candidateId),
    );
    if (!latest || latest.status !== 'GENERATED' || !latest.pdf_key) {
      throw new NotFoundError('No valid generated admit card found');
    }

    const url = await this.storage.getPresignedDownloadUrl(ADMIT_CARDS_BUCKET, latest.pdf_key, 60);
    const payload = { url, version: latest.version };
    await this.cache.set(urlCacheKey, JSON.stringify(payload), 45);
    return payload;
  }

  /**
   * Public QR verification endpoint: returns ONLY validity and reason, zero personal data.
   */
  async verifyQrToken(token: string): Promise<{ valid: boolean; reason?: string }> {
    const parsed = verifyQrToken(token);
    if (!parsed) {
      return { valid: false, reason: 'invalid_signature' };
    }

    const card = await this.repo.withTransaction((tx) =>
      this.repo.findCardByVersion(tx, parsed.cid, parsed.v),
    );
    if (!card) {
      return { valid: false, reason: 'withdrawn' };
    }
    if (card.status !== 'GENERATED') {
      return { valid: false, reason: 'replaced' };
    }

    const latest = await this.repo.withTransaction((tx) =>
      this.repo.findLatestCard(tx, parsed.cid),
    );
    if (latest && latest.version > card.version) {
      return { valid: false, reason: 'replaced' };
    }

    return { valid: true };
  }
}
