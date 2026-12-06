import crypto from 'node:crypto';
import {
  ConflictError,
  NotFoundError,
  createEventEnvelope,
  insertOutboxEvent,
  type Clock,
  type Logger,
} from '@parikshahub/shared';
import {
  PaymentsRepository,
  type ObjectionRecord,
  type PaymentRecord,
  type RefundRecord,
} from '../repositories/payments-repository.js';

export const EXAM_FEE_PAISE = 50_000; // Rs 500
export const OBJECTION_FEE_PAISE = 10_000; // Rs 100
export const PAYMENTS_STREAM = 'payments:events';

export interface GatewayClient {
  charge(params: {
    paymentId: string;
    amountPaise: number;
    callbackUrl: string;
    traceId: string;
  }): Promise<{ gatewayRef: string; status: 'INITIATED' | 'TIMEOUT' }>;
  queryStatus(
    gatewayRef: string,
    traceId: string,
  ): Promise<{ gatewayRef: string; status: 'INITIATED' | 'SUCCESS' | 'FAILED' }>;
}

export class HttpGatewayClient implements GatewayClient {
  constructor(private readonly baseUrl: string) {}

  async charge(params: {
    paymentId: string;
    amountPaise: number;
    callbackUrl: string;
    traceId: string;
  }): Promise<{ gatewayRef: string; status: 'INITIATED' | 'TIMEOUT' }> {
    const res = await fetch(`${this.baseUrl}/api/v1/gateway/charge`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-trace-id': params.traceId,
      },
      body: JSON.stringify({
        paymentId: params.paymentId,
        amountPaise: params.amountPaise,
        callbackUrl: params.callbackUrl,
      }),
    });

    const body = (await res.json()) as { gatewayRef?: string };
    if (res.status === 504) {
      return { gatewayRef: body.gatewayRef ?? `gw_timeout_${params.paymentId}`, status: 'TIMEOUT' };
    }
    if (!res.ok || !body.gatewayRef) {
      throw new Error(`Gateway charge failed with status ${res.status}`);
    }
    return { gatewayRef: body.gatewayRef, status: 'INITIATED' };
  }

  async queryStatus(
    gatewayRef: string,
    traceId: string,
  ): Promise<{ gatewayRef: string; status: 'INITIATED' | 'SUCCESS' | 'FAILED' }> {
    const res = await fetch(`${this.baseUrl}/api/v1/gateway/status/${gatewayRef}`, {
      headers: { 'x-trace-id': traceId },
    });
    if (!res.ok) {
      throw new Error(`Gateway status query failed with ${res.status}`);
    }
    return (await res.json()) as {
      gatewayRef: string;
      status: 'INITIATED' | 'SUCCESS' | 'FAILED';
    };
  }
}

export class PaymentsService {
  constructor(
    private readonly repo: PaymentsRepository,
    private readonly gateway: GatewayClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly callbackUrl: string,
  ) {}

