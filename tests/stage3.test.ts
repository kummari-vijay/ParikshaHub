import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  FakeClock,
  createLogger,
  type SqlExecutor,
  type SqlQueryResult,
  type TransactionRunner,
} from '../packages/shared/src/index.js';
import {
  PaymentsRepository,
  type ApplicantRecord,
  type ObjectionRecord,
  type PaymentRecord,
  type RefundRecord,
} from '../services/payments/src/repositories/payments-repository.js';
import {
  PaymentsService,
  type GatewayClient,
} from '../services/payments/src/services/payments-service.js';

class InMemoryPaymentsDb implements SqlExecutor, TransactionRunner {
  public applicants = new Map<string, ApplicantRecord>();
  public payments = new Map<string, PaymentRecord>();
  public paymentEvents: Array<Record<string, unknown>> = [];
  public objections = new Map<string, ObjectionRecord>();
  public refunds = new Map<string, RefundRecord>(); // keyed by objection_id
  public outbox: Array<{ id: string; event_type: string; payload: Record<string, unknown> }> = [];

  async withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return fn(this);
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    if (text.includes('FROM applicants WHERE id = $1')) {
      const a = this.applicants.get(String(values[0]));
      return { rows: a ? [a as unknown as T] : [], rowCount: a ? 1 : 0 };
    }

    if (text.includes("FROM payments WHERE applicant_id = $1 AND purpose = 'EXAM_FEE' AND status = 'SUCCESS'")) {
      const found = [...this.payments.values()].find(
        (p) => p.applicant_id === values[0] && p.purpose === 'EXAM_FEE' && p.status === 'SUCCESS',
      );
      return { rows: found ? [found as unknown as T] : [], rowCount: found ? 1 : 0 };
    }

    if (text.includes('FROM payments WHERE id = $1')) {
      const p = this.payments.get(String(values[0]));
      return { rows: p ? [p as unknown as T] : [], rowCount: p ? 1 : 0 };
    }

    if (text.includes('INSERT INTO payments')) {
      const rec: PaymentRecord = {
        id: String(values[0]),
        applicant_id: String(values[1]),
        purpose: values[2] as 'EXAM_FEE' | 'OBJECTION_FEE',
        amount_paise: Number(values[3]),
        status: values[4] as 'INITIATED' | 'SUCCESS' | 'FAILED',
        gateway_ref: (values[5] as string | null) ?? null,
        waived: Boolean(values[6]),
        created_at: String(values[7]),
        updated_at: String(values[7]),
      };
      if (rec.purpose === 'EXAM_FEE' && rec.status === 'SUCCESS') {
        const dup = [...this.payments.values()].find(
          (p) => p.applicant_id === rec.applicant_id && p.purpose === 'EXAM_FEE' && p.status === 'SUCCESS',
        );
        if (dup) throw new Error('duplicate key value violates unique constraint uq_payments_one_success_exam_fee');
      }
      this.payments.set(rec.id, rec);
      return { rows: [rec as unknown as T], rowCount: 1 };
    }

    if (text.includes('UPDATE payments SET gateway_ref')) {
      const p = this.payments.get(String(values[0]));
      if (p) {
        p.gateway_ref = String(values[1]);
        p.updated_at = String(values[2]);
      }
      return { rows: [], rowCount: p ? 1 : 0 };
    }

    if (text.includes("WHERE id = $1 AND status = 'INITIATED'")) {
      const p = this.payments.get(String(values[0]));
      if (!p || p.status !== 'INITIATED') {
        return { rows: [], rowCount: 0 };
      }
      const nextStatus = values[1] as 'SUCCESS' | 'FAILED';
      if (p.purpose === 'EXAM_FEE' && nextStatus === 'SUCCESS') {
        const dup = [...this.payments.values()].find(
          (other) =>
            other.id !== p.id &&
            other.applicant_id === p.applicant_id &&
            other.purpose === 'EXAM_FEE' &&
            other.status === 'SUCCESS',
        );
        if (dup) throw new Error('duplicate key value violates unique constraint uq_payments_one_success_exam_fee');
      }
      p.status = nextStatus;
      if (values[2]) p.gateway_ref = String(values[2]);
      p.updated_at = String(values[3]);
      return { rows: [p as unknown as T], rowCount: 1 };
    }

    if (text.includes('INSERT INTO payment_events')) {
      this.paymentEvents.push({
        id: values[0],
        payment_id: values[1],
        source: values[2],
        reported_status: values[3],
      });
      return { rows: [], rowCount: 1 };
    }

    if (text.includes("WHERE status = 'INITIATED' AND gateway_ref IS NOT NULL")) {
      const cutoff = new Date(String(values[0])).getTime();
      const rows = [...this.payments.values()].filter(
        (p) =>
          p.status === 'INITIATED' &&
          p.gateway_ref !== null &&
          new Date(String(p.created_at)).getTime() <= cutoff,
      );
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }

