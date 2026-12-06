export interface EngineCentreShift {
  id: string;
  centreId: string;
  centreCode: string;
  district: string;
  shiftNumber: number;
  capacity: number;
  seatsTaken: number;
  groundFloorCapacity: number;
  groundFloorTaken: number;
  scribeCapacity: number;
  scribeTaken: number;
  cancelled: boolean;
}

export interface EngineCandidate {
  id: string;
  appliedAtMs: number;
  prefDistrict1: string;
  prefDistrict2: string;
  prefDistrict3: string;
  needsGroundFloor: boolean;
  needsScribe: boolean;
}

export interface EngineAllocation {
  candidateId: string;
  centreShiftId: string;
  seatNumber: number;
  preferenceRank: 0 | 1 | 2 | 3;
}

export interface DeterministicAllocationResult {
  allocations: EngineAllocation[];
  unallocatedCandidateIds: string[];
}

function compareCandidates(a: EngineCandidate, b: EngineCandidate): number {
  const aAcc = a.needsGroundFloor || a.needsScribe ? 0 : 1;
  const bAcc = b.needsGroundFloor || b.needsScribe ? 0 : 1;
  if (aAcc !== bAcc) return aAcc - bAcc;
  if (a.appliedAtMs !== b.appliedAtMs) return a.appliedAtMs - b.appliedAtMs;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareShifts(a: EngineCentreShift, b: EngineCentreShift): number {
  if (a.district !== b.district) return a.district < b.district ? -1 : 1;
  if (a.centreCode !== b.centreCode) return a.centreCode < b.centreCode ? -1 : 1;
  return a.shiftNumber - b.shiftNumber;
}

function canFit(shift: EngineCentreShift, candidate: EngineCandidate): boolean {
  if (shift.cancelled) return false;
  if (shift.seatsTaken >= shift.capacity) return false;
  if (candidate.needsGroundFloor && shift.groundFloorTaken >= shift.groundFloorCapacity) {
    return false;
  }
  if (candidate.needsScribe && shift.scribeTaken >= shift.scribeCapacity) {
    return false;
  }
  return true;
}

function reserveSeat(shift: EngineCentreShift, candidate: EngineCandidate): number {
  shift.seatsTaken += 1;
  if (candidate.needsGroundFloor) shift.groundFloorTaken += 1;
  if (candidate.needsScribe) shift.scribeTaken += 1;
  return shift.seatsTaken;
}

/**
 * Deterministic allocation algorithm:
 * 1. Accessibility candidates first, then general; each group stably sorted by (appliedAtMs, id).
 * 2. Centres/shifts ordered by (district, centreCode, shiftNumber).
 * 3. For each candidate, try preference 1, 2, 3 in order, then deterministic fallback.
 */
export function allocateDeterministic(
  candidatesInput: readonly EngineCandidate[],
  shiftsInput: readonly EngineCentreShift[],
  options: { allowFallback?: boolean } = {},
): DeterministicAllocationResult {
  const allowFallback = options.allowFallback ?? true;
  const sortedCandidates = [...candidatesInput].sort(compareCandidates);
  const shifts = shiftsInput.map((s) => ({ ...s })).sort(compareShifts);

  const byDistrict = new Map<string, EngineCentreShift[]>();
  for (const shift of shifts) {
    if (shift.cancelled) continue;
    let list = byDistrict.get(shift.district);
    if (!list) {
      list = [];
      byDistrict.set(shift.district, list);
    }
    list.push(shift);
  }

  // Track first non-full index per district to keep 9-lakh allocation O(N + M) instead of O(N * M)
  const districtCursor = new Map<string, number>();
  let globalCursor = 0;

  const allocations: EngineAllocation[] = [];
  const unallocatedCandidateIds: string[] = [];

  for (const candidate of sortedCandidates) {
    let placed: EngineAllocation | null = null;
    const prefs: Array<{ rank: 1 | 2 | 3; district: string }> = [
      { rank: 1, district: candidate.prefDistrict1 },
      { rank: 2, district: candidate.prefDistrict2 },
      { rank: 3, district: candidate.prefDistrict3 },
    ];

    for (const pref of prefs) {
      const list = byDistrict.get(pref.district);
      if (!list || list.length === 0) continue;

      let start = districtCursor.get(pref.district) ?? 0;
      while (start < list.length && list[start]!.seatsTaken >= list[start]!.capacity) {
        start += 1;
      }
      districtCursor.set(pref.district, start);

      for (let i = start; i < list.length; i++) {
        const shift = list[i]!;
        if (canFit(shift, candidate)) {
          const seatNumber = reserveSeat(shift, candidate);
          placed = {
            candidateId: candidate.id,
            centreShiftId: shift.id,
            seatNumber,
            preferenceRank: pref.rank,
          };
          break;
        }
      }
      if (placed) break;
    }

    if (!placed && allowFallback) {
      while (
        globalCursor < shifts.length &&
        (shifts[globalCursor]!.cancelled ||
          shifts[globalCursor]!.seatsTaken >= shifts[globalCursor]!.capacity)
      ) {
        globalCursor += 1;
      }
      for (let i = globalCursor; i < shifts.length; i++) {
        const shift = shifts[i]!;
        if (canFit(shift, candidate)) {
          const seatNumber = reserveSeat(shift, candidate);
          placed = {
            candidateId: candidate.id,
            centreShiftId: shift.id,
            seatNumber,
            preferenceRank: 0,
          };
          break;
        }
      }
    }

    if (placed) {
      allocations.push(placed);
    } else {
      unallocatedCandidateIds.push(candidate.id);
    }
  }

  return { allocations, unallocatedCandidateIds };
}

/**
 * Mulberry32 PRNG for repeatable seeded generation (e.g. 9 lakh applicants).
 */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateSeededDataset(
  seed: number,
  candidateCount: number,
  centreCount = 450,
  districtCount = 30,
): { candidates: EngineCandidate[]; shifts: EngineCentreShift[] } {
  const rng = createSeededRng(seed);
  const districts = Array.from({ length: districtCount }, (_, i) => `DIST-${String(i + 1).padStart(2, '0')}`);

  const shifts: EngineCentreShift[] = [];
  for (let c = 0; c < centreCount; c++) {
    const district = districts[c % districtCount]!;
    const centreId = `centre-${c + 1}`;
    const centreCode = `C${String(c + 1).padStart(4, '0')}`;
    const cap = 200 + Math.floor(rng() * 1001); // 200 to 1,200 seats
    for (let s = 1; s <= 3; s++) {
      shifts.push({
        id: `${centreId}-s${s}`,
        centreId,
        centreCode,
        district,
        shiftNumber: s,
        capacity: cap,
        seatsTaken: 0,
        groundFloorCapacity: Math.max(10, Math.floor(cap * 0.15)),
        groundFloorTaken: 0,
        scribeCapacity: Math.max(5, Math.floor(cap * 0.05)),
        scribeTaken: 0,
        cancelled: false,
      });
    }
  }

  const baseTime = 1764500000000;
  const candidates: EngineCandidate[] = new Array(candidateCount);
  for (let i = 0; i < candidateCount; i++) {
    const d1 = Math.floor(rng() * districtCount);
    const d2 = (d1 + 1 + Math.floor(rng() * (districtCount - 1))) % districtCount;
    const d3 = (d2 + 1 + Math.floor(rng() * (districtCount - 1))) % districtCount;
    const needsScribe = rng() < 0.005;
    const needsGroundFloor = needsScribe || rng() < 0.02;

    candidates[i] = {
      id: `cand-${String(i + 1).padStart(7, '0')}`,
      appliedAtMs: baseTime + Math.floor(rng() * 1_000_000),
      prefDistrict1: districts[d1]!,
      prefDistrict2: districts[d2]!,
      prefDistrict3: districts[d3]!,
      needsGroundFloor,
      needsScribe,
    };
  }

  return { candidates, shifts };
}
