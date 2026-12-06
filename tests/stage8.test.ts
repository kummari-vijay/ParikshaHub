import { describe, expect, it } from 'vitest';
import {
  FakeClock,
  createLogger,
  type SqlExecutor,
  type SqlQueryResult,
  type TransactionRunner,
} from '../packages/shared/src/index.js';
import {
  ResultsService,
  type PublishedResultRow,
  type ResultCache,
} from '../services/scoring/src/services/results-service.js';
import {
  NotificationService,
  type DepartmentTransport,
  type SmsVendorClient,
  type WhatsappVendorClient,
} from '../services/scoring/src/services/notification-service.js';
import { verifyDepartmentSignature } from '../simulators/department/src/server.js';

class InMemoryResultsAndNotifDb implements SqlExecutor, TransactionRunner {
  public pendingReviewCount = 0;
  public unscoredCount = 0;
  public scores: Array<{
    candidate_id: string;
    shift_number: number;
    sheet_image_key: string;
    key_version: number;
    normalisation_version: number;
    raw_marks: number;
    wrong_count: number;
    normalised_marks: number;
  }> = [];
  public publishedResults: PublishedResultRow[] = [];
  public departmentDeliveries: Array<{
    id: string;
    department_id: string;
    revision: number;
    payload: Record<string, unknown>;
    signature: string;
    status: string;
    attempts: number;
  }> = [];
  public notificationLogs: Array<{
    id: string;
    candidate_id: string;
    channel: string;
    result_revision: number;
    status: string;
    vendor_msg_id: string | null;
  }> = [];
  public outbox: Array<{ event_type: string; payload: Record<string, unknown> }> = [];