    if (text.includes('INSERT INTO objection_payments')) {
      const obj: ObjectionRecord = {
        id: String(values[0]),
        applicant_id: String(values[1]),
        question_id: String(values[2]),
        payment_id: String(values[3]),
        status: 'FILED',
        created_at: String(values[4]),
      };
      this.objections.set(obj.id, obj);
      return { rows: [obj as unknown as T], rowCount: 1 };
    }

    if (text.includes('FROM objection_payments WHERE id = $1')) {
      const o = this.objections.get(String(values[0]));
      return { rows: o ? [o as unknown as T] : [], rowCount: o ? 1 : 0 };
    }

    if (text.includes("UPDATE objection_payments SET status = 'UPHELD'")) {
      const o = this.objections.get(String(values[0]));
      if (o) o.status = 'UPHELD';
      return { rows: [], rowCount: o ? 1 : 0 };
    }

    if (text.includes('INSERT INTO refunds')) {
      const objectionId = String(values[1]);
      if (this.refunds.has(objectionId)) {
        return { rows: [], rowCount: 0 };
      }
      const ref: RefundRecord = {
        id: String(values[0]),
        objection_id: objectionId,
        payment_id: String(values[2]),
        amount_paise: Number(values[3]),
        status: 'ISSUED',
        created_at: String(values[4]),
      };
      this.refunds.set(objectionId, ref);
      return { rows: [ref as unknown as T], rowCount: 1 };
    }

    if (text.includes('FROM refunds WHERE objection_id = $1')) {
      const r = this.refunds.get(String(values[0]));
      return { rows: r ? [r as unknown as T] : [], rowCount: r ? 1 : 0 };
    }

