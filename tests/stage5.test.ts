import { describe, expect, it } from 'vitest';
import {
  FakeClock,
  createLogger,
  type SqlExecutor,
  type SqlQueryResult,
  type TransactionRunner,
} from '../packages/shared/src/index.js';
import {
  AdmitCardRepository,
  type AdmitCardRow,
  type AllocatedCandidateInfo,
} from '../services/allocation/src/repositories/admit-card-repository.js';
import {
  AdmitCardService,
  type AdmitCardJobPayload,
  type AdmitCardQueue,
  type CacheAndRateLimiter,
} from '../services/allocation/src/services/admit-card-service.js';
import type { ObjectStorage } from '../services/allocation/src/services/object-storage.js';

class InMemoryAdmitCardStore implements SqlExecutor, TransactionRunner {
  public allocations: AllocatedCandidateInfo[] = [];
  public cards: AdmitCardRow[] = [];

  async withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return fn(this);
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    if (text.includes('FROM allocations a') && text.includes('LIMIT $2')) {
      const afterId = values[0] as string | null;
      const limit = Number(values[1]);
      const sorted = [...this.allocations]
        .filter((a) => !afterId || a.candidate_id > afterId)
        .sort((a, b) => (a.candidate_id < b.candidate_id ? -1 : 1))
        .slice(0, limit);
      return { rows: sorted as unknown as T[], rowCount: sorted.length };
    }

    if (text.includes('FROM allocations a') && text.includes('WHERE a.candidate_id = $1')) {
      const found = this.allocations.find((a) => a.candidate_id === values[0]);
      return { rows: found ? [found as unknown as T] : [], rowCount: found ? 1 : 0 };
    }

    if (text.includes('SELECT MAX(version) AS max_v')) {
      const cid = String(values[0]);
      const maxV = this.cards
        .filter((c) => c.candidate_id === cid)
        .reduce((m, c) => Math.max(m, c.version), 0);
      return { rows: [{ max_v: maxV } as unknown as T], rowCount: 1 };
    }

    if (text.includes("UPDATE admit_cards SET status = 'INVALID'")) {
      const cid = String(values[0]);
      const below = Number(values[1]);
      for (const c of this.cards) {
        if (c.candidate_id === cid && c.version < below) c.status = 'INVALID';
      }
      return { rows: [], rowCount: 1 };
    }

    if (text.includes('INSERT INTO admit_cards')) {
      const cid = String(values[1]);
      const version = Number(values[3]);
      if (this.cards.some((c) => c.candidate_id === cid && c.version === version)) {
        return { rows: [], rowCount: 0 };
      }
      const row: AdmitCardRow = {
        id: String(values[0]),
        candidate_id: cid,
        allocation_id: String(values[2]),
        version,
        status: 'GENERATED',
        pdf_key: String(values[4]),
        qr_token: String(values[5]),
        created_at: String(values[6]),
      };
      this.cards.push(row);
      return { rows: [row as unknown as T], rowCount: 1 };
    }

    if (text.includes('FROM admit_cards WHERE candidate_id = $1 AND version = $2')) {
      const found = this.cards.find((c) => c.candidate_id === values[0] && c.version === values[1]);
      return { rows: found ? [found as unknown as T] : [], rowCount: found ? 1 : 0 };
    }

    if (text.includes('FROM admit_cards WHERE candidate_id = $1 ORDER BY version DESC')) {
      const found = [...this.cards]
        .filter((c) => c.candidate_id === values[0])
        .sort((a, b) => b.version - a.version)[0];
      return { rows: found ? [found as unknown as T] : [], rowCount: found ? 1 : 0 };
    }

    return { rows: [], rowCount: 0 };
  }
}

class InMemoryStorage implements ObjectStorage {
  public objects = new Map<string, Buffer>();

  async putObject(bucket: string, key: string, body: Buffer): Promise<void> {
    this.objects.set(`${bucket}/${key}`, body);
  }

  async getPresignedDownloadUrl(bucket: string, key: string, expires = 60): Promise<string> {
    return `http://minio.local/${bucket}/${key}?expires=${expires}`;
  }
}

class InMemoryCache implements CacheAndRateLimiter {
  public map = new Map<string, string>();
  public counters = new Map<string, number>();

