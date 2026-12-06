# Decision Record: Source of Truth When Gateway Callback and Status Query Disagree

## Context
During fee collection for ~9 lakh applicants, payment gateway webhooks (`POST /api/v1/payments/callback`) can time out, arrive duplicated, arrive an hour late, or disagree with the gateway's status query endpoint (`GET /api/v1/gateway/status/:gatewayRef`).

## Decision
1. **Payments stuck in `INITIATED`**: The **gateway status query** is the authoritative source of truth. The background reconciliation job queries the gateway and transitions `INITIATED -> SUCCESS | FAILED` using a conditional `UPDATE ... WHERE status = 'INITIATED'`.
2. **Terminal state immutability**: Once a payment has reached `SUCCESS` or `FAILED`, a subsequent disagreeing callback or query **does not silently flip the state**. Instead:
   - Every incoming report is appended to `payment_events` for a complete audit trail.
   - Disagreements on a terminal state are logged as structured warnings for operations/finance review, and no duplicate `PaymentConfirmed` outbox event is emitted.
3. **Database enforcement**: A partial unique index `uq_payments_one_success_exam_fee ON payments (applicant_id) WHERE purpose = 'EXAM_FEE' AND status = 'SUCCESS'` guarantees Invariant 1 (no applicant is charged the exam fee twice), and `refunds.objection_id UNIQUE` guarantees an upheld objection is refunded at most once.

## Trade-offs
- **Pros**: Eliminates race conditions between late webhooks and reconciliation; prevents double `PaymentConfirmed` events; preserves full auditability in `payment_events`.
- **Cons**: If a fraudulent or buggy `FAILED` webhook beats a `SUCCESS` reconciliation query, the payment stays `FAILED` and the applicant must initiate a new attempt (or ops resolves from `payment_events`), which is strictly safer than flipping a settled ledger state.
