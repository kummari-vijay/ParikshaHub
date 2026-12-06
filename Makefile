.PHONY: up down test scenario load logs ps

up:
	docker compose up -d --build

down:
	docker compose down -v

test:
	docker compose run --rm --no-deps scoring-service pnpm test

scenario:
	docker compose run --rm --no-deps -e SCORING_SERVICE_URL=http://scoring-service:3003 scoring-service pnpm scenario -- --scenario $(or $(SCENARIO),hello) --seed $(or $(SEED),123)

load:
	docker compose run --rm --no-deps -e SCORING_SERVICE_URL=http://scoring-service:3003 scoring-service pnpm load

logs:
	docker compose logs -f --tail=100

ps:
	docker compose ps
