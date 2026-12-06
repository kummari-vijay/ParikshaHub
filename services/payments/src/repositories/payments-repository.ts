import type { SqlExecutor, TransactionRunner } from '@parikshahub/shared';

export interface ApplicantRecord extends Record<string, unknown> {
  id: string;
  full_name: string;
  email: string;
  fee_waiver_eligible: boolean;
}

export interface PaymentRecord extends Record<string, unknown> {
  id: string;
  applicant_id: string;
  purpose: 'EXAM_FEE' | 'OBJECTION_FEE';
  amount_paise: number;
  status: 'INITIATED' | 'SUCCESS' | 'FAILED';
  gateway_ref: string | null;
  waived: boolean;
  created_at: string | Date;
  updated_at: string | Date;
}

export interface ObjectionRecord extends Record<string, unknown> {
  id: string;
  applicant_id: string;
  question_id: string;
  payment_id: string;
  status: 'FILED' | 'UPHELD' | 'REJECTED';
  created_at: string | Date;
}

export interface RefundRecord extends Record<string, unknown> {
  id: string;
  objection_id: string;
  payment_id: string;
  amount_paise: number;
  status: 'ISSUED';
  created_at: string | Date;
}

export class PaymentsRepository {
  constructor(private readonly db: SqlExecutor & TransactionRunner) {}

  withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return this.db.withTransaction(fn);
  }

  async findApplicant(tx: SqlExecutor, applicantId: string): Promise<ApplicantRecord | null> {
    const res = await tx.query<ApplicantRecord>(
      `SELECT id, full_name, email, fee_waiver_eligible FROM applicants WHERE id = $1`,
      [applicantId],
    );
    return res.rows[0] ?? null;
  }

  async findSuccessfulExamFee(
    tx: SqlExecutor,
    applicantId: string,
  ): Promise<PaymentRecord | null> {
    const res = await tx.query<PaymentRecord>(
      `SELECT * FROM payments WHERE applicant_id = $1 AND purpose = 'EXAM_FEE' AND status = 'SUCCESS'`,
      [applicantId],
    );
    return res.rows[0] ?? null;
  }

  async findPaymentById(tx: SqlExecutor, paymentId: string): Promise<PaymentRecord | null> {
    const res = await tx.query<PaymentRecord>(`SELECT * FROM payments WHERE id = $1`, [paymentId]);
    return res.rows[0] ?? null;
  }

  async insertPayment(
    tx: SqlExecutor,
    p: {
      id: string;
      applicantId: string;
      purpose: 'EXAM_FEE' | 'OBJECTION_FEE';
      amountPaise: number;
      status: 'INITIATED' | 'SUCCESS' | 'FAILED';
      gatewayRef: string | null;
      waived: boolean;
      nowIso: string;
    },
  ): Promise<PaymentRecord> {
    const res = await tx.query<PaymentRecord>(
      `INSERT INTO payments (
        id, applicant_id, purpose, amount_paise, status, gateway_ref, waived, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
      RETURNING *`,
      [p.id, p.applicantId, p.purpose, p.amountPaise, p.status, p.gatewayRef, p.waived, p.nowIso],
    );
    return res.rows[0]!;
  }

  async setGatewayRef(
    tx: SqlExecutor,
    paymentId: string,
    gatewayRef: string,
    nowIso: string,
  ): Promise<void> {
    await tx.query(`UPDATE payments SET gateway_ref = $2, updated_at = $3 WHERE id = $1`, [
      paymentId,
      gatewayRef,
      nowIso,
    ]);
  }

  async transitionFromInitiated(
    tx: SqlExecutor,
    paymentId: string,
    nextStatus: 'SUCCESS' | 'FAILED',
    gatewayRef: string | null,
    nowIso: string,
  ): Promise<PaymentRecord | null> {
    const res = await tx.query<PaymentRecord>(
      `UPDATE payments
       SET status = $2,
           gateway_ref = COALESCE($3, gateway_ref),
           updated_at = $4
       WHERE id = $1 AND status = 'INITIATED'
       RETURNING *`,
      [paymentId, nextStatus, gatewayRef, nowIso],
    );
    return res.rows[0] ?? null;
  }

  async insertPaymentEvent(
    tx: SqlExecutor,
    ev: {
      id: string;
      paymentId: string;
      source: string;
      reportedStatus: string;
      rawPayload: Record<string, unknown>;
      nowIso: string;
    },
  ): Promise<void> {
    await tx.query(
      `INSERT INTO payment_events (id, payment_id, source, reported_status, raw_payload, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [ev.id, ev.paymentId, ev.source, ev.reportedStatus, JSON.stringify(ev.rawPayload), ev.nowIso],
    );
  }

  async findStuckInitiatedPayments(
    tx: SqlExecutor,
    olderThanIso: string,
    limit = 100,
  ): Promise<PaymentRecord[]> {
    const res = await tx.query<PaymentRecord>(
      `SELECT * FROM payments
       WHERE status = 'INITIATED' AND gateway_ref IS NOT NULL AND created_at <= $1
       ORDER BY created_at ASC
       LIMIT $2`,
      [olderThanIso, limit],
    );
    return res.rows;
  }

  async insertObjection(
    tx: SqlExecutor,
    obj: {
      id: string;
      applicantId: string;
      questionId: string;
      paymentId: string;
      nowIso: string;
    },
  ): Promise<ObjectionRecord> {
    const res = await tx.query<ObjectionRecord>(
      `INSERT INTO objection_payments (id, applicant_id, question_id, payment_id, status, created_at)
       VALUES ($1, $2, $3, $4, 'FILED', $5)
       RETURNING *`,
      [obj.id, obj.applicantId, obj.questionId, obj.paymentId, obj.nowIso],
    );
    return res.rows[0]!;
  }

  async findObjectionById(tx: SqlExecutor, objectionId: string): Promise<ObjectionRecord | null> {
    const res = await tx.query<ObjectionRecord>(`SELECT * FROM objection_payments WHERE id = $1`, [
      objectionId,
    ]);
    return res.rows[0] ?? null;
  }

  async markObjectionUpheld(tx: SqlExecutor, objectionId: string): Promise<void> {
    await tx.query(`UPDATE objection_payments SET status = 'UPHELD' WHERE id = $1`, [objectionId]);
  }

  async insertRefundOnce(
    tx: SqlExecutor,
    refund: {
      id: string;
      objectionId: string;
      paymentId: string;
      amountPaise: number;
      nowIso: string;
    },
  ): Promise<RefundRecord | null> {
    const res = await tx.query<RefundRecord>(
      `INSERT INTO refunds (id, objection_id, payment_id, amount_paise, status, created_at)
       VALUES ($1, $2, $3, $4, 'ISSUED', $5)
       ON CONFLICT (objection_id) DO NOTHING
       RETURNING *`,
      [refund.id, refund.objectionId, refund.paymentId, refund.amountPaise, refund.nowIso],
    );
    return res.rows[0] ?? null;
  }

  async findRefundByObjectionId(
    tx: SqlExecutor,
    objectionId: string,
  ): Promise<RefundRecord | null> {
    const res = await tx.query<RefundRecord>(`SELECT * FROM refunds WHERE objection_id = $1`, [
      objectionId,
    ]);
    return res.rows[0] ?? null;
  }
}
