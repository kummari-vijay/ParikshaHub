import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import {
  FakeClock,
  EventUpcasterRegistry,
  createEventEnvelope,
  OutboxRelay,
  insertOutboxEvent,
  InboxConsumer,
  createIdempotencyMiddleware,
  createLogger,
  attachTraceToJobData,
  extractTraceIdFromJob,
  ConflictError,
  type EventEnvelope,
  type SqlExecutor,
  type SqlQueryResult,
  type TransactionRunner,
  type StreamPublisher,
  type StreamClient,
} from '../packages/shared/src/index.js';

class InMemorySqlExecutor implements SqlExecutor, TransactionRunner {
  public outbox: Array<{
    id: string;
    stream_name: string;
    event_type: string;
    version: number;
    trace_id: string;
    producer: string;
    payload: Record<string, unknown>;
    occurred_at: string;
    published_at: string | null;
    attempts: number;
    last_error: string | null;
  }> = [];

  public inbox = new Set<string>();
  public idempotency = new Map<
    string,
    {
      idempotency_key: string;
      method: string;
      path: string;
      request_hash: string;
      status_code: number;
      response_body: unknown;
    }
  >();

  async withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const inboxSnapshot = new Set(this.inbox);
    try {
      return await fn(this);
    } catch (err) {
      this.inbox = inboxSnapshot;
      throw err;
    }
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    if (text.includes('INSERT INTO outbox_events')) {
      this.outbox.push({
        id: String(values[0]),
        stream_name: String(values[1]),
        event_type: String(values[2]),
        version: Number(values[3]),
        trace_id: String(values[4]),
        producer: String(values[5]),
        payload: JSON.parse(String(values[6])) as Record<string, unknown>,
        occurred_at: String(values[7]),
        published_at: null,
        attempts: 0,
        last_error: null,
      });
      return { rows: [], rowCount: 1 };
    }

    if (text.includes('FROM outbox_events')) {
      const limit = Number(values[0] ?? 100);
      const rows = this.outbox.filter((r) => r.published_at === null).slice(0, limit);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }

