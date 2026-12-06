import { describe, expect, it } from 'vitest';
import {
  z,
  FakeClock,
  EventEnvelopeSchema,
  ValidationError,
  parseWithZod,
} from '../packages/shared/src/index.js';

describe('Stage 1 shared foundations', () => {
  it('FakeClock advances deterministically', () => {
    const clock = new FakeClock(new Date('2026-12-01T10:00:00.000Z'));
    expect(clock.now().toISOString()).toBe('2026-12-01T10:00:00.000Z');
    clock.advanceByMs(60_000);
    expect(clock.now().toISOString()).toBe('2026-12-01T10:01:00.000Z');
  });

  it('EventEnvelopeSchema validates a valid envelope', () => {
    const parsed = EventEnvelopeSchema.parse({
      id: '550e8400-e29b-41d4-a716-446655440000',
      type: 'PaymentConfirmed',
      version: 1,
      occurredAt: '2026-12-01T10:00:00.000Z',
      traceId: 'trace-123',
      producer: 'payments-service',
      payload: { applicantId: 'app-1' },
    });
    expect(parsed.type).toBe('PaymentConfirmed');
  });

  it('parseWithZod throws ValidationError on bad input', () => {
    const schema = z.object({ amount: z.number().positive() });
    expect(() => parseWithZod(schema, { amount: -10 })).toThrow(ValidationError);
  });
});
