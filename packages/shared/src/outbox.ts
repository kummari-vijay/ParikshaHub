import { pgTable, uuid, text, integer, jsonb, timestamp, index } from 'drizzle-orm/pg-core';
import type { Clock } from './clock.js';
import type { EventEnvelope } from './events.js';
import type { Logger } from './logger.js';

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').primaryKey(),
    streamName: text('stream_name').notNull(),
    eventType: text('event_type').notNull(),
    version: integer('version').notNull(),
    traceId: text('trace_id').notNull(),
    producer: text('producer').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
  },
  (table) => [index('idx_outbox_unpublished').on(table.publishedAt, table.createdAt)],
);

export const OUTBOX_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS outbox_events (
  id UUID PRIMARY KEY,
  stream_name TEXT NOT NULL,
  event_type TEXT NOT NULL,
  version INTEGER NOT NULL,
  trace_id TEXT NOT NULL,
  producer TEXT NOT NULL,
  payload JSONB NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox_unpublished ON outbox_events (published_at, created_at) WHERE published_at IS NULL;
`;

export interface SqlQueryResult<T extends Record<string, unknown> = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface SqlExecutor {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<SqlQueryResult<T>>;
}

export interface OutboxRow extends Record<string, unknown> {
  id: string;
  stream_name: string;
  event_type: string;
  version: number;
  trace_id: string;
  producer: string;
  payload: Record<string, unknown>;
  occurred_at: Date | string;
}

export interface StreamPublisher {
  publish(streamName: string, envelope: EventEnvelope): Promise<string>;
}

export class RedisStreamPublisher implements StreamPublisher {
  constructor(
    private readonly redis: {
      xadd: (...args: string[]) => Promise<string | null>;
    },
  ) {}

  async publish(streamName: string, envelope: EventEnvelope): Promise<string> {
    const id = await this.redis.xadd(streamName, '*', 'event', JSON.stringify(envelope));
    if (!id) {
      throw new Error(`Redis XADD returned null for stream ${streamName}`);
    }
    return id;
  }
}

export async function insertOutboxEvent(
  executor: SqlExecutor,
  streamName: string,
  envelope: EventEnvelope,
  clock: Clock,
): Promise<void> {
  await executor.query(
    `INSERT INTO outbox_events (
      id, stream_name, event_type, version, trace_id, producer, payload, occurred_at, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
    [
      envelope.id,
      streamName,
      envelope.type,
      envelope.version,
      envelope.traceId,
      envelope.producer,
      JSON.stringify(envelope.payload),
      envelope.occurredAt,
      clock.now().toISOString(),
    ],
  );
}

export interface TransactionRunner {
  withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

export class OutboxRelay {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly publisher: StreamPublisher,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly options: { batchSize?: number; pollIntervalMs?: number } = {},
  ) {}

  async relayBatch(): Promise<{ published: number; failed: number }> {
    const batchSize = this.options.batchSize ?? 100;
    let published = 0;
    let failed = 0;

    await this.txRunner.withTransaction(async (tx) => {
      const { rows } = await tx.query<OutboxRow>(
        `SELECT id, stream_name, event_type, version, trace_id, producer, payload, occurred_at
         FROM outbox_events
         WHERE published_at IS NULL
         ORDER BY created_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );

      for (const row of rows) {
        const occurredAt =
          row.occurred_at instanceof Date
            ? row.occurred_at.toISOString()
            : new Date(row.occurred_at).toISOString();

        const envelope: EventEnvelope = {
          id: row.id,
          type: row.event_type,
          version: row.version,
          occurredAt,
          traceId: row.trace_id,
          producer: row.producer,
          payload: row.payload,
        };

        try {
          await this.publisher.publish(row.stream_name, envelope);
          await tx.query(
            `UPDATE outbox_events SET published_at = $2, attempts = attempts + 1, last_error = NULL WHERE id = $1`,
            [row.id, this.clock.now().toISOString()],
          );
          published += 1;
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Unknown relay error';
          await tx.query(
            `UPDATE outbox_events SET attempts = attempts + 1, last_error = $2 WHERE id = $1`,
            [row.id, message],
          );
          this.logger.warn({ err, eventId: row.id, stream: row.stream_name }, 'Outbox publish failed');
          failed += 1;
        }
      }
    });

    return { published, failed };
  }

  start(): void {
    if (this.timer) return;
    const interval = this.options.pollIntervalMs ?? 500;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.relayBatch()
        .catch((err) => this.logger.error({ err }, 'OutboxRelay batch error'))
        .finally(() => {
          this.running = false;
        });
    }, interval);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
