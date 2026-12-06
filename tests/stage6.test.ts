import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FakeClock,
  createLogger,
  type SqlExecutor,
  type SqlQueryResult,
  type TransactionRunner,
} from '../packages/shared/src/index.js';
import {
  ScanIngestRepository,
  type ScanChunkRow,
  type ScanUploadRow,
  type SheetRow,
} from '../services/scoring/src/repositories/scan-ingest-repository.js';
import { ScanIngestService } from '../services/scoring/src/services/scan-ingest-service.js';
import type { ScanObjectStorage } from '../services/scoring/src/services/scan-storage.js';
import { generateSeededBatch } from '../simulators/scan-hub/src/server.js';

class InMemoryScanDb implements SqlExecutor, TransactionRunner {
  public uploads = new Map<string, ScanUploadRow>();
  public chunks: ScanChunkRow[] = [];
  public batches = new Set<string>();
  public batchHashes = new Set<string>();
  public sheets: SheetRow[] = [];
  public reviewQueue = new Map<string, { status: string }>();
  public quarantined = new Set<string>();
  public outbox: Array<{ event_type: string; payload: Record<string, unknown> }> = [];

  async withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return fn(this);
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    if (text.includes('FROM scan_batches WHERE batch_id')) {
      const hit = this.batches.has(String(values[0])) || this.batchHashes.has(String(values[1]));
      return { rows: hit ? [{ id: 'b', batch_id: String(values[0]) } as unknown as T] : [], rowCount: hit ? 1 : 0 };
    }
    if (text.includes('FROM scan_uploads WHERE batch_id')) {
      const found = [...this.uploads.values()].find(
        (u) => u.batch_id === values[0] && u.content_hash === values[1] && u.status === 'IN_PROGRESS',
      );
      return { rows: found ? [found as unknown as T] : [], rowCount: found ? 1 : 0 };
    }
    if (text.includes('INSERT INTO scan_uploads')) {
      const row: ScanUploadRow = {
        id: String(values[0]),
        batch_id: String(values[1]),
        total_chunks: Number(values[2]),
        content_hash: String(values[3]),
        status: 'IN_PROGRESS',
      };
      this.uploads.set(row.id, row);
      return { rows: [row as unknown as T], rowCount: 1 };
    }
    if (text.includes('FROM scan_uploads WHERE id = $1')) {
      const u = this.uploads.get(String(values[0]));
      return { rows: u ? [u as unknown as T] : [], rowCount: u ? 1 : 0 };
    }
    if (text.includes('FROM scan_upload_chunks')) {
      const rows = this.chunks
        .filter((c) => c.upload_id === values[0])
        .sort((a, b) => a.chunk_index - b.chunk_index);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (text.includes('INSERT INTO scan_upload_chunks')) {
      const uploadId = String(values[0]);
      const chunkIndex = Number(values[1]);
      if (!this.chunks.some((c) => c.upload_id === uploadId && c.chunk_index === chunkIndex)) {
        this.chunks.push({
          upload_id: uploadId,
          chunk_index: chunkIndex,
          checksum_sha256: String(values[2]),
          object_key: String(values[3]),
          size_bytes: Number(values[4]),
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('INSERT INTO scan_batches')) {
      const batchId = String(values[1]);
      const hash = String(values[2]);
      if (this.batches.has(batchId) || this.batchHashes.has(hash)) {
        return { rows: [], rowCount: 0 };
      }
      this.batches.add(batchId);
      this.batchHashes.add(hash);
      return { rows: [{ id: String(values[0]) } as unknown as T], rowCount: 1 };
    }
    if (text.includes("UPDATE scan_uploads SET status = 'COMPLETED'")) {
      const u = this.uploads.get(String(values[0]));
      if (u) u.status = 'COMPLETED';
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('INSERT INTO sheets')) {
      const cid = String(values[2]);
      const shift = Number(values[3]);
      if (this.sheets.some((s) => s.candidate_id === cid && s.shift_number === shift)) {
        return { rows: [], rowCount: 0 };
      }
      const row: SheetRow = {
        id: String(values[0]),
        batch_id: String(values[1]),
        candidate_id: cid,
        shift_number: shift,
        image_key: String(values[4]),
        status: values[5] as 'READABLE' | 'UNREADABLE' | 'CORRUPT',
        answers: values[6] ? (JSON.parse(String(values[6])) as Array<string | null>) : null,
      };
      this.sheets.push(row);
      return { rows: [row as unknown as T], rowCount: 1 };
    }
    if (text.includes('INSERT INTO human_review_queue')) {
      this.reviewQueue.set(String(values[1]), { status: 'PENDING' });
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('INSERT INTO quarantined_sheets')) {
      this.quarantined.add(String(values[1]));
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('UPDATE human_review_queue')) {
      const item = this.reviewQueue.get(String(values[0]));
      if (item) item.status = 'RESOLVED';
      return { rows: [], rowCount: 1 };
    }
    if (text.includes("UPDATE sheets SET status = 'READABLE'")) {
      const s = this.sheets.find((x) => x.id === values[0]);
      if (s) {
        s.status = 'READABLE';
        s.answers = JSON.parse(String(values[1])) as Array<string | null>;
      }
      return { rows: s ? [s as unknown as T] : [], rowCount: s ? 1 : 0 };
    }
    if (text.includes('INSERT INTO outbox_events')) {
      this.outbox.push({
        event_type: String(values[2]),
        payload: JSON.parse(String(values[6])) as Record<string, unknown>,
      });
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }
}

class InMemoryScanStorage implements ScanObjectStorage {
  public objects = new Map<string, Buffer>();
  async putObject(bucket: string, key: string, body: Buffer): Promise<void> {
    this.objects.set(`${bucket}/${key}`, body);
  }
  async getObject(bucket: string, key: string): Promise<Buffer> {
    const buf = this.objects.get(`${bucket}/${key}`);
    if (!buf) throw new Error(`Missing ${bucket}/${key}`);
    return buf;
  }
}

describe('Stage 6: Scan ingestion (Scenarios 7, 8, 16, Invariant 4)', () => {
  const logger = createLogger('stage6-test');

  it('Scenario 7: resumable chunked upload resumes from last good chunk and dedupes repeated batch', async () => {
    const db = new InMemoryScanDb();
    const service = new ScanIngestService(
      new ScanIngestRepository(db),
      new InMemoryScanStorage(),
      new FakeClock(),
      logger,
    );

    const batch = generateSeededBatch({ seed: 10, count: 6 });
    const raw = Buffer.from(JSON.stringify(batch), 'utf8');
    const contentHash = crypto.createHash('sha256').update(raw).digest('hex');
    const mid = Math.floor(raw.length / 2);
    const chunks = [raw.subarray(0, mid), raw.subarray(mid)];

    // Attempt 1: upload only chunk 0, then connection breaks
    const init1 = await service.initUpload({ batchId: 'B-1', totalChunks: 2, contentHash });
    expect(init1.alreadyIngested).toBe(false);
    await service.uploadChunk({
      uploadId: init1.uploadId!,
      chunkIndex: 0,
      checksumSha256: crypto.createHash('sha256').update(chunks[0]!).digest('hex'),
      data: chunks[0]!,
    });

    // Reject bad checksum
    await expect(
      service.uploadChunk({
        uploadId: init1.uploadId!,
        chunkIndex: 1,
        checksumSha256: '0000000000000000',
        data: chunks[1]!,
      }),
    ).rejects.toThrow('Chunk 1 checksum mismatch');

    // Attempt 2: resume from chunk 1
    const init2 = await service.initUpload({ batchId: 'B-1', totalChunks: 2, contentHash });
    expect(init2.uploadId).toBe(init1.uploadId);
    expect(init2.uploadedChunkIndices).toEqual([0]);

    await service.uploadChunk({
      uploadId: init2.uploadId!,
      chunkIndex: 1,
      checksumSha256: crypto.createHash('sha256').update(chunks[1]!).digest('hex'),
      data: chunks[1]!,
    });

    const summary = await service.completeUpload({ uploadId: init2.uploadId!, traceId: 't-7' });
    expect(summary).toEqual({
      duplicateBatch: false,
      readable: 6,
      unreadable: 0,
      corrupt: 0,
      skippedDuplicates: 0,
    });

    // Duplicate batch upload creates 0 duplicate sheets
    const initDup = await service.initUpload({ batchId: 'B-1', totalChunks: 2, contentHash });
    expect(initDup.alreadyIngested).toBe(true);
    expect(db.sheets).toHaveLength(6);
  });

  it('Scenarios 8 & 16: corrupt sheet quarantined without blocking; unreadable sheet queued & resolved', async () => {
    const db = new InMemoryScanDb();
    const service = new ScanIngestService(
      new ScanIngestRepository(db),
      new InMemoryScanStorage(),
      new FakeClock(),
      logger,
    );

    const batch = generateSeededBatch({
      seed: 20,
      count: 5,
      sendCorrupt: true,
      sendUnreadable: true,
    });
    const raw = Buffer.from(JSON.stringify(batch), 'utf8');
    const contentHash = crypto.createHash('sha256').update(raw).digest('hex');

    const init = await service.initUpload({ batchId: 'B-2', totalChunks: 1, contentHash });
    await service.uploadChunk({
      uploadId: init.uploadId!,
      chunkIndex: 0,
      checksumSha256: contentHash,
      data: raw,
    });

    const summary = await service.completeUpload({ uploadId: init.uploadId!, traceId: 't-8-16' });
    expect(summary).toEqual({
      duplicateBatch: false,
      readable: 3,
      unreadable: 1,
      corrupt: 1,
      skippedDuplicates: 0,
    });

    expect(db.quarantined.size).toBe(1);
    expect(db.outbox.filter((e) => e.event_type === 'CorruptSheetAlert')).toHaveLength(1);
    expect(db.outbox.filter((e) => e.event_type === 'SheetReady')).toHaveLength(3);

    const unreadableSheet = db.sheets.find((s) => s.status === 'UNREADABLE')!;
    expect(db.reviewQueue.get(unreadableSheet.id)?.status).toBe('PENDING');

    await service.resolveUnreadableSheet({
      sheetId: unreadableSheet.id,
      resolvedAnswers: Array.from({ length: 150 }, () => 'A'),
      traceId: 't-resolve',
    });

    expect(db.reviewQueue.get(unreadableSheet.id)?.status).toBe('RESOLVED');
    expect(db.outbox.filter((e) => e.event_type === 'SheetReady')).toHaveLength(4);
  });
});
