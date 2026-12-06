import crypto from 'node:crypto';
import {
  createEventEnvelope,
  insertOutboxEvent,
  type Clock,
  type Logger,
  type SqlExecutor,
} from '@parikshahub/shared';
import {
  AllocationRepository,
  type CandidateRow,
  type CentreShiftRow,
} from '../repositories/allocation-repository.js';

export const ALLOCATION_STREAM = 'allocation:events';

export class AllocationService {
  constructor(
    private readonly repo: AllocationRepository,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  async runChunkedAllocation(params: {
    chunkSize?: number;
    runId?: string;
    traceId: string;
  }): Promise<{ runId: string; allocated: number; unallocated: number }> {
    const chunkSize = params.chunkSize ?? 2000;
    const runId = params.runId ?? crypto.randomUUID();
    const nowIso = this.clock.now().toISOString();

    await this.repo.withTransaction((tx) => this.repo.createRun(tx, runId, nowIso));

    let lastAppliedAt: string | null = null;
    let lastCandidateId: string | null = null;
    let allocated = 0;
    let unallocated = 0;

    while (true) {
      const chunkResult = await this.repo.withTransaction(async (tx) => {
        const chunk = await this.repo.fetchUnallocatedChunk(
          tx,
          chunkSize,
          lastAppliedAt,
          lastCandidateId,
        );
        if (chunk.length === 0) return { count: 0, placed: 0, missed: 0 };

        const shifts = await this.repo.fetchActiveShifts(tx);
        let placed = 0;
        let missed = 0;

        for (const cand of chunk) {
          const ok = await this.placeCandidateInTx(tx, cand, shifts, runId, params.traceId);
          if (ok) placed += 1;
          else missed += 1;
        }

        const last = chunk[chunk.length - 1]!;
        const lastIso =
          last.applied_at instanceof Date
            ? last.applied_at.toISOString()
            : new Date(last.applied_at).toISOString();
        await this.repo.updateRunCheckpoint(
          tx,
          runId,
          lastIso,
          last.id,
          placed,
          this.clock.now().toISOString(),
        );
        lastAppliedAt = lastIso;
        lastCandidateId = last.id;

        return { count: chunk.length, placed, missed };
      });

      allocated += chunkResult.placed;
      unallocated += chunkResult.missed;
      if (chunkResult.count < chunkSize) break;
    }

    await this.repo.withTransaction((tx) =>
      this.repo.completeRun(tx, runId, this.clock.now().toISOString()),
    );

    this.logger.info({ traceId: params.traceId, runId, allocated, unallocated }, 'Allocation run complete');
    return { runId, allocated, unallocated };
  }

  async cancelCentreAndReallocate(params: {
    centreId: string;
    traceId: string;
  }): Promise<{
    cancelledCentreId: string;
    affectedCount: number;
    reallocatedCount: number;
    unallocatedIds: string[];
  }> {
    const runId = crypto.randomUUID();
    const nowIso = this.clock.now().toISOString();

    return this.repo.withTransaction(async (tx) => {
      const affectedIds = await this.repo.cancelCentreAndAffectedAllocations(tx, params.centreId);
      if (affectedIds.length === 0) {
        return {
          cancelledCentreId: params.centreId,
          affectedCount: 0,
          reallocatedCount: 0,
          unallocatedIds: [],
        };
      }

      const candidates = await this.repo.fetchCandidatesByIds(tx, affectedIds);
      const shifts = await this.repo.fetchActiveShifts(tx);

      let reallocatedCount = 0;
      const unallocatedIds: string[] = [];

      for (const cand of candidates) {
        const placed = await this.placeCandidateInTx(tx, cand, shifts, runId, params.traceId);
        if (placed) {
          reallocatedCount += 1;
          const env = createEventEnvelope({
            type: 'AdmitCardReissueRequested',
            version: 1,
            traceId: params.traceId,
            producer: 'allocation-service',
            payload: {
              candidateId: cand.id,
              reason: `Centre ${params.centreId} cancelled`,
            },
            clock: this.clock,
          });
          await insertOutboxEvent(tx, ALLOCATION_STREAM, env, this.clock);
        } else {
          unallocatedIds.push(cand.id);
        }
      }

      const cancelEnv = createEventEnvelope({
        type: 'CentreCancelled',
        version: 1,
        traceId: params.traceId,
        producer: 'allocation-service',
        payload: {
          centreId: params.centreId,
          affectedCount: affectedIds.length,
          reallocatedCount,
          cancelledAt: nowIso,
        },
        clock: this.clock,
      });
      await insertOutboxEvent(tx, ALLOCATION_STREAM, cancelEnv, this.clock);

      return {
        cancelledCentreId: params.centreId,
        affectedCount: affectedIds.length,
        reallocatedCount,
        unallocatedIds,
      };
    });
  }

  private async placeCandidateInTx(
    tx: SqlExecutor,
    cand: CandidateRow,
    shifts: CentreShiftRow[],
    runId: string,
    traceId: string,
  ): Promise<boolean> {
    const prefs: Array<{ rank: 1 | 2 | 3; district: string }> = [
      { rank: 1, district: cand.pref_district_1 },
      { rank: 2, district: cand.pref_district_2 },
      { rank: 3, district: cand.pref_district_3 },
    ];

    for (const pref of prefs) {
      for (const shift of shifts) {
        if (shift.district !== pref.district) continue;
        const seatNumber = await this.repo.tryReserveSeat(
          tx,
          shift.id,
          cand.needs_ground_floor,
          cand.needs_scribe,
        );
        if (seatNumber !== null) {
          await this.recordPlacement(tx, cand.id, shift.id, seatNumber, pref.rank, runId, traceId);
          return true;
        }
      }
    }

    for (const shift of shifts) {
      const seatNumber = await this.repo.tryReserveSeat(
        tx,
        shift.id,
        cand.needs_ground_floor,
        cand.needs_scribe,
      );
      if (seatNumber !== null) {
        await this.recordPlacement(tx, cand.id, shift.id, seatNumber, 0, runId, traceId);
        return true;
      }
    }

    return false;
  }

  private async recordPlacement(
    tx: SqlExecutor,
    candidateId: string,
    centreShiftId: string,
    seatNumber: number,
    preferenceRank: number,
    runId: string,
    traceId: string,
  ): Promise<void> {
    const nowIso = this.clock.now().toISOString();
    await this.repo.upsertAllocation(tx, {
      id: crypto.randomUUID(),
      candidateId,
      centreShiftId,
      seatNumber,
      preferenceRank,
      runId,
      nowIso,
    });

    const env = createEventEnvelope({
      type: 'SeatAllocated',
      version: 1,
      traceId,
      producer: 'allocation-service',
      payload: { candidateId, centreShiftId, seatNumber, preferenceRank },
      clock: this.clock,
    });
    await insertOutboxEvent(tx, ALLOCATION_STREAM, env, this.clock);
  }

  async listCandidatesSummary() {
    return this.repo.withTransaction((tx) => this.repo.listCandidatesSummary(tx));
  }

  async listCentres() {
    return this.repo.withTransaction((tx) => this.repo.listCentres(tx));
  }
}
