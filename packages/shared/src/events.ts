import crypto from 'node:crypto';
import { z } from 'zod';
import type { Clock } from './clock.js';
import { ValidationError } from './errors.js';

export { z };

export const EventEnvelopeSchema = z.object({
  id: z.string().uuid(),
  type: z.string().min(1),
  version: z.number().int().positive(),
  occurredAt: z.string().datetime(),
  traceId: z.string().min(1),
  producer: z.string().min(1),
  payload: z.record(z.unknown()),
});

export type EventEnvelope<T extends Record<string, unknown> = Record<string, unknown>> = Omit<
  z.infer<typeof EventEnvelopeSchema>,
  'payload'
> & { payload: T };

export function parseWithZod<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ValidationError('Invalid request payload', result.error.flatten());
  }
  return result.data;
}

export function createEventEnvelope<T extends Record<string, unknown>>(params: {
  id?: string;
  type: string;
  version: number;
  traceId: string;
  producer: string;
  payload: T;
  clock: Clock;
}): EventEnvelope<T> {
  return {
    id: params.id ?? crypto.randomUUID(),
    type: params.type,
    version: params.version,
    occurredAt: params.clock.now().toISOString(),
    traceId: params.traceId,
    producer: params.producer,
    payload: params.payload,
  };
}

export type UpcasterFn = (payload: Record<string, unknown>) => Record<string, unknown>;

/**
 * Registry of step-by-step payload upcasters keyed by `${eventType}:${fromVersion}`.
 * Allows v1 and v2 producers/consumers to coexist safely during rolling deploys.
 */
export class EventUpcasterRegistry {
  private readonly upcasters = new Map<string, UpcasterFn>();

  register(eventType: string, fromVersion: number, fn: UpcasterFn): this {
    this.upcasters.set(`${eventType}:${fromVersion}`, fn);
    return this;
  }

  upcast(envelope: EventEnvelope, targetVersion: number): EventEnvelope {
    let current = envelope;
    while (current.version < targetVersion) {
      const key = `${current.type}:${current.version}`;
      const fn = this.upcasters.get(key);
      if (!fn) {
        throw new ValidationError(
          `Missing upcaster for ${current.type} from v${current.version} to v${targetVersion}`,
        );
      }
      current = {
        ...current,
        version: current.version + 1,
        payload: fn(current.payload),
      };
    }
    return current;
  }
}
