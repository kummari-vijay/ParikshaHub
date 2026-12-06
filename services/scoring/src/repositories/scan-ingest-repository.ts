import type { SqlExecutor, TransactionRunner } from '@parikshahub/shared';

export interface ScanUploadRow extends Record<string, unknown> {
  id: string;
  batch_id: string;
  total_chunks: number;
  content_hash: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
}

export interface ScanChunkRow extends Record<string, unknown> {
  upload_id: string;
  chunk_index: number;
  checksum_sha256: string;
  object_key: string;
  size_bytes: number;
}

export interface SheetRow extends Record<string, unknown> {
  id: string;
  batch_id: string;
  candidate_id: string;
  shift_number: number;
  image_key: string;
  status: 'READABLE' | 'UNREADABLE' | 'CORRUPT';
  answers: Array<string | null> | null;
}

export class ScanIngestRepository {
  constructor(private readonly db: SqlExecutor & TransactionRunner) {}

  withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return this.db.withTransaction(fn);
  }

  async findBatchByIdOrHash(
    tx: SqlExecutor,
    batchId: string,
    contentHash: string,
  ): Promise<{ id: string; batch_id: string } | null> {
    const res = await tx.query<{ id: string; batch_id: string }>(
      `SELECT id, batch_id FROM scan_batches WHERE batch_id = $1 OR content_hash = $2 LIMIT 1`,
      [batchId, contentHash],
    );
    return res.rows[0] ?? null;
  }

  async findInProgressUpload(
    tx: SqlExecutor,
    batchId: string,
    contentHash: string,
  ): Promise<ScanUploadRow | null> {
    const res = await tx.query<ScanUploadRow>(
      `SELECT * FROM scan_uploads WHERE batch_id = $1 AND content_hash = $2 AND status = 'IN_PROGRESS' LIMIT 1`,
      [batchId, contentHash],
    );
    return res.rows[0] ?? null;
  }

  async createUpload(
    tx: SqlExecutor,
    upload: {
      id: string;
      batchId: string;
      totalChunks: number;
      contentHash: string;
      nowIso: string;
    },
  ): Promise<ScanUploadRow> {
    const res = await tx.query<ScanUploadRow>(
      `INSERT INTO scan_uploads (id, batch_id, total_chunks, content_hash, status, created_at)
       VALUES ($1, $2, $3, $4, 'IN_PROGRESS', $5)
       RETURNING *`,
      [upload.id, upload.batchId, upload.totalChunks, upload.contentHash, upload.nowIso],
    );
    return res.rows[0]!;
  }

  async findUploadById(tx: SqlExecutor, uploadId: string): Promise<ScanUploadRow | null> {
    const res = await tx.query<ScanUploadRow>(`SELECT * FROM scan_uploads WHERE id = $1`, [
      uploadId,
    ]);
    return res.rows[0] ?? null;
  }

  async listChunks(tx: SqlExecutor, uploadId: string): Promise<ScanChunkRow[]> {
    const res = await tx.query<ScanChunkRow>(
      `SELECT * FROM scan_upload_chunks WHERE upload_id = $1 ORDER BY chunk_index ASC`,
      [uploadId],
    );
    return res.rows;
  }

  async insertChunk(
    tx: SqlExecutor,
    chunk: {
      uploadId: string;
      chunkIndex: number;
      checksumSha256: string;
      objectKey: string;
      sizeBytes: number;
      nowIso: string;
    },
  ): Promise<void> {
    await tx.query(
      `INSERT INTO scan_upload_chunks (
        upload_id, chunk_index, checksum_sha256, object_key, size_bytes, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (upload_id, chunk_index) DO NOTHING`,
      [
        chunk.uploadId,
        chunk.chunkIndex,
        chunk.checksumSha256,
        chunk.objectKey,
        chunk.sizeBytes,
        chunk.nowIso,
      ],
    );
  }

  async insertBatchIdempotent(
    tx: SqlExecutor,
    batch: {
      id: string;
      batchId: string;
      contentHash: string;
      totalSheets: number;
      nowIso: string;
    },
  ): Promise<boolean> {
    const res = await tx.query(
      `INSERT INTO scan_batches (id, batch_id, content_hash, total_sheets, status, created_at)
       VALUES ($1, $2, $3, $4, 'INGESTED', $5)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [batch.id, batch.batchId, batch.contentHash, batch.totalSheets, batch.nowIso],
    );
    return (res.rowCount ?? res.rows.length) > 0;
  }

  async markUploadCompleted(tx: SqlExecutor, uploadId: string): Promise<void> {
    await tx.query(`UPDATE scan_uploads SET status = 'COMPLETED' WHERE id = $1`, [uploadId]);
  }

  async insertSheetIdempotent(
    tx: SqlExecutor,
    sheet: {
      id: string;
      batchId: string;
      candidateId: string;
      shiftNumber: number;
      imageKey: string;
      status: 'READABLE' | 'UNREADABLE' | 'CORRUPT';
      answers: Array<string | null> | null;
      nowIso: string;
    },
  ): Promise<SheetRow | null> {
    const res = await tx.query<SheetRow>(
      `INSERT INTO sheets (
        id, batch_id, candidate_id, shift_number, image_key, status, answers, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
      ON CONFLICT (candidate_id, shift_number) DO NOTHING
      RETURNING *`,
      [
        sheet.id,
        sheet.batchId,
        sheet.candidateId,
        sheet.shiftNumber,
        sheet.imageKey,
        sheet.status,
        sheet.answers ? JSON.stringify(sheet.answers) : null,
        sheet.nowIso,
      ],
    );
    return res.rows[0] ?? null;
  }

  async insertHumanReview(
    tx: SqlExecutor,
    id: string,
    sheetId: string,
    nowIso: string,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO human_review_queue (id, sheet_id, status, created_at)
       VALUES ($1, $2, 'PENDING', $3)
       ON CONFLICT (sheet_id) DO NOTHING`,
      [id, sheetId, nowIso],
    );
  }

  async insertQuarantine(
    tx: SqlExecutor,
    id: string,
    sheetId: string,
    reason: string,
    imageKey: string,
    nowIso: string,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO quarantined_sheets (id, sheet_id, reason, image_key, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (sheet_id) DO NOTHING`,
      [id, sheetId, reason, imageKey, nowIso],
    );
  }

  async resolveReviewSheet(
    tx: SqlExecutor,
    sheetId: string,
    answers: Array<string | null>,
    nowIso: string,
  ): Promise<SheetRow | null> {
    await tx.query(
      `UPDATE human_review_queue
       SET status = 'RESOLVED', resolved_answers = $2::jsonb, resolved_at = $3
       WHERE sheet_id = $1`,
      [sheetId, JSON.stringify(answers), nowIso],
    );

    const res = await tx.query<SheetRow>(
      `UPDATE sheets SET status = 'READABLE', answers = $2::jsonb WHERE id = $1 RETURNING *`,
      [sheetId, JSON.stringify(answers)],
    );
    return res.rows[0] ?? null;
  }

  async countPendingUnreadable(tx: SqlExecutor): Promise<number> {
    const res = await tx.query<{ count: string | number }>(
      `SELECT COUNT(*)::int AS count FROM human_review_queue WHERE status = 'PENDING'`,
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async listReviewQueue(tx: SqlExecutor): Promise<
    Array<{
      sheet_id: string;
      candidate_id: string;
      status: 'PENDING' | 'RESOLVED';
    }>
  > {
    const res = await tx.query<{
      sheet_id: string;
      candidate_id: string;
      status: 'PENDING' | 'RESOLVED';
    }>(
      `SELECT q.sheet_id, s.candidate_id, q.status
       FROM human_review_queue q
       JOIN sheets s ON s.id = q.sheet_id
       ORDER BY q.created_at DESC
       LIMIT 100`,
    );
    return res.rows;
  }
}
