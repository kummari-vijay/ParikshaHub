# ParikshaHub — Solution Document

## 1. Derived Requirements & Stakeholder Conflicts

| Topic | Conflict / Open Question | Decision |
| --- | --- | --- |
| **Gateway callback vs status query** | Finance wants callbacks authoritative; Ops sees lost/delayed/disagreeing webhooks. | Status query wins for stuck `INITIATED` payments; terminal states are immutable and disagreements are logged to `payment_events`. See [001-payments-source-of-truth.md](decisions/001-payments-source-of-truth.md). |
| **Unreadable OMR sheets vs result deadline** | Exam controller wants fast provisional stats; Legal requires 100% accurate final normalisation. | `CORRUPT` sheets quarantine without blocking; provisional scoring proceeds on `READABLE` sheets; final publication is blocked until `human_review_queue` has 0 `PENDING` items. See [003-unreadable-sheets-gate.md](decisions/003-unreadable-sheets-gate.md). |
| **Allocation fairness vs accessibility** | General applicants want strict `applied_at` order; Accessibility team requires guaranteed ground-floor & scribe seats. | Accessibility-needy candidates are placed first in `(applied_at, id)` order, then general candidates in `(applied_at, id)` order. See [002-allocation-algorithm.md](decisions/002-allocation-algorithm.md). |

## 2. Architecture

```mermaid
flowchart LR
  Web["apps/web (React + Vite)"] --> Pay["payments-service :3001"]
  Web --> Alloc["allocation-service :3002"]
  Web --> Score["scoring-service :3003"]

  Pay --> PayDB[("payments_db")]
  Alloc --> AllocDB[("allocation_db")]
  Score --> ScoreDB[("scoring_db")]

  Pay -->|Outbox| Redis[("Redis Streams & BullMQ")]
  Alloc -->|Outbox| Redis
  Score -->|Outbox| Redis

  Redis --> ACW["admit-card-worker"]
  Redis --> SIW["scan-ingest-worker"]
  Redis --> SW["scoring-worker"]
  Redis --> NW["notification-worker"]

  ACW --> MinIO[("MinIO S3")]
  SIW --> MinIO
```

## 3. Service & Worker Boundaries

- **payments-service (`payments_db`)**: Isolates financial ledger, idempotency keys, fee waivers, and objection refunds from exam operations.
- **allocation-service (`allocation_db`)**: Owns centres, shifts, seat counters, deterministic allocations, and admit card metadata; `admit-card-worker` scales horizontally for PDF/QR generation.
- **scoring-service (`scoring_db`)**: Owns scan ingestion, human review queue, versioned answer keys, scoring/normalisation, immutable result read model, and notification logs; `scan-ingest-worker`, `scoring-worker`, and `notification-worker` isolate CPU/IO-heavy work.

## 4. Short Decision Records

- **Broker choice**: Redis Streams with consumer groups (`XREADGROUP`/`XACK`) + BullMQ for priority/delayed jobs keeps the stack minimal (one Redis cluster) while supporting at-least-once delivery and DLQs.
- **Transactional Outbox & Inbox**: Every state change writes its event to `outbox_events` in the same Postgres transaction; consumers record `event_id` in `inbox_events` in the same transaction as their side effects (`ON CONFLICT DO NOTHING`).
- **Source of truth for payments**: [001-payments-source-of-truth.md](decisions/001-payments-source-of-truth.md).
- **Allocation algorithm**: [002-allocation-algorithm.md](decisions/002-allocation-algorithm.md).
- **When scoring must wait**: [003-unreadable-sheets-gate.md](decisions/003-unreadable-sheets-gate.md).

## 5. Scenario Coverage Matrix

| Scenario | Status | Verification |
| --- | --- | --- |
| 1 — Duplicate/late payment callbacks | **PASS** (unit/in-memory DB) | `tests/stage3.test.ts` |
| 2 — Deterministic allocation (9 lakh) | **PASS** (900k in ~1.0–2.9s) | `tests/stage4.test.ts` |
| 3 — Centre cancellation & selective reissue | **PASS** (unit/in-memory DB) | `tests/stage4.test.ts` |
| 4 — Killed admit-card worker resumes | **PASS** (unit/in-memory DB) | `tests/stage5.test.ts` |
| 5 — High-priority reissue overtakes bulk | **PASS** (unit/priority queue) | `tests/stage5.test.ts` |
| 7 — Resumable & duplicate scan uploads | **PASS** (unit/in-memory DB) | `tests/stage6.test.ts` |
| 8 & 16 — Corrupt quarantine & unreadable review | **PASS** (unit/in-memory DB) | `tests/stage6.test.ts` |
| 10 & 11 — Revised key, rescore saga, worker kill | **PASS** (unit/in-memory DB) | `tests/stage7.test.ts` |
| 12, 13, 14 — Gate, HMAC dept replay, SMS->WhatsApp | **PASS** (unit/in-memory DB) | `tests/stage8.test.ts` |

## 6. Known Limitations

- Docker & PostgreSQL were not available in the build environment, so all automated tests ran against in-memory SQL/Redis/S3 test doubles; live container integration (`docker compose up`) must be verified on a Docker-enabled host.
- `scan-ingest-worker`, `scoring-worker`, and `notification-worker` entrypoints currently expose health/readiness servers and graceful shutdown; their core business logic lives in `ScanIngestService`, `ScoringService`, and `NotificationService` and needs BullMQ/InboxConsumer loop wiring if triggered asynchronously instead of via HTTP.
- No public cloud deployment URL is provisioned (local Docker Compose only).

## 7. AI Usage & Verification

AI assisted in scaffolding services, repositories, migrations, tests, and UI components stage by stage. Every stage was verified with `tsc` strict compilation, ESLint, Vitest unit/property tests (`fast-check`), and React Testing Library tests, followed by a hostile invariant audit (Stage 12).
