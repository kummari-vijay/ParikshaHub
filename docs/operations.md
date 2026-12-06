# Operations Runbook

## Deployed Setup
- Single-host / multi-container Docker Compose (`postgres:16`, `redis:7`, `minio`, 3 Express services, 4 worker types, 5 simulators, React + Vite web).
- Each process exposes `/health` and `/ready` and handles `SIGTERM` gracefully.

## Admit Card Release & Result Day Handling
1. **Admit Card Release**:
   - Scale workers: `docker compose up -d --scale admit-card-worker=5`.
   - Status and pre-signed URLs are cached in Redis (`admit:status:*`, `admit:url:*`) and rate-limited (30/min per IP) so burst downloads do not hit Postgres or MinIO directly.
2. **Result Day**:
   - Confirm `human_review_queue` has 0 `PENDING` rows and all `READABLE` sheets are scored against the `FINAL` key.
   - Pre-warm `result:*` in Redis via `POST /api/v1/results/publish` before the announced minute.
   - Lookups read from Redis/read-model (`published_results`) without touching scoring tables.

## What Scales & What Breaks First
- **Scales horizontally**: `admit-card-worker`, `scoring-worker`, stateless Express API replicas behind a reverse proxy.
- **Breaks first**: Single Postgres primary under heavy write contention during 9-lakh allocation or outbox polling; mitigate with chunked transactions (1,000–5,000 rows), `FOR UPDATE SKIP LOCKED`, and connection pooling (PgBouncer).

## Queue Draining & Monitoring
- Monitor `outbox_events WHERE published_at IS NULL`, Redis `*:dlq` stream lengths, `rescore_sagas WHERE status = 'PARKED_ALERT'`, and `human_review_queue WHERE status = 'PENDING'`.
- Drain queues cleanly by sending `SIGTERM` (`worker.close()` waits for active BullMQ jobs to finish).

## Rough Monthly Cost (Exam Month Peak)
- Managed Postgres (4 vCPU, 16 GB RAM): ~\$180
- Managed Redis (4 GB): ~\$60
- Compute (3 API + 6 worker containers): ~\$200
- Object Storage (MinIO / S3, ~500 GB PDFs + scans): ~\$15
- **Estimated Total**: ~\$455/month during peak exam/result month (scales down to ~\$60/month off-peak).
