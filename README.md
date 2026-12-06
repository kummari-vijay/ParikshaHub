# ParikshaHub

Platform for the **Saptagiri State Recruitment Board** (fictional) supporting ~9 lakh applicants, 450 centres, 30 districts, 3 shifts, paper OMR scan ingestion, scoring, normalisation, results read model, and multi-channel notifications.

## One-Command Setup

```bash
cp .env.example .env
docker compose up -d --build
```

Or via `Makefile`:

```bash
make up
```

## Running Tests, Scenario Runner, and Load Test

```bash
# Unit & property tests (Vitest + fast-check + RTL)
npm test
# Or inside container:
make test

# Repeatable seeded scenario runner
make scenario SCENARIO=1 SEED=123
make scenario SCENARIO=2 SEED=123
make scenario SCENARIO=4 SEED=123
make scenario SCENARIO=7 SEED=123

# Result-lookup load test
make load
```

## Scaling Workers

```bash
docker compose up -d --scale admit-card-worker=3
```

## Demo Logins (`apps/web` on `http://localhost:5173`)

| Role | Demo ID | Notes |
| --- | --- | --- |
| Candidate | `11111111-1111-4111-8111-111111111111` | Standard applicant (Rs 500 fee) |
| Candidate (Waiver) | `22222222-2222-4222-8222-222222222222` | Eligible for full fee waiver (Rs 0) |
| Board Admin | `admin-demo-1` | Allocation & centre cancellation |
| Scanning Hub / Reviewer | `hub-demo-1` | Unreadable sheet human review queue |
| Department | `DEPT-REVENUE` | Department notifications & revisions |

## Links

- **Live URL**: `<TODO: add deployment URL or note local Docker Compose only>`
- **3-Minute Demo Video**: `<TODO: add video link>`

## Documentation Index

- [docs/solution.md](docs/solution.md) — Architecture, derived requirements, ADRs, scenario matrix, limitations
- [docs/openapi.yaml](docs/openapi.yaml) — OpenAPI 3.0 specification for public & department endpoints
- [docs/events.md](docs/events.md) — Event envelopes, streams, BullMQ queues, retry/DLQ, department HMAC verification
- [docs/operations.md](docs/operations.md) — Deployment, admit-card/result day runbook, scaling & cost estimate
- [docs/decisions/](docs/decisions/) — Individual Architecture Decision Records
