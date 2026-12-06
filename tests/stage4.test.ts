import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  FakeClock,
  createLogger,
  type SqlExecutor,
  type SqlQueryResult,
  type TransactionRunner,
} from '../packages/shared/src/index.js';
import {
  allocateDeterministic,
  generateSeededDataset,
  type EngineCandidate,
  type EngineCentreShift,
} from '../services/allocation/src/services/allocation-engine.js';
import {
  AllocationRepository,
  type AllocationRow,
  type CandidateRow,
  type CentreShiftRow,
} from '../services/allocation/src/repositories/allocation-repository.js';
import { AllocationService } from '../services/allocation/src/services/allocation-service.js';

describe('Stage 4: Deterministic Allocation (Scenarios 2 & 3, Invariants 2 & 3)', () => {
  it('fast-check property: no overfill, one seat each, accessibility met, byte-identical on re-run', () => {
    const districts = ['D1', 'D2', 'D3'];

    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            idNum: fc.integer({ min: 1, max: 100000 }),
            appliedAtMs: fc.integer({ min: 1000, max: 5000 }),
            d1: fc.constantFrom(...districts),
            d2: fc.constantFrom(...districts),
            d3: fc.constantFrom(...districts),
            needsGroundFloor: fc.boolean(),
            needsScribe: fc.boolean(),
          }),
          { minLength: 1, maxLength: 80 },
        ),
        fc.array(
          fc.record({
            district: fc.constantFrom(...districts),
            capacity: fc.integer({ min: 1, max: 20 }),
          }),
          { minLength: 1, maxLength: 10 },
        ),
        (rawCandidates, rawCentres) => {
          const seenIds = new Set<number>();
          const candidates: EngineCandidate[] = [];
          for (const rc of rawCandidates) {
            if (seenIds.has(rc.idNum)) continue;
            seenIds.add(rc.idNum);
            candidates.push({
              id: `c-${rc.idNum}`,
              appliedAtMs: rc.appliedAtMs,
              prefDistrict1: rc.d1,
              prefDistrict2: rc.d2,
              prefDistrict3: rc.d3,
              needsGroundFloor: rc.needsGroundFloor || rc.needsScribe,
              needsScribe: rc.needsScribe,
            });
          }

          const shifts: EngineCentreShift[] = rawCentres.map((c, idx) => ({
            id: `cs-${idx + 1}`,
            centreId: `centre-${idx + 1}`,
            centreCode: `C${String(idx + 1).padStart(3, '0')}`,
            district: c.district,
            shiftNumber: 1,
            capacity: c.capacity,
            seatsTaken: 0,
            groundFloorCapacity: Math.ceil(c.capacity * 0.5),
            groundFloorTaken: 0,
            scribeCapacity: Math.ceil(c.capacity * 0.5),
            scribeTaken: 0,
            cancelled: false,
          }));

          const run1 = allocateDeterministic(candidates, shifts);
          const shuffledCandidates = [...candidates].reverse();
          const shuffledShifts = [...shifts].reverse();
          const run2 = allocateDeterministic(shuffledCandidates, shuffledShifts);

          // Determinism: byte-identical output even when inputs are reordered
          expect(JSON.stringify(run1)).toBe(JSON.stringify(run2));

          // Invariant 3: each allocated candidate holds exactly one seat
          const allocatedCandIds = new Set(run1.allocations.map((a) => a.candidateId));
          expect(allocatedCandIds.size).toBe(run1.allocations.length);

          // Invariant 2: no centre+shift gets more candidates than seats & accessibility met
          const shiftCounts = new Map<string, { total: number; gf: number; scribe: number }>();
          const candMap = new Map(candidates.map((c) => [c.id, c]));
          const shiftMap = new Map(shifts.map((s) => [s.id, s]));

          for (const alloc of run1.allocations) {
            const count = shiftCounts.get(alloc.centreShiftId) ?? { total: 0, gf: 0, scribe: 0 };
            const cand = candMap.get(alloc.candidateId)!;
            count.total += 1;
            if (cand.needsGroundFloor) count.gf += 1;
            if (cand.needsScribe) count.scribe += 1;
            shiftCounts.set(alloc.centreShiftId, count);
          }

          for (const [shiftId, count] of shiftCounts.entries()) {
            const shift = shiftMap.get(shiftId)!;
            expect(count.total).toBeLessThanOrEqual(shift.capacity);
            expect(count.gf).toBeLessThanOrEqual(shift.groundFloorCapacity);
            expect(count.scribe).toBeLessThanOrEqual(shift.scribeCapacity);
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  it('Scenario 2: allocates 9 lakh (900,000) applicants deterministically with timing', () => {
    const t0 = performance.now();
    const { candidates, shifts } = generateSeededDataset(123, 900_000, 450, 30);
    const tGen = performance.now() - t0;

    const tAllocStart = performance.now();
    const result = allocateDeterministic(candidates, shifts);
    const tAlloc = performance.now() - tAllocStart;

    console.info(
      `[9L Benchmark] generated=${candidates.length} in ${tGen.toFixed(1)}ms, allocated=${result.allocations.length}, unallocated=${result.unallocatedCandidateIds.length} in ${tAlloc.toFixed(1)}ms`,
    );

    expect(result.allocations.length + result.unallocatedCandidateIds.length).toBe(900_000);
    expect(result.allocations.length).toBeGreaterThan(800_000);

    // Verify no centre+shift overfill
    const counts = new Map<string, number>();
    for (const a of result.allocations) {
      counts.set(a.centreShiftId, (counts.get(a.centreShiftId) ?? 0) + 1);
    }
    for (const s of shifts) {
      expect(counts.get(s.id) ?? 0).toBeLessThanOrEqual(s.capacity);
    }
  }, 20_000);

  it('Scenario 3: centre cancellation moves only affected candidates and invalidates old admit cards', async () => {
    const shifts: CentreShiftRow[] = [
      {
        id: 'cs-1',
        centre_id: 'centre-1',
        centre_code: 'C001',
        district: 'D1',
        shift_number: 1,
        capacity: 2,
        seats_taken: 2,
        ground_floor_capacity: 1,
        ground_floor_taken: 0,
        scribe_capacity: 1,
        scribe_taken: 0,
        cancelled: false,
      },
      {
        id: 'cs-2',
        centre_id: 'centre-2',
        centre_code: 'C002',
        district: 'D1',
        shift_number: 1,
        capacity: 5,
        seats_taken: 1,
        ground_floor_capacity: 2,
        ground_floor_taken: 0,
        scribe_capacity: 1,
        scribe_taken: 0,
        cancelled: false,
      },
    ];

    const candidates: CandidateRow[] = [
      {
        id: 'cand-1',
        applied_at: '2026-12-01T10:00:00.000Z',
        pref_district_1: 'D1',
        pref_district_2: 'D2',
        pref_district_3: 'D3',
        needs_ground_floor: false,
        needs_scribe: false,
      },
      {
        id: 'cand-2',
        applied_at: '2026-12-01T10:01:00.000Z',
        pref_district_1: 'D1',
        pref_district_2: 'D2',
        pref_district_3: 'D3',
        needs_ground_floor: false,
        needs_scribe: false,
      },
      {
        id: 'cand-3',
        applied_at: '2026-12-01T10:02:00.000Z',
        pref_district_1: 'D1',
        pref_district_2: 'D2',
        pref_district_3: 'D3',
        needs_ground_floor: false,
        needs_scribe: false,
      },
    ];

    const allocations = new Map<string, AllocationRow>([
      [
        'cand-1',
        {
          id: 'al-1',
          candidate_id: 'cand-1',
          centre_shift_id: 'cs-1',
          seat_number: 1,
          preference_rank: 1,
          status: 'ALLOCATED',
          run_id: 'r1',
          allocated_at: '2026-12-01T10:05:00.000Z',
        },
      ],
      [
        'cand-2',
        {
          id: 'al-2',
          candidate_id: 'cand-2',
          centre_shift_id: 'cs-1',
          seat_number: 2,
          preference_rank: 1,
          status: 'ALLOCATED',
          run_id: 'r1',
          allocated_at: '2026-12-01T10:05:00.000Z',
        },
      ],
      [
        'cand-3',
        {
          id: 'al-3',
          candidate_id: 'cand-3',
          centre_shift_id: 'cs-2',
          seat_number: 1,
          preference_rank: 1,
          status: 'ALLOCATED',
          run_id: 'r1',
          allocated_at: '2026-12-01T10:05:00.000Z',
        },
      ],
    ]);

    const admitCards = new Map<string, string>([
      ['cand-1', 'GENERATED'],
      ['cand-2', 'GENERATED'],
      ['cand-3', 'GENERATED'],
    ]);

    const outbox: Array<{ event_type: string; payload: Record<string, unknown> }> = [];

    const db: SqlExecutor & TransactionRunner = {
      async withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
        return fn(this);
      },
      async query<T extends Record<string, unknown> = Record<string, unknown>>(
        text: string,
        values: unknown[] = [],
      ): Promise<SqlQueryResult<T>> {
        if (text.includes('UPDATE centres SET active = FALSE')) {
          return { rows: [], rowCount: 1 };
        }
        if (text.includes('UPDATE centre_shifts SET cancelled = TRUE')) {
          for (const s of shifts) if (s.centre_id === values[0]) s.cancelled = true;
          return { rows: [], rowCount: 1 };
        }
        if (text.includes('UPDATE allocations a')) {
          const centreId = String(values[0]);
          const cancelledIds: Array<{ candidate_id: string }> = [];
          const shiftIds = new Set(shifts.filter((s) => s.centre_id === centreId).map((s) => s.id));
          for (const a of allocations.values()) {
            if (shiftIds.has(a.centre_shift_id) && a.status === 'ALLOCATED') {
              a.status = 'CANCELLED';
              cancelledIds.push({ candidate_id: a.candidate_id });
            }
          }
          return { rows: cancelledIds as unknown as T[], rowCount: cancelledIds.length };
        }
        if (text.includes("UPDATE admit_cards SET status = 'INVALID'")) {
          const ids = values[0] as string[];
          for (const id of ids) admitCards.set(id, 'INVALID');
          return { rows: [], rowCount: ids.length };
        }
        if (text.includes('FROM candidates')) {
          const ids = new Set(values[0] as string[]);
          const rows = candidates.filter((c) => ids.has(c.id));
          return { rows: rows as unknown as T[], rowCount: rows.length };
        }
        if (text.includes('FROM centre_shifts cs')) {
          const rows = shifts.filter((s) => !s.cancelled);
          return { rows: rows as unknown as T[], rowCount: rows.length };
        }
        if (text.includes('UPDATE centre_shifts')) {
          const s = shifts.find((x) => x.id === values[0]);
          if (!s || s.cancelled || s.seats_taken >= s.capacity) return { rows: [], rowCount: 0 };
          s.seats_taken += 1;
          return { rows: [{ seats_taken: s.seats_taken } as unknown as T], rowCount: 1 };
        }
        if (text.includes('INSERT INTO allocations')) {
          allocations.set(String(values[1]), {
            id: String(values[0]),
            candidate_id: String(values[1]),
            centre_shift_id: String(values[2]),
            seat_number: Number(values[3]),
            preference_rank: Number(values[4]),
            status: 'ALLOCATED',
            run_id: String(values[5]),
            allocated_at: String(values[6]),
          });
          return { rows: [], rowCount: 1 };
        }
        if (text.includes('INSERT INTO outbox_events')) {
          outbox.push({
            event_type: String(values[2]),
            payload: JSON.parse(String(values[6])) as Record<string, unknown>,
          });
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };

    const service = new AllocationService(
      new AllocationRepository(db),
      new FakeClock(),
      createLogger('stage4-test'),
    );

    const res = await service.cancelCentreAndReallocate({
      centreId: 'centre-1',
      traceId: 'trace-cancel',
    });

    expect(res.affectedCount).toBe(2);
    expect(res.reallocatedCount).toBe(2);
    expect(allocations.get('cand-1')?.centre_shift_id).toBe('cs-2');
    expect(allocations.get('cand-2')?.centre_shift_id).toBe('cs-2');
    // cand-3 untouched!
    expect(allocations.get('cand-3')?.seat_number).toBe(1);
    expect(admitCards.get('cand-1')).toBe('INVALID');
    expect(admitCards.get('cand-2')).toBe('INVALID');
    expect(admitCards.get('cand-3')).toBe('GENERATED');

    const reissues = outbox.filter((e) => e.event_type === 'AdmitCardReissueRequested');
    expect(reissues).toHaveLength(2);
  });
});
