import type { SqlExecutor, TransactionRunner } from '@parikshahub/shared';

export interface CandidateRow extends Record<string, unknown> {
  id: string;
  applied_at: string | Date;
  pref_district_1: string;
  pref_district_2: string;
  pref_district_3: string;
  needs_ground_floor: boolean;
  needs_scribe: boolean;
}

export interface CentreShiftRow extends Record<string, unknown> {
  id: string;
  centre_id: string;
  centre_code: string;
  district: string;
  shift_number: number;
  capacity: number;
  seats_taken: number;
  ground_floor_capacity: number;
  ground_floor_taken: number;
  scribe_capacity: number;
  scribe_taken: number;
  cancelled: boolean;
}

export interface AllocationRow extends Record<string, unknown> {
  id: string;
  candidate_id: string;
  centre_shift_id: string;
  seat_number: number;
  preference_rank: number;
  status: 'ALLOCATED' | 'CANCELLED';
  run_id: string;
  allocated_at: string | Date;
}

export class AllocationRepository {
  constructor(private readonly db: SqlExecutor & TransactionRunner) {}

  withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return this.db.withTransaction(fn);
  }

  async createRun(tx: SqlExecutor, runId: string, nowIso: string): Promise<void> {
    await tx.query(
      `INSERT INTO allocation_runs (id, status, processed_count, created_at, updated_at)
       VALUES ($1, 'RUNNING', 0, $2, $2)`,
      [runId, nowIso],
    );
  }

  async updateRunCheckpoint(
    tx: SqlExecutor,
    runId: string,
    lastAppliedAt: string | null,
    lastCandidateId: string | null,
    addedCount: number,
    nowIso: string,
  ): Promise<void> {
    await tx.query(
      `UPDATE allocation_runs
       SET last_applied_at = $2,
           last_candidate_id = $3,
           processed_count = processed_count + $4,
           updated_at = $5
       WHERE id = $1`,
      [runId, lastAppliedAt, lastCandidateId, addedCount, nowIso],
    );
  }

  async completeRun(tx: SqlExecutor, runId: string, nowIso: string): Promise<void> {
    await tx.query(
      `UPDATE allocation_runs SET status = 'COMPLETED', updated_at = $2 WHERE id = $1`,
      [runId, nowIso],
    );
  }

  async fetchUnallocatedChunk(
    tx: SqlExecutor,
    limit: number,
    lastAppliedAt: string | null,
    lastCandidateId: string | null,
  ): Promise<CandidateRow[]> {
    const res = await tx.query<CandidateRow>(
      `SELECT c.id, c.applied_at, c.pref_district_1, c.pref_district_2, c.pref_district_3,
              c.needs_ground_floor, c.needs_scribe
       FROM candidates c
       LEFT JOIN allocations a ON a.candidate_id = c.id AND a.status = 'ALLOCATED'
       WHERE c.fee_confirmed = TRUE
         AND a.id IS NULL
         AND ($1::timestamptz IS NULL OR (c.applied_at, c.id) > ($1::timestamptz, $2::uuid))
       ORDER BY (c.needs_ground_floor OR c.needs_scribe) DESC, c.applied_at ASC, c.id ASC
       LIMIT $3`,
      [lastAppliedAt, lastCandidateId, limit],
    );
    return res.rows;
  }

  async fetchActiveShifts(tx: SqlExecutor): Promise<CentreShiftRow[]> {
    const res = await tx.query<CentreShiftRow>(
      `SELECT cs.id, cs.centre_id, c.code AS centre_code, c.district, cs.shift_number,
              cs.capacity, cs.seats_taken, cs.ground_floor_capacity, cs.ground_floor_taken,
              cs.scribe_capacity, cs.scribe_taken, cs.cancelled
       FROM centre_shifts cs
       JOIN centres c ON c.id = cs.centre_id
       WHERE c.active = TRUE AND cs.cancelled = FALSE
       ORDER BY c.district ASC, c.code ASC, cs.shift_number ASC`,
    );
    return res.rows;
  }

  async tryReserveSeat(
    tx: SqlExecutor,
    centreShiftId: string,
    needsGroundFloor: boolean,
    needsScribe: boolean,
  ): Promise<number | null> {
    const res = await tx.query<{ seats_taken: number }>(
      `UPDATE centre_shifts
       SET seats_taken = seats_taken + 1,
           ground_floor_taken = ground_floor_taken + CASE WHEN $2 THEN 1 ELSE 0 END,
           scribe_taken = scribe_taken + CASE WHEN $3 THEN 1 ELSE 0 END
       WHERE id = $1
         AND cancelled = FALSE
         AND seats_taken < capacity
         AND ($2 = FALSE OR ground_floor_taken < ground_floor_capacity)
         AND ($3 = FALSE OR scribe_taken < scribe_capacity)
       RETURNING seats_taken`,
      [centreShiftId, needsGroundFloor, needsScribe],
    );
    return res.rows[0]?.seats_taken ?? null;
  }

  async upsertAllocation(
    tx: SqlExecutor,
    params: {
      id: string;
      candidateId: string;
      centreShiftId: string;
      seatNumber: number;
      preferenceRank: number;
      runId: string;
      nowIso: string;
    },
  ): Promise<AllocationRow> {
    const res = await tx.query<AllocationRow>(
      `INSERT INTO allocations (
        id, candidate_id, centre_shift_id, seat_number, preference_rank, status, run_id, allocated_at
      ) VALUES ($1, $2, $3, $4, $5, 'ALLOCATED', $6, $7)
      ON CONFLICT (candidate_id) DO UPDATE SET
        centre_shift_id = EXCLUDED.centre_shift_id,
        seat_number = EXCLUDED.seat_number,
        preference_rank = EXCLUDED.preference_rank,
        status = 'ALLOCATED',
        run_id = EXCLUDED.run_id,
        allocated_at = EXCLUDED.allocated_at
      RETURNING *`,
      [
        params.id,
        params.candidateId,
        params.centreShiftId,
        params.seatNumber,
        params.preferenceRank,
        params.runId,
        params.nowIso,
      ],
    );
    return res.rows[0]!;
  }

  async cancelCentreAndAffectedAllocations(
    tx: SqlExecutor,
    centreId: string,
  ): Promise<string[]> {
    await tx.query(`UPDATE centres SET active = FALSE WHERE id = $1`, [centreId]);
    await tx.query(`UPDATE centre_shifts SET cancelled = TRUE WHERE centre_id = $1`, [centreId]);

    const affected = await tx.query<{ candidate_id: string }>(
      `UPDATE allocations a
       SET status = 'CANCELLED'
       FROM centre_shifts cs
       WHERE a.centre_shift_id = cs.id
         AND cs.centre_id = $1
         AND a.status = 'ALLOCATED'
       RETURNING a.candidate_id`,
      [centreId],
    );

    const candidateIds = affected.rows.map((r) => r.candidate_id);
    if (candidateIds.length > 0) {
      await tx.query(
        `UPDATE admit_cards SET status = 'INVALID' WHERE candidate_id = ANY($1::uuid[]) AND status <> 'INVALID'`,
        [candidateIds],
      );
    }
    return candidateIds;
  }

  async fetchCandidatesByIds(tx: SqlExecutor, candidateIds: string[]): Promise<CandidateRow[]> {
    if (candidateIds.length === 0) return [];
    const res = await tx.query<CandidateRow>(
      `SELECT id, applied_at, pref_district_1, pref_district_2, pref_district_3,
              needs_ground_floor, needs_scribe
       FROM candidates
       WHERE id = ANY($1::uuid[])
       ORDER BY (needs_ground_floor OR needs_scribe) DESC, applied_at ASC, id ASC`,
      [candidateIds],
    );
    return res.rows;
  }

  async listCandidatesSummary(tx: SqlExecutor): Promise<{
    total: number;
    allocated: number;
    items: Array<{
      id: string;
      pref_district_1: string;
      needs_ground_floor: boolean;
      needs_scribe: boolean;
      fee_confirmed: boolean;
      allocation_status: string | null;
      seat_number: number | null;
    }>;
  }> {
    const countRes = await tx.query<{ total: number; allocated: number }>(
      `SELECT COUNT(c.id)::int AS total,
              COUNT(a.id)::int AS allocated
       FROM candidates c
       LEFT JOIN allocations a ON a.candidate_id = c.id AND a.status = 'ALLOCATED'`,
    );
    const itemsRes = await tx.query<{
      id: string;
      pref_district_1: string;
      needs_ground_floor: boolean;
      needs_scribe: boolean;
      fee_confirmed: boolean;
      allocation_status: string | null;
      seat_number: number | null;
    }>(
      `SELECT c.id, c.pref_district_1, c.needs_ground_floor, c.needs_scribe, c.fee_confirmed,
              a.status AS allocation_status, a.seat_number
       FROM candidates c
       LEFT JOIN allocations a ON a.candidate_id = c.id AND a.status = 'ALLOCATED'
       ORDER BY c.applied_at ASC, c.id ASC
       LIMIT 200`,
    );
    return {
      total: Number(countRes.rows[0]?.total ?? 0),
      allocated: Number(countRes.rows[0]?.allocated ?? 0),
      items: itemsRes.rows,
    };
  }

  async listCentres(tx: SqlExecutor): Promise<
    Array<{
      id: string;
      code: string;
      name: string;
      district: string;
      active: boolean;
      capacity: number;
      seats_taken: number;
    }>
  > {
    const res = await tx.query<{
      id: string;
      code: string;
      name: string;
      district: string;
      active: boolean;
      capacity: number;
      seats_taken: number;
    }>(
      `SELECT c.id, c.code, c.name, c.district, c.active,
              COALESCE(SUM(cs.capacity), 0)::int AS capacity,
              COALESCE(SUM(cs.seats_taken), 0)::int AS seats_taken
       FROM centres c
       LEFT JOIN centre_shifts cs ON cs.centre_id = c.id
       GROUP BY c.id
       ORDER BY c.district ASC, c.code ASC`,
    );
    return res.rows;
  }
}
