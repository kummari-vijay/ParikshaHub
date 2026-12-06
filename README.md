# ParikshaHub

Saptagiri State Recruitment Board platform — built with React + Vite, Express + TypeScript, PostgreSQL (Drizzle), Redis, and MinIO.

## Quick Start (One Command)

```bash
cp .env.example .env
docker compose up -d --build
```

Or using the Makefile:

```bash
make up
```

### Verify Hello-World Path Across All Three Services

```bash
curl http://localhost:3003/api/v1/hello-chain
```

### Scale a Worker

```bash
docker compose up -d --scale admit-card-worker=3
```

### Commands

- `make up` — Build and start all infrastructure, migrations, services, workers, simulators, and web
- `make down` — Stop and remove containers and volumes
- `make test` — Run test suite
- `make scenario SCENARIO=hello SEED=123` — Run scenario runner
- `make load` — Run load test (Stage 10)

## Documentation Index

- [docs/solution.md](docs/solution.md) *(Stage 11)*
- [docs/openapi.yaml](docs/openapi.yaml) *(Stage 11)*
- [docs/events.md](docs/events.md) *(Stage 11)*
- [docs/operations.md](docs/operations.md) *(Stage 11)*
