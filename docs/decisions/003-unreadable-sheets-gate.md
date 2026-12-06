# Decision Record: When Scoring Must Wait for Unreadable Sheets

## Context
During OMR sheet scanning, a small fraction of sheets are marked `UNREADABLE` (smudged/skewed bubbles, routed to `human_review_queue`) or `CORRUPT` (broken image file, routed to `quarantined_sheets`).

## Decision
1. **Quarantined (`CORRUPT`) sheets**: Never block ingestion or scoring of the batch behind them. They are isolated in `quarantined_sheets` and raise a `CorruptSheetAlert` outbox event for physical re-scan.
2. **Provisional scoring**: `READABLE` sheets are scored immediately upon `SheetReady` so provisional scores and key-objection statistics are available without delay.
3. **Final result publication gate (Invariant 6)**: Final result publication **MUST wait until `human_review_queue` has zero `PENDING` sheets** (and every non-quarantined sheet is scored against the final answer key version), because shift mean/SD normalisation depends on the complete set of valid sheets.

## Trade-offs
- **Pros**: Keeps the ingestion pipeline non-blocking while guaranteeing 100% accurate normalisation and merit ranks before final publication.
- **Cons**: Final publication is gated by human review throughput, so operations must monitor `human_review_queue` depth before the announced publication minute.