  async withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return fn(this);
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    if (text.includes('FROM human_review_queue')) {
      return { rows: [{ count: this.pendingReviewCount } as unknown as T], rowCount: 1 };
    }
    if (text.includes('LEFT JOIN sheet_scores')) {
      return { rows: [{ count: this.unscoredCount } as unknown as T], rowCount: 1 };
    }
    if (text.includes('FROM sheet_scores')) {
      return { rows: this.scores as unknown as T[], rowCount: this.scores.length };
    }
    if (text.includes('SELECT MAX(revision) AS max_rev')) {
      const maxRev = this.publishedResults.reduce((m, r) => Math.max(m, r.revision), 0);
      return { rows: [{ max_rev: maxRev } as unknown as T], rowCount: 1 };
    }
    if (text.includes('INSERT INTO published_results')) {
      this.publishedResults.push({
        id: String(values[0]),
        candidate_id: String(values[1]),
        revision: Number(values[2]),
        reason: String(values[3]),
        document: JSON.parse(String(values[4])) as Record<string, unknown>,
        published_at: String(values[5]),
      });
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('FROM published_results WHERE candidate_id = $1')) {
      const rows = this.publishedResults
        .filter((r) => r.candidate_id === values[0])
        .sort((a, b) => b.revision - a.revision);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (text.includes('INSERT INTO department_deliveries')) {
      const deptId = String(values[1]);
      const rev = Number(values[2]);
      if (!this.departmentDeliveries.some((d) => d.department_id === deptId && d.revision === rev)) {
        this.departmentDeliveries.push({
          id: String(values[0]),
          department_id: deptId,
          revision: rev,
          payload: JSON.parse(String(values[3])) as Record<string, unknown>,
          signature: String(values[4]),
          status: 'PENDING',
          attempts: 0,
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('SELECT id FROM department_deliveries')) {
      const d = this.departmentDeliveries.find(
        (x) => x.department_id === values[0] && x.revision === values[1],
      );
      return { rows: d ? [{ id: d.id } as unknown as T] : [], rowCount: d ? 1 : 0 };
    }
    if (text.includes('FROM department_deliveries') && text.includes('PENDING')) {
      const rows = this.departmentDeliveries.filter(
        (d) => d.department_id === values[0] && (d.status === 'PENDING' || d.status === 'FAILED'),
      );
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (text.includes('UPDATE department_deliveries')) {
      const d = this.departmentDeliveries.find((x) => x.id === values[0]);
      if (d) {
        d.status = text.includes("status = 'DELIVERED'") ? 'DELIVERED' : 'FAILED';
        d.attempts = Number(values[1] ?? d.attempts + 1);
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('INSERT INTO notification_logs')) {
      const cid = String(values[1]);
      const channel = text.includes("'WHATSAPP'") ? 'WHATSAPP' : 'SMS';
      const rev = Number(values[2]);
      if (
        this.notificationLogs.some(
          (n) => n.candidate_id === cid && n.channel === channel && n.result_revision === rev,
        )
      ) {
        return { rows: [], rowCount: 0 };
      }
      const id = String(values[0]);
      this.notificationLogs.push({
        id,
        candidate_id: cid,
        channel,
        result_revision: rev,
        status: channel === 'WHATSAPP' ? 'DELIVERED' : 'SENT',
        vendor_msg_id: null,
      });
      return { rows: [{ id } as unknown as T], rowCount: 1 };
    }
    if (text.includes('UPDATE notification_logs SET vendor_msg_id')) {
      const n = this.notificationLogs.find((x) => x.id === values[0]);
      if (n) n.vendor_msg_id = String(values[1]);
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('FROM notification_logs')) {
      const rows = this.notificationLogs.filter(
        (n) => n.channel === 'SMS' && n.result_revision === values[0] && n.status === 'SENT',
      );
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (text.includes("UPDATE notification_logs SET status = 'DELIVERED'")) {
      const n = this.notificationLogs.find((x) => x.id === values[0]);
      if (n) n.status = 'DELIVERED';
      return { rows: [], rowCount: 1 };
    }
    if (text.includes("UPDATE notification_logs SET status = 'UNDELIVERED'")) {
      const n = this.notificationLogs.find((x) => x.id === values[0]);
      if (n) n.status = 'UNDELIVERED';
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('INSERT INTO outbox_events')) {
      this.outbox.push({
        event_type: String(values[2]),
        payload: JSON.parse(String(values[6])) as Record<string, unknown>,
      });
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }
}

class InMemoryResultCache implements ResultCache {
  private map = new Map<string, string>();
  private counters = new Map<string, number>();

  async get(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }
  async incrWithTtl(key: string): Promise<number> {
    const next = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, next);
    return next;
  }
}

describe('Stage 8: Results, read model, department & SMS/WhatsApp notifications', () => {
  const logger = createLogger('stage8-test');

  it('Scenario 12: enforces publication minute & review gate, immutable revisions, and Invariant 10 auth guard', async () => {
    const db = new InMemoryResultsAndNotifDb();
    db.scores = [
      {
        candidate_id: 'cand-a',
        shift_number: 1,
        sheet_image_key: 'img-a',
        key_version: 2,
        normalisation_version: 2,
        raw_marks: 130,
        wrong_count: 2,
        normalised_marks: 132.5,
      },
    ];
    db.pendingReviewCount = 1;

    const clock = new FakeClock(new Date('2026-12-10T09:59:00.000Z'));
    const announcedAtIso = '2026-12-10T10:00:00.000Z';
    const service = new ResultsService(db, new InMemoryResultCache(), clock, logger);

    // Before announced minute -> rejected
    await expect(
      service.publishResults({
        announcedAtIso,
        finalKeyVersion: 2,
        reason: 'Initial publication',
        traceId: 't-1',
      }),
    ).rejects.toThrow('before the announced minute');

    // At announced minute, but pending review > 0 -> rejected
    clock.setNow(new Date('2026-12-10T10:00:00.000Z'));
    await expect(
      service.publishResults({
        announcedAtIso,
        finalKeyVersion: 2,
        reason: 'Initial publication',
        traceId: 't-2',
      }),
    ).rejects.toThrow('human review queue');

    // Resolve review -> publishes revision 1
    db.pendingReviewCount = 0;
    const rev1 = await service.publishResults({
      announcedAtIso,
      finalKeyVersion: 2,
      reason: 'Initial publication',
      traceId: 't-3',
    });
    expect(rev1).toEqual({ revision: 1, publishedCount: 1 });

    // Invariant 10: cand-b cannot view cand-a's result
    await expect(
      service.getCandidateResult({
        candidateId: 'cand-a',
        requesterCandidateId: 'cand-b',
        requesterRole: 'CANDIDATE',
        clientIp: '127.0.0.1',
      }),
    ).rejects.toThrow('Forbidden');

    // Invariant 7: revision 2 preserves revision 1 in history
    const rev2 = await service.publishResults({
      announcedAtIso,
      finalKeyVersion: 2,
      reason: 'Corrected Q14 per court order',
      traceId: 't-4',
    });
    expect(rev2.revision).toBe(2);

    const lookup = await service.getCandidateResult({
      candidateId: 'cand-a',
      requesterCandidateId: 'cand-a',
      requesterRole: 'CANDIDATE',
      clientIp: '127.0.0.1',
    });
    expect(lookup.history).toHaveLength(2);
    expect(lookup.latest['revision']).toBe(2);
  });

  it('Scenario 13: HMAC-signed department delivery fails when down and succeeds on replay', async () => {
    const db = new InMemoryResultsAndNotifDb();
    let deptDown = true;
    const received: Array<{ payload: Record<string, unknown>; sig: string }> = [];

    const deptTransport: DepartmentTransport = {
      async send(_deptId, payload, signature) {
        if (deptDown) return { ok: false, status: 503 };
        if (!verifyDepartmentSignature(payload, signature)) return { ok: false, status: 401 };
        received.push({ payload, sig: signature });
        return { ok: true, status: 200 };
      },
    };

    const smsDummy: SmsVendorClient = {
      async sendSms() {
        return { messageId: 'm1' };
      },
      async checkReceipt() {
        return { delivered: true };
      },
    };
    const waDummy: WhatsappVendorClient = {
      async sendWhatsapp() {
        return { messageId: 'w1' };
      },
    };

    const notif = new NotificationService(
      db,
      deptTransport,
      smsDummy,
      waDummy,
      new FakeClock(),
      logger,
    );

    const first = await notif.notifyDepartment({
      departmentId: 'DEPT-REVENUE',
      revision: 1,
      payload: { selectedCount: 100 },
      traceId: 't-dept-1',
      maxRetries: 2,
    });
    expect(first.status).toBe('FAILED');

    deptDown = false;
    const replay = await notif.replayFailedDepartmentDeliveries('DEPT-REVENUE', 't-dept-replay');
    expect(replay).toEqual({ replayed: 1, delivered: 1 });
    expect(received).toHaveLength(1);
  });

  it('Scenario 14: SMS 2% silent drop reconciled to WhatsApp fallback with no duplicate per channel', async () => {
    const db = new InMemoryResultsAndNotifDb();
    const droppedMsgId = 'sms-dropped-1';
    let smsCount = 0;
    const waSent: string[] = [];

    const smsClient: SmsVendorClient = {
      async sendSms() {
        smsCount += 1;
        return { messageId: smsCount === 1 ? droppedMsgId : `sms-ok-${smsCount}` };
      },
      async checkReceipt(messageId) {
        return { delivered: messageId !== droppedMsgId };
      },
    };
    const waClient: WhatsappVendorClient = {
      async sendWhatsapp(candidateId) {
        waSent.push(candidateId);
        return { messageId: `wa-${candidateId}` };
      },
    };

    const notif = new NotificationService(
      db,
      {
        async send() {
          return { ok: true, status: 200 };
        },
      },
      smsClient,
      waClient,
      new FakeClock(),
      logger,
      { smsPerSecondLimit: 100 },
    );

    // Send SMS to 3 candidates; candidate-1's SMS is silently dropped
    await notif.sendSmsOnce({ candidateId: 'c1', resultRevision: 1, message: 'Result out', traceId: 't1' });
    // Duplicate attempt on SMS channel for c1 is a no-op (Invariant 9)
    const dup = await notif.sendSmsOnce({
      candidateId: 'c1',
      resultRevision: 1,
      message: 'Result out',
      traceId: 't1-dup',
    });
    expect(dup.sent).toBe(false);

    await notif.sendSmsOnce({ candidateId: 'c2', resultRevision: 1, message: 'Result out', traceId: 't2' });
    await notif.sendSmsOnce({ candidateId: 'c3', resultRevision: 1, message: 'Result out', traceId: 't3' });

    const rec = await notif.reconcileSmsAndFallbackToWhatsapp(1, 't-rec');
    expect(rec).toEqual({ checked: 3, fallbackSent: 1 });
    expect(waSent).toEqual(['c1']);
  });
});
