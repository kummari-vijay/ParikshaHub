# Events & Queues

## Event Envelope

All domain events use the versioned envelope defined in `packages/shared/src/events.ts`:

```json
{
  "id": "uuid",
  "type": "PaymentConfirmed",
  "version": 1,
  "occurredAt": "2026-12-01T10:00:00.000Z",
  "traceId": "uuid-or-header",
  "producer": "payments-service",
  "payload": {}
}
```

`EventUpcasterRegistry` upgrades v1 payloads to v2 transparently inside `InboxConsumer`.

## Redis Streams

| Stream | Event Type | Producer | Consumers | Retry / DLQ |
| --- | --- | --- | --- | --- |
| `payments:events` | `PaymentConfirmed`, `RefundIssued` | `payments-service` | `allocation-service` | 3 retries exponential backoff -> `payments:events:dlq` |
| `allocation:events` | `SeatAllocated`, `CentreCancelled`, `AdmitCardReissueRequested` | `allocation-service` | `admit-card-worker` | 3 retries exponential backoff -> `allocation:events:dlq` |
| `scoring:events` | `SheetReady`, `SheetUnreadable`, `CorruptSheetAlert`, `KeyRevised`, `ScoringSagaParkedAlert`, `ResultsPublished` | `scoring-service` | `scoring-worker`, `notification-worker` | 3 retries exponential backoff -> `scoring:events:dlq` |

## BullMQ Queues

- **`admit-card-jobs`**:
  - `BULK_ITEM`: `priority: 10`
  - `REISSUE_ITEM`: `priority: 1` (jumps ahead of bulk jobs)

## How a Department Verifies a Notification

`scoring-service` signs the JSON request body with `HMAC-SHA256` using `DEPARTMENT_HMAC_SECRET` and sends the hex digest in header `x-pariksha-signature`. Departments compute `HMAC_SHA256(secret, JSON.stringify(body))` and compare with `crypto.timingSafeEqual` (implemented in `simulators/department/src/server.ts`).
