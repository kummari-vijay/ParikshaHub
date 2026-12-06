# Decision Record: Deterministic Centre & Shift Allocation Algorithm

## Context
ParikshaHub allocates ~9 lakh (900,000) applicants across 450 centres (200–1,200 seats each), 30 districts, and 3 shifts. Each applicant submits 3 district preferences and optional accessibility requirements (`needs_ground_floor`, `needs_scribe`).

## Algorithm
1. **Deterministic Ordering**:
   - Partition candidates into **accessibility-needy** (`needs_ground_floor OR needs_scribe`) first, followed by general candidates.
   - Within each group, stably sort by `(applied_at ASC, candidate_id ASC)`.
   - Order `centre_shifts` deterministically by `(district ASC, centre_code ASC, shift_number ASC)`.
2. **Preference Rounds**:
   - For each candidate, attempt `pref_district_1`, then `pref_district_2`, then `pref_district_3`.
   - If all 3 preferred districts are full, fall back to the first available active shift in deterministic order (`preference_rank = 0`).
3. **Database Enforcement (No Check-Then-Insert)**:
   - Seat counters (`seats_taken`, `ground_floor_taken`, `scribe_taken`) are updated with a conditional `UPDATE ... WHERE seats_taken < capacity AND ... RETURNING seats_taken` plus `CHECK` constraints on `centre_shifts` and `UNIQUE (candidate_id)` on `allocations`.
4. **Chunking & Resumability**:
   - Candidates are processed in chunks of 1,000–5,000 with `(last_applied_at, last_candidate_id)` persisted in `allocation_runs`.
5. **Centre Cancellation (Scenario 3)**:
   - Cancelling a centre marks only its shifts `cancelled = TRUE`, its allocations `CANCELLED`, and its admit cards `INVALID`, then re-allocates only those affected candidates and emits `AdmitCardReissueRequested` events.

## Trade-offs
- **Accessibility-first ordering** guarantees ground-floor and scribe seats are not consumed by general applicants before accessibility-needy applicants, at the cost of a small preference shift for general applicants in districts with tight ground-floor capacity.
- **Greedy deterministic scan with per-district cursor** runs in $O(N + M)$ time (under 2 seconds for 9 lakh applicants in memory) and produces byte-identical results on every re-run.