    if (text.includes('INSERT INTO outbox_events')) {
      this.outbox.push({
        id: String(values[0]),
        event_type: String(values[2]),
        payload: JSON.parse(String(values[6])) as Record<string, unknown>,
      });
      return { rows: [], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  }
}

describe('Stage 3: Payments service & Scenario 1 (Invariant 1)', () => {
  const logger = createLogger('stage3-test');
  const applicantId = '11111111-1111-4111-8111-111111111111';
  const waiverApplicantId = '22222222-2222-4222-8222-222222222222';

  it('Scenario 1: gateway timeout, then duplicate SUCCESS callbacks (one 1 hour late) produce exactly one charge and one event', async () => {
    const db = new InMemoryPaymentsDb();
    db.applicants.set(applicantId, {
      id: applicantId,
      full_name: 'Candidate One',
      email: 'c1@demo.local',
      fee_waiver_eligible: false,
    });

    const clock = new FakeClock(new Date('2026-12-01T10:00:00.000Z'));
    const gateway: GatewayClient = {
      async charge({ paymentId }) {
        return { gatewayRef: `gw_${paymentId}`, status: 'TIMEOUT' };
      },
      async queryStatus(gatewayRef) {
        return { gatewayRef, status: 'SUCCESS' };
      },
    };

    const service = new PaymentsService(
      new PaymentsRepository(db),
      gateway,
      clock,
      logger,
      'http://localhost:3001/api/v1/payments/callback',
    );

    const start = await service.startExamFeePayment({ applicantId, traceId: 'trace-s1' });
    expect(start.gatewayTimeout).toBe(true);
    expect(start.payment.status).toBe('INITIATED');

    const cb1 = await service.handleGatewayCallback({
      paymentId: start.payment.id,
      gatewayRef: start.payment.gateway_ref!,
      status: 'SUCCESS',
      raw: { attempt: 1 },
      traceId: 'trace-cb1',
    });
    expect(cb1.applied).toBe(true);
    expect(cb1.payment.status).toBe('SUCCESS');

    // Second callback arrives 1 hour later
    clock.advanceByMs(60 * 60 * 1000);
    const cb2 = await service.handleGatewayCallback({
      paymentId: start.payment.id,
      gatewayRef: start.payment.gateway_ref!,
      status: 'SUCCESS',
      raw: { attempt: 2, late: true },
      traceId: 'trace-cb2',
    });
    expect(cb2.applied).toBe(false);
    expect(cb2.payment.status).toBe('SUCCESS');

    const confirmedEvents = db.outbox.filter((e) => e.event_type === 'PaymentConfirmed');
    expect(confirmedEvents).toHaveLength(1);
  });

  it('waiver-eligible applicant succeeds immediately with 0 paise and emits PaymentConfirmed', async () => {
    const db = new InMemoryPaymentsDb();
    db.applicants.set(waiverApplicantId, {
      id: waiverApplicantId,
      full_name: 'Waiver Candidate',
      email: 'w@demo.local',
      fee_waiver_eligible: true,
    });

    const clock = new FakeClock();
    const gateway: GatewayClient = {
      async charge() {
        throw new Error('Should not call gateway for waived applicant');
      },
      async queryStatus() {
        throw new Error('Should not query gateway');
      },
    };

    const service = new PaymentsService(
      new PaymentsRepository(db),
      gateway,
      clock,
      logger,
      'http://localhost:3001/api/v1/payments/callback',
    );

    const res = await service.startExamFeePayment({
      applicantId: waiverApplicantId,
      traceId: 'trace-waiver',
    });
    expect(res.payment.status).toBe('SUCCESS');
    expect(res.payment.amount_paise).toBe(0);
    expect(res.payment.waived).toBe(true);
    expect(db.outbox.filter((e) => e.event_type === 'PaymentConfirmed')).toHaveLength(1);
  });

  it('reconciliation resolves stuck INITIATED payment using authoritative gateway status', async () => {
    const db = new InMemoryPaymentsDb();
    db.applicants.set(applicantId, {
      id: applicantId,
      full_name: 'Candidate One',
      email: 'c1@demo.local',
      fee_waiver_eligible: false,
    });

    const clock = new FakeClock(new Date('2026-12-01T10:00:00.000Z'));
    const gateway: GatewayClient = {
      async charge({ paymentId }) {
        return { gatewayRef: `gw_${paymentId}`, status: 'TIMEOUT' };
      },
      async queryStatus(gatewayRef) {
        return { gatewayRef, status: 'SUCCESS' };
      },
    };

    const service = new PaymentsService(
      new PaymentsRepository(db),
      gateway,
      clock,
      logger,
      'http://localhost:3001/api/v1/payments/callback',
    );

    const start = await service.startExamFeePayment({ applicantId, traceId: 'trace-rec' });
    clock.advanceByMs(120_000);

    const rec = await service.reconcileStuckPayments(60_000);
    expect(rec).toEqual({ checked: 1, reconciled: 1 });

    const final = await service.getPaymentStatus(start.payment.id);
    expect(final.status).toBe('SUCCESS');
  });

  it('property test: arbitrary concurrent callbacks & uphold calls never double-charge or double-refund', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom('CB_SUCCESS', 'CB_FAILED', 'UPHOLD'), {
          minLength: 3,
          maxLength: 20,
        }),
        async (actions) => {
          const db = new InMemoryPaymentsDb();
          db.applicants.set(applicantId, {
            id: applicantId,
            full_name: 'Prop Candidate',
            email: 'prop@demo.local',
            fee_waiver_eligible: false,
          });
          const clock = new FakeClock();
          const gateway: GatewayClient = {
            async charge({ paymentId }) {
              return { gatewayRef: `gw_${paymentId}`, status: 'INITIATED' };
            },
            async queryStatus(gatewayRef) {
              return { gatewayRef, status: 'SUCCESS' };
            },
          };

          const service = new PaymentsService(
            new PaymentsRepository(db),
            gateway,
            clock,
            logger,
            'http://localhost:3001/api/v1/payments/callback',
          );

          const started = await service.startExamFeePayment({
            applicantId,
            traceId: 'prop-start',
          });
          const obj = await service.fileObjection({
            applicantId,
            questionId: 'Q12',
            traceId: 'prop-obj',
          });

          await Promise.all(
            actions.map((action, idx) => {
              if (action === 'CB_SUCCESS') {
                return service.handleGatewayCallback({
                  paymentId: started.payment.id,
                  gatewayRef: started.payment.gateway_ref!,
                  status: 'SUCCESS',
                  raw: { idx },
                  traceId: `prop-cb-${idx}`,
                });
              }
              if (action === 'CB_FAILED') {
                return service.handleGatewayCallback({
                  paymentId: started.payment.id,
                  gatewayRef: started.payment.gateway_ref!,
                  status: 'FAILED',
                  raw: { idx },
                  traceId: `prop-cb-${idx}`,
                });
              }
              return service.upholdObjectionAndRefund({
                objectionId: obj.objection.id,
                traceId: `prop-up-${idx}`,
              });
            }),
          );

          const successExamFees = [...db.payments.values()].filter(
            (p) => p.applicant_id === applicantId && p.purpose === 'EXAM_FEE' && p.status === 'SUCCESS',
          );
          expect(successExamFees.length).toBeLessThanOrEqual(1);

          const paymentConfirmedEvents = db.outbox.filter(
            (e) => e.event_type === 'PaymentConfirmed',
          );
          expect(paymentConfirmedEvents.length).toBeLessThanOrEqual(1);

          const refundEvents = db.outbox.filter((e) => e.event_type === 'RefundIssued');
          expect(refundEvents.length).toBeLessThanOrEqual(1);
          expect(db.refunds.size).toBeLessThanOrEqual(1);
        },
      ),
      { numRuns: 30 },
    );
  });
});