    if (text.includes('UPDATE outbox_events SET published_at')) {
      const row = this.outbox.find((r) => r.id === values[0]);
      if (row) {
        row.published_at = String(values[1]);
        row.attempts += 1;
        row.last_error = null;
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (text.includes('UPDATE outbox_events SET attempts')) {
      const row = this.outbox.find((r) => r.id === values[0]);
      if (row) {
        row.attempts += 1;
        row.last_error = String(values[1]);
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (text.includes('INSERT INTO inbox_events')) {
      const eventId = String(values[0]);
      if (this.inbox.has(eventId)) {
        return { rows: [], rowCount: 0 };
      }
      this.inbox.add(eventId);
      return { rows: [{ event_id: eventId } as unknown as T], rowCount: 1 };
    }

    if (text.includes('FROM idempotency_keys')) {
      const rec = this.idempotency.get(String(values[0]));
      return { rows: rec ? [rec as unknown as T] : [], rowCount: rec ? 1 : 0 };
    }

    if (text.includes('INSERT INTO idempotency_keys')) {
      const key = String(values[0]);
      if (!this.idempotency.has(key)) {
        this.idempotency.set(key, {
          idempotency_key: key,
          method: String(values[1]),
          path: String(values[2]),
          request_hash: String(values[3]),
          status_code: Number(values[4]),
          response_body: JSON.parse(String(values[5])),
        });
      }
      return { rows: [], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  }
}

describe('Stage 2 shared foundations', () => {
  const logger = createLogger('stage2-test');

  it('upcasts v1 event payload to v2', () => {
    const clock = new FakeClock();
    const upcasters = new EventUpcasterRegistry().register('PaymentConfirmed', 1, (p) => ({
      ...p,
      currency: 'INR',
    }));

    const v1 = createEventEnvelope({
      type: 'PaymentConfirmed',
      version: 1,
      traceId: 'trace-1',
      producer: 'payments-service',
      payload: { applicantId: 'a1', amountPaise: 50000 },
      clock,
    });

    const v2 = upcasters.upcast(v1, 2);
    expect(v2.version).toBe(2);
    expect(v2.payload['currency']).toBe('INR');
  });

  it('propagates traceId into BullMQ job data', () => {
    const jobData = attachTraceToJobData({ candidateId: 'c-1' }, 'trace-xyz');
    expect(extractTraceIdFromJob(jobData)).toBe('trace-xyz');
  });

  it('OutboxRelay publishes pending events and retries failures', async () => {
    const clock = new FakeClock();
    const db = new InMemorySqlExecutor();
    const published: Array<{ stream: string; envelope: EventEnvelope }> = [];
    let shouldFail = true;

    const publisher: StreamPublisher = {
      async publish(streamName, envelope) {
        if (shouldFail) throw new Error('Redis temporarily down');
        published.push({ stream: streamName, envelope });
        return '1-0';
      },
    };

    const env = createEventEnvelope({
      type: 'PaymentConfirmed',
      version: 1,
      traceId: 't-1',
      producer: 'payments-service',
      payload: { paymentId: 'p-1' },
      clock,
    });

    await insertOutboxEvent(db, 'payments:events', env, clock);

    const relay = new OutboxRelay(db, publisher, clock, logger);
    const first = await relay.relayBatch();
    expect(first).toEqual({ published: 0, failed: 1 });
    expect(db.outbox[0]?.attempts).toBe(1);
    expect(db.outbox[0]?.published_at).toBeNull();

    shouldFail = false;
    const second = await relay.relayBatch();
    expect(second).toEqual({ published: 1, failed: 0 });
    expect(db.outbox[0]?.published_at).not.toBeNull();
    expect(published).toHaveLength(1);
    expect(published[0]?.envelope.id).toBe(env.id);
  });

  it('InboxConsumer deduplicates repeated events and sends poison messages to DLQ', async () => {
    const clock = new FakeClock();
    const db = new InMemorySqlExecutor();
    const acked: string[] = [];
    const dlq: Array<{ stream: string; fields: Record<string, string> }> = [];

    const streamClient: StreamClient = {
      async xack(_stream, _group, id) {
        acked.push(id);
        return 1;
      },
      async xaddDlq(dlqStream, fields) {
        dlq.push({ stream: dlqStream, fields });
        return '1-0';
      },
    };

    const handled: string[] = [];
    const consumer = new InboxConsumer(
      db,
      streamClient,
      clock,
      logger,
      async (envelope) => {
        if (envelope.payload['poison']) {
          throw new Error('Boom');
        }
        handled.push(envelope.id);
      },
      {
        streamName: 'payments:events',
        groupName: 'allocation-group',
        consumerName: 'worker-1',
        maxRetries: 2,
        baseBackoffMs: 1,
        sleep: async () => undefined,
      },
    );

    const env = createEventEnvelope({
      type: 'PaymentConfirmed',
      version: 1,
      traceId: 't-2',
      producer: 'payments-service',
      payload: { paymentId: 'p-2' },
      clock,
    });

    const r1 = await consumer.processMessage('1-0', { event: JSON.stringify(env) });
    const r2 = await consumer.processMessage('1-1', { event: JSON.stringify(env) });
    expect(r1).toBe('processed');
    expect(r2).toBe('duplicate');
    expect(handled).toEqual([env.id]);
    expect(acked).toEqual(['1-0', '1-1']);

    const poison = createEventEnvelope({
      type: 'PaymentConfirmed',
      version: 1,
      traceId: 't-3',
      producer: 'payments-service',
      payload: { poison: true },
      clock,
    });

    const r3 = await consumer.processMessage('1-2', { event: JSON.stringify(poison) });
    expect(r3).toBe('dlq');
    expect(dlq).toHaveLength(1);
    expect(dlq[0]?.stream).toBe('payments:events:dlq');
  });

  it('Idempotency middleware replays stored response and rejects mismatched payload', async () => {
    const clock = new FakeClock();
    const db = new InMemorySqlExecutor();
    const middleware = createIdempotencyMiddleware(db, clock);

    const runRequest = async (key: string, body: unknown) => {
      const headers: Record<string, string> = {};
      let statusCode = 200;
      let jsonBody: unknown;
      let nextErr: unknown;
      const handlerSpy = vi.fn(() => {
        res.status(201).json({ ok: true, amount: 500 });
      });

      const req = {
        method: 'POST',
        path: '/api/v1/payments/start',
        body,
        header: (name: string) => (name.toLowerCase() === 'idempotency-key' ? key : undefined),
      } as unknown as Request;

      const res = {
        statusCode: 200,
        setHeader(k: string, v: string) {
          headers[k.toLowerCase()] = v;
        },
        status(code: number) {
          statusCode = code;
          this.statusCode = code;
          return this;
        },
        json(payload: unknown) {
          jsonBody = payload;
          return this;
        },
      } as unknown as Response;

      await middleware(req, res, (err?: unknown) => {
        if (err) {
          nextErr = err;
        } else {
          handlerSpy();
        }
      });

      return { statusCode, jsonBody, headers, nextErr, handlerCalled: handlerSpy.mock.calls.length };
    };

    const first = await runRequest('idem-1', { applicantId: 'app-1' });
    expect(first.statusCode).toBe(201);
    expect(first.handlerCalled).toBe(1);

    const replay = await runRequest('idem-1', { applicantId: 'app-1' });
    expect(replay.statusCode).toBe(201);
    expect(replay.jsonBody).toEqual({ ok: true, amount: 500 });
    expect(replay.headers['x-idempotent-replay']).toBe('true');
    expect(replay.handlerCalled).toBe(0);

    const conflict = await runRequest('idem-1', { applicantId: 'app-2' });
    expect(conflict.nextErr).toBeInstanceOf(ConflictError);
  });
});
