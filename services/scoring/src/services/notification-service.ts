import crypto from 'node:crypto';
import type { Clock, Logger, SqlExecutor, TransactionRunner } from '@parikshahub/shared';

const DEFAULT_DEPT_HMAC_SECRET = 'dev-dept-hmac-secret-change-in-prod';

export function signDepartmentPayload(
  payload: Record<string, unknown>,
  secret = process.env['DEPARTMENT_HMAC_SECRET'] ?? DEFAULT_DEPT_HMAC_SECRET,
): string {
  return crypto.createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex');
}

export interface DepartmentTransport {
  send(
    departmentId: string,
    payload: Record<string, unknown>,
    signature: string,
    traceId: string,
  ): Promise<{ ok: boolean; status: number }>;
}

export interface SmsVendorClient {
  sendSms(candidateId: string, message: string, traceId: string): Promise<{ messageId: string }>;
  checkReceipt(messageId: string): Promise<{ delivered: boolean }>;
}

export interface WhatsappVendorClient {
  sendWhatsapp(
    candidateId: string,
    message: string,
    traceId: string,
  ): Promise<{ messageId: string }>;
}

export class HttpDepartmentTransport implements DepartmentTransport {
  constructor(private readonly baseUrl: string) {}

  async send(
    departmentId: string,
    payload: Record<string, unknown>,
    signature: string,
    traceId: string,
  ): Promise<{ ok: boolean; status: number }> {
    const res = await fetch(`${this.baseUrl}/api/v1/department/${departmentId}/notify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-pariksha-signature': signature,
        'x-trace-id': traceId,
      },
      body: JSON.stringify(payload),
    });
    return { ok: res.ok, status: res.status };
  }
}

export class NotificationService {
  private smsWindowStartMs = 0;
  private smsSentInWindow = 0;

  constructor(
    private readonly db: SqlExecutor & TransactionRunner,
    private readonly deptTransport: DepartmentTransport,
    private readonly smsClient: SmsVendorClient,
    private readonly whatsappClient: WhatsappVendorClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly options: { smsPerSecondLimit?: number } = {},
  ) {}

  async notifyDepartment(params: {
    departmentId: string;
    revision: number;
    payload: Record<string, unknown>;
    traceId: string;
    maxRetries?: number;
  }): Promise<{ status: 'DELIVERED' | 'FAILED'; attempts: number }> {
    const signature = signDepartmentPayload(params.payload);
    const nowIso = this.clock.now().toISOString();
    const maxRetries = params.maxRetries ?? 3;

    const deliveryId = await this.db.withTransaction(async (tx) => {
      const id = crypto.randomUUID();
      await tx.query(
        `INSERT INTO department_deliveries (
          id, department_id, revision, payload, signature, status, attempts, created_at
        ) VALUES ($1, $2, $3, $4::jsonb, $5, 'PENDING', 0, $6)
        ON CONFLICT (department_id, revision) DO NOTHING`,
        [id, params.departmentId, params.revision, JSON.stringify(params.payload), signature, nowIso],
      );
      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM department_deliveries WHERE department_id = $1 AND revision = $2`,
        [params.departmentId, params.revision],
      );
      return existing.rows[0]!.id;
    });

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const res = await this.deptTransport.send(
          params.departmentId,
          params.payload,
          signature,
          params.traceId,
        );
        if (res.ok) {
          await this.db.query(
            `UPDATE department_deliveries
             SET status = 'DELIVERED', attempts = $2, delivered_at = $3, last_error = NULL
             WHERE id = $1`,
            [deliveryId, attempt, this.clock.now().toISOString()],
          );
          return { status: 'DELIVERED', attempts: attempt };
        }
        throw new Error(`Department endpoint returned HTTP ${res.status}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Delivery failed';
        await this.db.query(
          `UPDATE department_deliveries SET status = 'FAILED', attempts = $2, last_error = $3 WHERE id = $1`,
          [deliveryId, attempt, msg],
        );
      }
    }

    return { status: 'FAILED', attempts: maxRetries };
  }

  async replayFailedDepartmentDeliveries(
    departmentId: string,
    traceId: string,
  ): Promise<{ replayed: number; delivered: number }> {
    const pending = await this.db.query<{
      id: string;
      revision: number;
      payload: Record<string, unknown>;
      signature: string;
    }>(
      `SELECT id, revision, payload, signature
       FROM department_deliveries
       WHERE department_id = $1 AND status IN ('PENDING', 'FAILED')
       ORDER BY revision ASC`,
      [departmentId],
    );

    let delivered = 0;
    for (const item of pending.rows) {
      const res = await this.deptTransport.send(departmentId, item.payload, item.signature, traceId);
      if (res.ok) {
        await this.db.query(
          `UPDATE department_deliveries
           SET status = 'DELIVERED', attempts = attempts + 1, delivered_at = $2, last_error = NULL
           WHERE id = $1`,
          [item.id, this.clock.now().toISOString()],
        );
        delivered += 1;
      }
    }

    return { replayed: pending.rows.length, delivered };
  }

  async sendSmsOnce(params: {
    candidateId: string;
    resultRevision: number;
    message: string;
    traceId: string;
  }): Promise<{ sent: boolean; rateLimited: boolean }> {
    const limit = this.options.smsPerSecondLimit ?? 100;
    const nowMs = this.clock.nowMs();
    if (nowMs - this.smsWindowStartMs >= 1000) {
      this.smsWindowStartMs = nowMs;
      this.smsSentInWindow = 0;
    }
    if (this.smsSentInWindow >= limit) {
      return { sent: false, rateLimited: true };
    }

    const inserted = await this.db.query<{ id: string }>(
      `INSERT INTO notification_logs (id, candidate_id, channel, result_revision, status, created_at)
       VALUES ($1, $2, 'SMS', $3, 'SENT', $4)
       ON CONFLICT (candidate_id, channel, result_revision) DO NOTHING
       RETURNING id`,
      [crypto.randomUUID(), params.candidateId, params.resultRevision, this.clock.now().toISOString()],
    );

    if ((inserted.rowCount ?? inserted.rows.length) === 0) {
      return { sent: false, rateLimited: false }; // Invariant 9: never twice on same channel
    }

    this.smsSentInWindow += 1;
    const vendorRes = await this.smsClient.sendSms(params.candidateId, params.message, params.traceId);
    await this.db.query(
      `UPDATE notification_logs SET vendor_msg_id = $2 WHERE id = $1`,
      [inserted.rows[0]!.id, vendorRes.messageId],
    );
    return { sent: true, rateLimited: false };
  }

  async reconcileSmsAndFallbackToWhatsapp(
    resultRevision: number,
    traceId: string,
  ): Promise<{ checked: number; fallbackSent: number }> {
    const sentLogs = await this.db.query<{
      id: string;
      candidate_id: string;
      vendor_msg_id: string | null;
    }>(
      `SELECT id, candidate_id, vendor_msg_id
       FROM notification_logs
       WHERE channel = 'SMS' AND result_revision = $1 AND status = 'SENT'`,
      [resultRevision],
    );

    let fallbackSent = 0;
    for (const log of sentLogs.rows) {
      if (!log.vendor_msg_id) continue;
      const receipt = await this.smsClient.checkReceipt(log.vendor_msg_id);
      if (receipt.delivered) {
        await this.db.query(`UPDATE notification_logs SET status = 'DELIVERED' WHERE id = $1`, [
          log.id,
        ]);
      } else {
        await this.db.query(`UPDATE notification_logs SET status = 'UNDELIVERED' WHERE id = $1`, [
          log.id,
        ]);

        const insertedWa = await this.db.query<{ id: string }>(
          `INSERT INTO notification_logs (id, candidate_id, channel, result_revision, status, created_at)
           VALUES ($1, $2, 'WHATSAPP', $3, 'DELIVERED', $4)
           ON CONFLICT (candidate_id, channel, result_revision) DO NOTHING
           RETURNING id`,
          [
            crypto.randomUUID(),
            log.candidate_id,
            resultRevision,
            this.clock.now().toISOString(),
          ],
        );
        if ((insertedWa.rowCount ?? insertedWa.rows.length) > 0) {
          const waRes = await this.whatsappClient.sendWhatsapp(
            log.candidate_id,
            `ParikshaHub Result Revision ${resultRevision} is published.`,
            traceId,
          );
          await this.db.query(`UPDATE notification_logs SET vendor_msg_id = $2 WHERE id = $1`, [
            insertedWa.rows[0]!.id,
            waRes.messageId,
          ]);
          fallbackSent += 1;
        }
      }
    }

    this.logger.info(
      { traceId, resultRevision, checked: sentLogs.rows.length, fallbackSent },
      'SMS reconciliation and WhatsApp fallback complete',
    );
    return { checked: sentLogs.rows.length, fallbackSent };
  }
}