  async get(key: string): Promise<string | null> {
    const v = this.map.get(key);
    return v === undefined || v === '' ? null : v;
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

describe('Stage 5: Admit cards (Scenarios 4 & 5, Invariant 8)', () => {
  const logger = createLogger('stage5-test');

  it('Scenario 4: killed worker mid-run resumes with no gaps and no duplicates', async () => {
    const db = new InMemoryAdmitCardStore();
    for (let i = 1; i <= 10; i++) {
      db.allocations.push({
        candidate_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        allocation_id: `alloc-${i}`,
        centre_code: 'C001',
        shift_number: 1,
        seat_number: i,
      });
    }

    const storage = new InMemoryStorage();
    const cache = new InMemoryCache();
    const service = new AdmitCardService(
      new AdmitCardRepository(db),
      storage,
      cache,
      new FakeClock(),
      logger,
    );

    // Worker 1 processes 5 cards then dies
    const firstRun = await service.runBulkWithCursor({
      chunkSize: 4,
      shouldAbortAfter: 5,
      traceId: 'w1',
    });
    expect(firstRun).toEqual({ processed: 5, created: 5, completed: false });

    // Worker 2 resumes from persisted cursor
    const secondRun = await service.runBulkWithCursor({
      chunkSize: 4,
      traceId: 'w2',
    });
    expect(secondRun).toEqual({ processed: 5, created: 5, completed: true });

    // Exactly 10 cards, 0 gaps, 0 duplicates, PDFs stored in MinIO
    expect(db.cards).toHaveLength(10);
    expect(storage.objects.size).toBe(10);
    const firstPdf = [...storage.objects.values()][0]!.toString('utf8');
    expect(firstPdf.startsWith('%PDF-1.4')).toBe(true);
  });

  it('Scenario 5: reissue goes on high-priority queue and overtakes bulk jobs', async () => {
    const db = new InMemoryAdmitCardStore();
    const cid = '00000000-0000-4000-8000-000000000001';
    db.allocations.push({
      candidate_id: cid,
      allocation_id: 'alloc-1',
      centre_code: 'C001',
      shift_number: 1,
      seat_number: 1,
    });

    const jobs: Array<{ priority: number; data: AdmitCardJobPayload }> = [];
    const queue: AdmitCardQueue = {
      async add(_name, data, opts) {
        jobs.push({ priority: opts?.priority ?? 10, data });
        jobs.sort((a, b) => a.priority - b.priority);
      },
    };

    const service = new AdmitCardService(
      new AdmitCardRepository(db),
      new InMemoryStorage(),
      new InMemoryCache(),
      new FakeClock(),
      logger,
      queue,
    );

    await queue.add(
      'bulk',
      { kind: 'BULK_ITEM', candidateId: 'bulk-cand', version: 1, traceId: 't-bulk' },
      { priority: 10 },
    );

    const reissue = await service.enqueueReissue({ candidateId: cid, traceId: 't-reissue' });
    expect(reissue.enqueued).toBe(true);
    expect(jobs[0]?.data.kind).toBe('REISSUE_ITEM');
    expect(jobs[0]?.priority).toBe(1);
  });

  it('Invariant 8: replaced or tampered QR tokens verify as invalid with zero personal data', async () => {
    const db = new InMemoryAdmitCardStore();
    const cid = '00000000-0000-4000-8000-000000000002';
    db.allocations.push({
      candidate_id: cid,
      allocation_id: 'alloc-2',
      centre_code: 'C002',
      shift_number: 2,
      seat_number: 14,
    });

    const service = new AdmitCardService(
      new AdmitCardRepository(db),
      new InMemoryStorage(),
      new InMemoryCache(),
      new FakeClock(),
      logger,
    );

    const v1 = await service.generateForCandidate({ candidateId: cid, version: 1, traceId: 't-1' });
    const checkV1 = await service.verifyQrToken(v1.card.qr_token!);
    expect(checkV1).toEqual({ valid: true });
    expect(JSON.stringify(checkV1)).not.toContain(cid);

    // Reissue v2 -> v1 must now be invalid ('replaced')
    await service.enqueueReissue({ candidateId: cid, traceId: 't-2' });
    const checkV1After = await service.verifyQrToken(v1.card.qr_token!);
    expect(checkV1After).toEqual({ valid: false, reason: 'replaced' });

    const v2Check = await service.verifyQrToken(db.cards.find((c) => c.version === 2)!.qr_token!);
    expect(v2Check).toEqual({ valid: true });

    const badSig = await service.verifyQrToken('tampered.token');
    expect(badSig).toEqual({ valid: false, reason: 'invalid_signature' });

    const dl = await service.getDownloadUrl(cid, '127.0.0.1');
    expect(dl.version).toBe(2);
    expect(dl.url).toContain('v2.pdf');
  });
});
