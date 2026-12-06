import type { SqlExecutor, TransactionRunner } from '@parikshahub/shared';

export interface AdmitCardRow extends Record<string, unknown> {
  id: string;
  candidate_id: string;
  allocation_id: string;
  version: number;
  status: 'PENDING' | 'GENERATED' | 'INVALID';
  pdf_key: string | null;
  qr_token: string | null;
  created_at: string | Date;
}

export interface AllocatedCandidateInfo extends Record<string, unknown> {
  candidate_id: string;
  allocation_id: string;
  centre_code: string;
  shift_number: number;
  seat_number: number;
}

export class AdmitCardRepository {
  constructor(private readonly db: SqlExecutor & TransactionRunner) {}

  withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return this.db.withTransaction(fn);
  }

  async fetchAllocatedChunk(
    tx: SqlExecutor,
    afterCandidateId: string | null,
    limit: number,
  ): Promise<AllocatedCandidateInfo[]> {
    const res = await tx.query<AllocatedCandidateInfo>(
      `SELECT a.candidate_id, a.id AS allocation_id, c.code AS centre_code,
              cs.shift_number, a.seat_number
       FROM allocations a
       JOIN centre_shifts cs ON cs.id = a.centre_shift_id
       JOIN centres c ON c.id = cs.centre_id
       WHERE a.status = 'ALLOCATED'
         AND ($1::uuid IS NULL OR a.candidate_id > $1::uuid)
       ORDER BY a.candidate_id ASC
       LIMIT $2`,
      [afterCandidateId, limit],
    );
    return res.rows;
  }

  async fetchCandidateAllocation(
    tx: SqlExecutor,
    candidateId: string,
  ): Promise<AllocatedCandidateInfo | null> {
    const res = await tx.query<AllocatedCandidateInfo>(
      `SELECT a.candidate_id, a.id AS allocation_id, c.code AS centre_code,
              cs.shift_number, a.seat_number
       FROM allocations a
       JOIN centre_shifts cs ON cs.id = a.centre_shift_id
       JOIN centres c ON c.id = cs.centre_id
       WHERE a.candidate_id = $1 AND a.status = 'ALLOCATED'`,
      [candidateId],
    );
    return res.rows[0] ?? null;
  }

  async getLatestVersion(tx: SqlExecutor, candidateId: string): Promise<number> {
    const res = await tx.query<{ max_v: number | null }>(
      `SELECT MAX(version) AS max_v FROM admit_cards WHERE candidate_id = $1`,
      [candidateId],
    );
    return res.rows[0]?.max_v ?? 0;
  }

  async invalidateOlderVersions(
    tx: SqlExecutor,
    candidateId: string,
    belowVersion: number,
  ): Promise<void> {
    await tx.query(
      `UPDATE admit_cards SET status = 'INVALID' WHERE candidate_id = $1 AND version < $2`,
      [candidateId, belowVersion],
    );
  }

  async insertAdmitCardIdempotent(
    tx: SqlExecutor,
    card: {
      id: string;
      candidateId: string;
      allocationId: string;
      version: number;
      pdfKey: string;
      qrToken: string;
      nowIso: string;
    },
  ): Promise<AdmitCardRow | null> {
    const res = await tx.query<AdmitCardRow>(
      `INSERT INTO admit_cards (
        id, candidate_id, allocation_id, version, status, pdf_key, qr_token, created_at
      ) VALUES ($1, $2, $3, $4, 'GENERATED', $5, $6, $7)
      ON CONFLICT (candidate_id, version) DO NOTHING
      RETURNING *`,
      [
        card.id,
        card.candidateId,
        card.allocationId,
        card.version,
        card.pdfKey,
        card.qrToken,
        card.nowIso,
      ],
    );
    return res.rows[0] ?? null;
  }

  async findCardByVersion(
    tx: SqlExecutor,
    candidateId: string,
    version: number,
  ): Promise<AdmitCardRow | null> {
    const res = await tx.query<AdmitCardRow>(
      `SELECT * FROM admit_cards WHERE candidate_id = $1 AND version = $2`,
      [candidateId, version],
    );
    return res.rows[0] ?? null;
  }

  async findLatestCard(tx: SqlExecutor, candidateId: string): Promise<AdmitCardRow | null> {
    const res = await tx.query<AdmitCardRow>(
      `SELECT * FROM admit_cards WHERE candidate_id = $1 ORDER BY version DESC LIMIT 1`,
      [candidateId],
    );
    return res.rows[0] ?? null;
  }
}
