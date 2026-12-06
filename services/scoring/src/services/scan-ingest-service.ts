import crypto from 'node:crypto';
import {
  NotFoundError,
  ValidationError,
  createEventEnvelope,
  insertOutboxEvent,
  type Clock,
  type Logger,
} from '@parikshahub/shared';
import { ScanIngestRepository } from '../repositories/scan-ingest-repository.js';
import type { ScanObjectStorage } from './scan-storage.js';

export const SCORING_STREAM = 'scoring:events';
export const SCANS_BUCKET = process.env['MINIO_BUCKET_SCANS'] ?? 'answer-sheets';

export interface RawScannedSheet {
  candidateId: string;
  shiftNumber: 1 | 2 | 3;
  imageBase64: string;
  quality: 'READABLE' | 'UNREADABLE' | 'CORRUPT';
  answers?: Array<string | null>;
}

export class ScanIngestService {
  constructor(
    private readonly repo: ScanIngestRepository,
    private readonly storage: ScanObjectStorage,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  async initUpload(params: {
    batchId: string;
    totalChunks: number;
    contentHash: string;
  }): Promise<{
    uploadId: string | null;
    alreadyIngested: boolean;
    uploadedChunkIndices: number[];
  }> {
    return this.repo.withTransaction(async (tx) => {
      const existingBatch = await this.repo.findBatchByIdOrHash(
        tx,
        params.batchId,
        params.contentHash,
      );
      if (existingBatch) {
        return { uploadId: null, alreadyIngested: true, uploadedChunkIndices: [] };
      }

      const existingUpload = await this.repo.findInProgressUpload(
        tx,
        params.batchId,
        params.contentHash,
      );
      if (existingUpload) {
        const chunks = await this.repo.listChunks(tx, existingUpload.id);
        return {
          uploadId: existingUpload.id,
          alreadyIngested: false,
          uploadedChunkIndices: chunks.map((c) => c.chunk_index),
        };
      }

      const created = await this.repo.createUpload(tx, {
        id: crypto.randomUUID(),
        batchId: params.batchId,
        totalChunks: params.totalChunks,
        contentHash: params.contentHash,
        nowIso: this.clock.now().toISOString(),
      });

      return { uploadId: created.id, alreadyIngested: false, uploadedChunkIndices: [] };
    });
  }

  async uploadChunk(params: {
    uploadId: string;
    chunkIndex: number;
    checksumSha256: string;
    data: Buffer;
  }): Promise<{ chunkIndex: number; verified: boolean }> {
    const actualHash = crypto.createHash('sha256').update(params.data).digest('hex');
    if (actualHash !== params.checksumSha256) {
      throw new ValidationError(`Chunk ${params.chunkIndex} checksum mismatch`);
    }

    const upload = await this.repo.withTransaction((tx) =>
      this.repo.findUploadById(tx, params.uploadId),
    );
    if (!upload) {
      throw new NotFoundError(`Upload session ${params.uploadId} not found`);
    }

    const objectKey = `uploads/${params.uploadId}/chunk-${params.chunkIndex}`;
    await this.storage.putObject(SCANS_BUCKET, objectKey, params.data, 'application/octet-stream');

    await this.repo.withTransaction((tx) =>
      this.repo.insertChunk(tx, {
        uploadId: params.uploadId,
        chunkIndex: params.chunkIndex,
        checksumSha256: params.checksumSha256,
        objectKey,
        sizeBytes: params.data.byteLength,
        nowIso: this.clock.now().toISOString(),
      }),
    );

    return { chunkIndex: params.chunkIndex, verified: true };
  }

  async completeUpload(params: {
    uploadId: string;
    traceId: string;
  }): Promise<{
    duplicateBatch: boolean;
    readable: number;
    unreadable: number;
    corrupt: number;
    skippedDuplicates: number;
  }> {
    const { upload, chunks } = await this.repo.withTransaction(async (tx) => {
      const u = await this.repo.findUploadById(tx, params.uploadId);
      if (!u) throw new NotFoundError(`Upload session ${params.uploadId} not found`);
      const c = await this.repo.listChunks(tx, params.uploadId);
      return { upload: u, chunks: c };
    });

    if (chunks.length < upload.total_chunks) {
      throw new ValidationError(
        `Upload incomplete: received ${chunks.length} of ${upload.total_chunks} chunks`,
      );
    }

    const buffers: Buffer[] = [];
    for (const chunk of chunks) {
      buffers.push(await this.storage.getObject(SCANS_BUCKET, chunk.object_key));
    }
    const combined = Buffer.concat(buffers);
    const actualHash = crypto.createHash('sha256').update(combined).digest('hex');
    if (actualHash !== upload.content_hash) {
      throw new ValidationError('Combined batch content hash mismatch');
    }

    const sheetsPayload = JSON.parse(combined.toString('utf8')) as RawScannedSheet[];
    const nowIso = this.clock.now().toISOString();

    const summary = {
      duplicateBatch: false,
      readable: 0,
      unreadable: 0,
      corrupt: 0,
      skippedDuplicates: 0,
    };

    const batchInserted = await this.repo.withTransaction(async (tx) => {
      const inserted = await this.repo.insertBatchIdempotent(tx, {
        id: crypto.randomUUID(),
        batchId: upload.batch_id,
        contentHash: upload.content_hash,
        totalSheets: sheetsPayload.length,
        nowIso,
      });
      await this.repo.markUploadCompleted(tx, upload.id);
      return inserted;
    });

    if (!batchInserted) {
      summary.duplicateBatch = true;
      return summary;
    }

    for (const item of sheetsPayload) {
      const imageKey = `sheets/${upload.batch_id}/${item.candidateId}-s${item.shiftNumber}.img`;
      await this.storage.putObject(
        SCANS_BUCKET,
        imageKey,
        Buffer.from(item.imageBase64, 'base64'),
        'image/png',
      );

      await this.repo.withTransaction(async (tx) => {
        const sheetId = crypto.randomUUID();
        const insertedSheet = await this.repo.insertSheetIdempotent(tx, {
          id: sheetId,
          batchId: upload.batch_id,
          candidateId: item.candidateId,
          shiftNumber: item.shiftNumber,
          imageKey,
          status: item.quality,
          answers: item.quality === 'READABLE' ? (item.answers ?? []) : null,
          nowIso,
        });

        if (!insertedSheet) {
          summary.skippedDuplicates += 1;
          return;
        }

        if (item.quality === 'READABLE') {
          summary.readable += 1;
          const ev = createEventEnvelope({
            type: 'SheetReady',
            version: 1,
            traceId: params.traceId,
            producer: 'scoring-service',
            payload: {
              sheetId: insertedSheet.id,
              candidateId: item.candidateId,
              shiftNumber: item.shiftNumber,
              imageKey,
              answers: item.answers ?? [],
            },
            clock: this.clock,
          });
          await insertOutboxEvent(tx, SCORING_STREAM, ev, this.clock);
        } else if (item.quality === 'UNREADABLE') {
          summary.unreadable += 1;
          await this.repo.insertHumanReview(tx, crypto.randomUUID(), insertedSheet.id, nowIso);
          const ev = createEventEnvelope({
            type: 'SheetUnreadable',
            version: 1,
            traceId: params.traceId,
            producer: 'scoring-service',
            payload: { sheetId: insertedSheet.id, candidateId: item.candidateId, imageKey },
            clock: this.clock,
          });
          await insertOutboxEvent(tx, SCORING_STREAM, ev, this.clock);
        } else {
          summary.corrupt += 1;
          await this.repo.insertQuarantine(
            tx,
            crypto.randomUUID(),
            insertedSheet.id,
            'Corrupt scan image',
            imageKey,
            nowIso,
          );
          const ev = createEventEnvelope({
            type: 'CorruptSheetAlert',
            version: 1,
            traceId: params.traceId,
            producer: 'scoring-service',
            payload: { sheetId: insertedSheet.id, candidateId: item.candidateId, imageKey },
            clock: this.clock,
          });
          await insertOutboxEvent(tx, SCORING_STREAM, ev, this.clock);
        }
      });
    }

    this.logger.info({ traceId: params.traceId, batchId: upload.batch_id, summary }, 'Batch ingested');
    return summary;
  }

  async resolveUnreadableSheet(params: {
    sheetId: string;
    resolvedAnswers: Array<string | null>;
    traceId: string;
  }): Promise<{ sheetId: string; status: string }> {
    const nowIso = this.clock.now().toISOString();
    return this.repo.withTransaction(async (tx) => {
      const updated = await this.repo.resolveReviewSheet(
        tx,
        params.sheetId,
        params.resolvedAnswers,
        nowIso,
      );
      if (!updated) {
        throw new NotFoundError(`Sheet ${params.sheetId} not found`);
      }

      const ev = createEventEnvelope({
        type: 'SheetReady',
        version: 1,
        traceId: params.traceId,
        producer: 'scoring-service',
        payload: {
          sheetId: updated.id,
          candidateId: updated.candidate_id,
          shiftNumber: updated.shift_number,
          imageKey: updated.image_key,
          answers: params.resolvedAnswers,
        },
        clock: this.clock,
      });
      await insertOutboxEvent(tx, SCORING_STREAM, ev, this.clock);

      return { sheetId: updated.id, status: updated.status };
    });
  }

  async listReviewQueue() {
    return this.repo.withTransaction((tx) => this.repo.listReviewQueue(tx));
  }
}