  async startExamFeePayment(params: {
    applicantId: string;
    traceId: string;
  }): Promise<{ payment: PaymentRecord; gatewayTimeout: boolean }> {
    const nowIso = this.clock.now().toISOString();

    const { payment, waived } = await this.repo.withTransaction(async (tx) => {
      const applicant = await this.repo.findApplicant(tx, params.applicantId);
      if (!applicant) {
        throw new NotFoundError(`Applicant ${params.applicantId} not found`);
      }

      const existing = await this.repo.findSuccessfulExamFee(tx, params.applicantId);
      if (existing) {
        throw new ConflictError('Exam fee already paid for this applicant');
      }

      const paymentId = crypto.randomUUID();
      if (applicant.fee_waiver_eligible) {
        const created = await this.repo.insertPayment(tx, {
          id: paymentId,
          applicantId: params.applicantId,
          purpose: 'EXAM_FEE',
          amountPaise: 0,
          status: 'SUCCESS',
          gatewayRef: null,
          waived: true,
          nowIso,
        });

        await this.repo.insertPaymentEvent(tx, {
          id: crypto.randomUUID(),
          paymentId,
          source: 'WAIVER',
          reportedStatus: 'SUCCESS',
          rawPayload: { reason: 'fee_waiver_eligible' },
          nowIso,
        });

        const envelope = createEventEnvelope({
          type: 'PaymentConfirmed',
          version: 1,
          traceId: params.traceId,
          producer: 'payments-service',
          payload: {
            paymentId,
            applicantId: params.applicantId,
            purpose: 'EXAM_FEE',
            amountPaise: 0,
            waived: true,
          },
          clock: this.clock,
        });
        await insertOutboxEvent(tx, PAYMENTS_STREAM, envelope, this.clock);
        return { payment: created, waived: true };
      }

      const created = await this.repo.insertPayment(tx, {
        id: paymentId,
        applicantId: params.applicantId,
        purpose: 'EXAM_FEE',
        amountPaise: EXAM_FEE_PAISE,
        status: 'INITIATED',
        gatewayRef: null,
        waived: false,
        nowIso,
      });

      return { payment: created, waived: false };
    });

    if (waived) {
      return { payment, gatewayTimeout: false };
    }

    const gwResult = await this.gateway.charge({
      paymentId: payment.id,
      amountPaise: EXAM_FEE_PAISE,
      callbackUrl: this.callbackUrl,
      traceId: params.traceId,
    });

    await this.repo.withTransaction(async (tx) => {
      await this.repo.setGatewayRef(tx, payment.id, gwResult.gatewayRef, this.clock.now().toISOString());
    });

    const refreshed = await this.repo.withTransaction((tx) =>
      this.repo.findPaymentById(tx, payment.id),
    );
    return {
      payment: refreshed ?? { ...payment, gateway_ref: gwResult.gatewayRef },
      gatewayTimeout: gwResult.status === 'TIMEOUT',
    };
  }

  async handleGatewayCallback(params: {
    paymentId: string;
    gatewayRef: string;
    status: 'SUCCESS' | 'FAILED';
    raw: Record<string, unknown>;
    traceId: string;
    source?: 'GATEWAY_CALLBACK' | 'RECONCILIATION';
  }): Promise<{ payment: PaymentRecord; applied: boolean }> {
    const nowIso = this.clock.now().toISOString();
    const source = params.source ?? 'GATEWAY_CALLBACK';

    return this.repo.withTransaction(async (tx) => {
      const existing = await this.repo.findPaymentById(tx, params.paymentId);
      if (!existing) {
        throw new NotFoundError(`Payment ${params.paymentId} not found`);
      }

      await this.repo.insertPaymentEvent(tx, {
        id: crypto.randomUUID(),
        paymentId: params.paymentId,
        source,
        reportedStatus: params.status,
        rawPayload: params.raw,
        nowIso,
      });

      if (existing.status !== 'INITIATED') {
        if (existing.status !== params.status) {
          this.logger.warn(
            {
              traceId: params.traceId,
              paymentId: params.paymentId,
              currentStatus: existing.status,
              reportedStatus: params.status,
              source,
            },
            'Disagreement ignored on terminal payment state',
          );
        }
        return { payment: existing, applied: false };
      }

      const updated = await this.repo.transitionFromInitiated(
        tx,
        params.paymentId,
        params.status,
        params.gatewayRef,
        nowIso,
      );

      if (!updated) {
        const latest = await this.repo.findPaymentById(tx, params.paymentId);
        return { payment: latest ?? existing, applied: false };
      }

      if (updated.status === 'SUCCESS') {
        const envelope = createEventEnvelope({
          type: 'PaymentConfirmed',
          version: 1,
          traceId: params.traceId,
          producer: 'payments-service',
          payload: {
            paymentId: updated.id,
            applicantId: updated.applicant_id,
            purpose: updated.purpose,
            amountPaise: updated.amount_paise,
            waived: updated.waived,
          },
          clock: this.clock,
        });
        await insertOutboxEvent(tx, PAYMENTS_STREAM, envelope, this.clock);
      }

      return { payment: updated, applied: true };
    });
  }

  async getPaymentStatus(paymentId: string): Promise<PaymentRecord> {
    const payment = await this.repo.withTransaction((tx) =>
      this.repo.findPaymentById(tx, paymentId),
    );
    if (!payment) {
      throw new NotFoundError(`Payment ${paymentId} not found`);
    }
    return payment;
  }

  async getExamFeeStatusForApplicant(applicantId: string): Promise<PaymentRecord | null> {
    return this.repo.withTransaction((tx) => this.repo.findSuccessfulExamFee(tx, applicantId));
  }

