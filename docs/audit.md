# Hostile Audit Report (Stage 12)

## Invariant Enforcement Matrix

| Invariant | Enforcing Code & DB Constraints |
| --- | --- |
| **1. No double charge / single refund** | `uq_payments_one_success_exam_fee` partial unique index (`services/payments/src/migrations/0001_init.sql`), `UPDATE ... WHERE status = 'INITIATED'` (`payments-repository.ts`), `refunds.objection_id UNIQUE` + `ON CONFLICT (objection_id) DO NOTHING`. |
| **2. No centre+shift overfill** | `CHECK (seats_taken <= capacity)`, `CHECK (ground_floor_taken <= ground_floor_capacity)`, `CHECK (scribe_taken <= scribe_capacity)` (`services/allocation/src/migrations/0001_init.sql`), conditional `UPDATE` in `AllocationRepository.tryReserveSeat`. |
| **3. One seat per candidate & deterministic** | `allocations.candidate_id UNIQUE`, `allocateDeterministic` sorted by `(accessibility, appliedAtMs, id)`. |
| **4. No sheet lost or scored twice** | `scan_batches (batch_id UNIQUE, content_hash UNIQUE)`, `sheets UNIQUE (candidate_id, shift_number)`, `sheet_scores UNIQUE (sheet_id, key_version)`. |
| **5. Full mark traceability** | `sheet_scores` stores `sheet_image_key`, `key_version`, `normalisation_version`, `breakdown`. |
| **6. Publication gate** | `ResultsService.publishResults` checks `Clock.nowMs() >= announcedAt`, `human_review_queue` pending count = 0, and unscored readable sheets = 0. |
| **7. Immutable revisions with reason** | `published_results` (`UNIQUE (candidate_id, revision)`), append-only numbered revisions with `reason`. |
| **8. Invalidated admit cards/QR** | `AdmitCardRepository.invalidateOlderVersions` + `cancelCentreAndAffectedAllocations` mark old cards `INVALID`; `verifyQrToken` checks `status === 'GENERATED'` and latest version. |
| **9. At least one channel, never twice on same** | `notification_logs UNIQUE (candidate_id, channel, result_revision)` + `reconcileSmsAndFallbackToWhatsapp`. |
| **10. Candidate privacy** | `ResultsService.getCandidateResult` enforces `requesterRole === 'ADMIN' || requesterCandidateId === candidateId`; `verifyQrToken` returns zero PII. |

## Prioritised Findings & Fixes Applied

1. **[FIXED] Missing 9-lakh indexes on `allocations` and `sheets`/`sheet_scores`**: Added `idx_allocations_centre_shift_active`, `idx_sheets_readable_shift_id`, and `idx_sheet_scores_key_version`.
2. **[FIXED] Unbounded JSONB `breakdown` fetch in `fetchScoresForKeyVersion`**: Narrowed `SELECT` to `(id, sheet_id, candidate_id, shift_number, raw_marks)` to avoid loading 900k JSONB blobs into memory during normalisation.
3. **[FIXED] Concurrent `publishResults` race**: Added `pg_advisory_xact_lock(9001)` inside `ResultsService.publishResults` transaction to serialize concurrent publication calls.
4. **[OPEN — Documented]** `startExamFeePayment` crash window between `gateway.charge()` and `setGatewayRef()`: if the process crashes before `setGatewayRef`, `gateway_ref` remains `NULL` and requires manual/timeout alert.
5. **[OPEN — Documented]** `AdmitCardService.enqueueReissue` calls `queue.add()` after committing `INVALID` in Postgres; moving reissue dispatch to the transactional outbox would close the Redis-blip gap.

## Secrets & PII Check
- Audited `.env.example`, migrations, and tests: only dev-only placeholders (`pariksha_dev_only`, `dev-qr-signing-secret-change-in-prod`, `dev-dept-hmac-secret-change-in-prod`) and synthetic `@demo.pariksha.local` / seeded UUIDs are present.
