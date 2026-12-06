import { pgTable, uuid, text, timestamp } from 'drizzle-orm/pg-core';
import type { Clock } from './clock.js';
import { EventEnvelopeSchema, EventUpcasterRegistry, type EventEnvelope } from './events.js';
import { withTrace, type Logger } from './logger.js';
import type { SqlExecutor, TransactionRunner } from './outbox.js';

export const inboxEvents = pgTable('inbox_events', {
  eventId: uuid('event_id').primaryKey(),
  streamName: text('stream_name').notNull(),
  eventType: text('event_type').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull(),
});

export const INBOX_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS inbox_events (
  event_id UUID PRIMARY KEY,
  stream_name TEXT NOT NULL,
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL
);
`;

export interface StreamClient {
  xgroupCreate?(stream: string, group: string): Promise<void>;
  xreadgroup?(
    stream: string,
    group: string,
    consumer: string,
    count: number,
    blockMs: number,
  ): Promise<Array<{ id: string; fields: Record<string, string> }>>;
  xack(stream: string, group: string, id: string): Promise<number>;
  xaddDlq(dlqStream: string, fields: Record<string, string>): Promise<string>;
}

export class IoredisStreamClient implements StreamClient {
  constructor(
    private readonly redis: {
      xgroup: (...args: string[]) => Promise<unknown>;
      xreadgroup: (...args: (string | number)[]) => Promise<unknown>;
      xack: (key: string, group: string, ...ids: string[]) => Promise<number>;
      xadd: (...args: string[]) => Promise<string | null>;
    },
  ) {}

  async xgroupCreate(stream: string, group: string): Promise<void> {
    try {
      await this.redis.xgroup('CREATE', stream, group, '0', 'MKSTREAM');
    } catch (err) {
      if (err instanceof Error && err.message.includes('BUSYGROUP')) {
        return;
      }
      throw err;
    }
  }

  async xreadgroup(
    stream: string,
    group: string,
    consumer: string,
    count: number,
    blockMs: number,
  ): Promise<Array<{ id: string; fields: Record<string, string> }>> {
    const res = (await this.redis.xreadgroup(
      'GROUP',
      group,
      consumer,
      'COUNT',
      count,
      'BLOCK',
      blockMs,
      'STREAMS',
      stream,
      '>',
    )) as Array<[string, Array<[string, string[]]>]> | null;

    if (!res || res.length === 0) return [];
    const entries = res[0]?.[1] ?? [];
    return entries.map(([id, kv]) => {
      const fields: Record<string, string> = {};
      for (let i = 0; i < kv.length; i += 2) {
        const k = kv[i];
        const v = kv[i + 1];
        if (k !== undefined && v !== undefined) {
          fields[k] = v;
        }
      }
      return { id, fields };
    });
  }

  async xack(stream: string, group: string, id: string): Promise<number> {
    return this.redis.xack(stream, group, id);
  }

  async xaddDlq(dlqStream: string, fields: Record<string, string>): Promise<string> {
    const args: string[] = [dlqStream, '*'];
    for (const [k, v] of Object.entries(fields)) {
      args.push(k, v);
    }
    const id = await this.redis.xadd(...args);
    return id ?? '';
  }
}

export type InboxHandler = (envelope: EventEnvelope, tx: SqlExecutor) => Promise<void>;

export interface InboxConsumerOptions {
  streamName: string;
  groupName: string;
  consumerName: string;
  maxRetries?: number;
  baseBackoffMs?: number;
  targetVersions?: Record<string, number>;
  upcasters?: EventUpcasterRegistry;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class InboxConsumer {
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly streamClient: StreamClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly handler: InboxHandler,
    private readonly options: InboxConsumerOptions,
  ) {
    this.maxRetries = options.maxRetries ?? 3;
    this.baseBackoffMs = options.baseBackoffMs ?? 50;
    this.sleep = options.sleep ?? defaultSleep;
  }

  async ensureGroup(): Promise<void> {
    if (this.streamClient.xgroupCreate) {
      await this.streamClient.xgroupCreate(this.options.streamName, this.options.groupName);
    }
  }

  async processMessage(
    entryId: string,
    fields: Record<string, string>,
  ): Promise<'processed' | 'duplicate' | 'dlq'> {
    const rawEvent = fields['event'];
    let envelope: EventEnvelope;

    try {
      const json = rawEvent ? JSON.parse(rawEvent) : fields;
      envelope = EventEnvelopeSchema.parse(json);
      const targetVersion = this.options.targetVersions?.[envelope.type];
      if (targetVersion && this.options.upcasters && envelope.version < targetVersion) {
        envelope = this.options.upcasters.upcast(envelope, targetVersion);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Invalid event envelope';
      await this.sendToDlq(entryId, fields, reason);
      await this.streamClient.xack(this.options.streamName, this.options.groupName, entryId);
      return 'dlq';
    }

    const log = withTrace(this.logger, envelope.traceId);
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        const result = await this.txRunner.withTransaction(async (tx) => {
          const inserted = await tx.query<{ event_id: string }>(
            `INSERT INTO inbox_events (event_id, stream_name, event_type, processed_at)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (event_id) DO NOTHING
             RETURNING event_id`,
            [
              envelope.id,
              this.options.streamName,
              envelope.type,
              this.clock.now().toISOString(),
            ],
          );

          if ((inserted.rowCount ?? inserted.rows.length) === 0) {
            return 'duplicate' as const;
          }

          await this.handler(envelope, tx);
          return 'processed' as const;
        });

        await this.streamClient.xack(this.options.streamName, this.options.groupName, entryId);
        if (result === 'duplicate') {
          log.info({ eventId: envelope.id, type: envelope.type }, 'Duplicate event ignored');
        }
        return result;
      } catch (err) {
        lastError = err;
        log.warn(
          { err, eventId: envelope.id, attempt, maxRetries: this.maxRetries },
          'Inbox handler attempt failed',
        );
        if (attempt < this.maxRetries) {
          await this.sleep(this.baseBackoffMs * Math.pow(2, attempt - 1));
        }
      }
    }

    const reason = lastError instanceof Error ? lastError.message : 'Handler exhausted retries';
    await this.sendToDlq(entryId, fields, reason);
    await this.streamClient.xack(this.options.streamName, this.options.groupName, entryId);
    return 'dlq';
  }

  private async sendToDlq(
    entryId: string,
    fields: Record<string, string>,
    reason: string,
  ): Promise<void> {
    const dlqStream = `${this.options.streamName}:dlq`;
    await this.streamClient.xaddDlq(dlqStream, {
      originalId: entryId,
      stream: this.options.streamName,
      reason,
      failedAt: this.clock.now().toISOString(),
      payload: JSON.stringify(fields),
    });
    this.logger.error({ entryId, dlqStream, reason }, 'Moved poison message to DLQ');
  }
}