  async fileObjection(params: {
    applicantId: string;
    questionId: string;
    traceId: string;
  }): Promise<{ objection: ObjectionRecord; payment: PaymentRecord }> {
    const nowIso = this.clock.now().toISOString();

    return this.repo.withTransaction(async (tx) => {
      const applicant = await this.repo.findApplicant(tx, params.applicantId);
      if (!applicant) {
        throw new NotFoundError(`Applicant ${params.applicantId} not found`);
      }

      const paymentId = crypto.randomUUID();
      const payment = await this.repo.insertPayment(tx, {
        id: paymentId,
        applicantId: params.applicantId,
        purpose: 'OBJECTION_FEE',
        amountPaise: OBJECTION_FEE_PAISE,
        status: 'SUCCESS',
        gatewayRef: `obj_${paymentId}`,
        waived: false,
        nowIso,
      });

      const objection = await this.repo.insertObjection(tx, {
        id: crypto.randomUUID(),
        applicantId: params.applicantId,
        questionId: params.questionId,
        paymentId,
        nowIso,
      });

      return { objection, payment };
    });
  }

  async upholdObjectionAndRefund(params: {
    objectionId: string;
    traceId: string;
  }): Promise<{ refund: RefundRecord; applied: boolean }> {
    const nowIso = this.clock.now().toISOString();

    return this.repo.withTransaction(async (tx) => {
      const objection = await this.repo.findObjectionById(tx, params.objectionId);
      if (!objection) {
        throw new NotFoundError(`Objection ${params.objectionId} not found`);
      }

      await this.repo.markObjectionUpheld(tx, params.objectionId);

      const inserted = await this.repo.insertRefundOnce(tx, {
        id: crypto.randomUUID(),
        objectionId: objection.id,
        paymentId: objection.payment_id,
        amountPaise: OBJECTION_FEE_PAISE,
        nowIso,
      });

      if (!inserted) {
        const existing = await this.repo.findRefundByObjectionId(tx, objection.id);
        return { refund: existing!, applied: false };
      }

      const envelope = createEventEnvelope({
        type: 'RefundIssued',
        version: 1,
        traceId: params.traceId,
        producer: 'payments-service',
        payload: {
          refundId: inserted.id,
          objectionId: objection.id,
          applicantId: objection.applicant_id,
          paymentId: objection.payment_id,
          amountPaise: inserted.amount_paise,
        },
        clock: this.clock,
      });
      await insertOutboxEvent(tx, PAYMENTS_STREAM, envelope, this.clock);

      return { refund: inserted, applied: true };
    });
  }

  async getRefundStatus(objectionId: string): Promise<RefundRecord> {
    const refund = await this.repo.withTransaction((tx) =>
      this.repo.findRefundByObjectionId(tx, objectionId),
    );
    if (!refund) {
      throw new NotFoundError(`Refund for objection ${objectionId} not found`);
    }
    return refund;
  }

  async reconcileStuckPayments(stuckOlderThanMs = 60_000): Promise<{
    checked: number;
    reconciled: number;
  }> {
    const cutoffIso = new Date(this.clock.nowMs() - stuckOlderThanMs).toISOString();
    const stuck = await this.repo.withTransaction((tx) =>
      this.repo.findStuckInitiatedPayments(tx, cutoffIso),
    );

    let reconciled = 0;
    for (const p of stuck) {
      if (!p.gateway_ref) continue;
      try {
        const gwStatus = await this.gateway.queryStatus(p.gateway_ref, `reconcile-${p.id}`);
        if (gwStatus.status === 'SUCCESS' || gwStatus.status === 'FAILED') {
          const res = await this.handleGatewayCallback({
            paymentId: p.id,
            gatewayRef: p.gateway_ref,
            status: gwStatus.status,
            raw: { reconciled: true, authoritativeStatus: gwStatus.status },
            traceId: `reconcile-${p.id}`,
            source: 'RECONCILIATION',
          });
          if (res.applied) reconciled += 1;
        }
      } catch (err) {
        this.logger.warn({ err, paymentId: p.id }, 'Reconciliation query failed');
      }
    }

    return { checked: stuck.length, reconciled };
  }
}
