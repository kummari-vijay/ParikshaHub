import { describe, expect, it } from 'vitest';
import {
  FakeClock,
  createLogger,
  type SqlExecutor,
  type SqlQueryResult,
  type TransactionRunner,
} from '../packages/shared/src/index.js';
import {
  ScoringRepository,
  type AnswerKeyRow,
  type ReadableSheetRow,
  type RescoreSagaRow,
  type SheetScoreRow,
} from '../services/scoring/src/repositories/scoring-repository.js';
import {
  normaliseScore,
  rankMerit,
  scoreSheet,
  type AnswerKeyQuestion,
} from '../services/scoring/src/services/scoring-engine.js';
import { ScoringService } from '../services/scoring/src/services/scoring-service.js';

class InMemoryScoringDb implements SqlExecutor, TransactionRunner {
  public keys: AnswerKeyRow[] = [];
  public sheets: ReadableSheetRow[] = [];
  public scores: SheetScoreRow[] = [];
  public sagas = new Map<string, RescoreSagaRow>();
  public explanations: Array<{
    candidate_id: string;
    from_key_version: number;
    to_key_version: number;
    old_raw: number;
    new_raw: number;
    reasons: Array<{ questionNumber: number; reason: string }>;
  }> = [];
  public outbox: Array<{ event_type: string; payload: Record<string, unknown> }> = [];

  async withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return fn(this);
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    if (text.includes('INSERT INTO answer_keys')) {
      const row: AnswerKeyRow = {
        id: String(values[0]),
        shift_number: Number(values[1]),
        version: Number(values[2]),
        status: values[3] as 'PROVISIONAL' | 'FINAL',
        questions: JSON.parse(String(values[4])) as AnswerKeyQuestion[],
      };
      this.keys.push(row);
      return { rows: [row as unknown as T], rowCount: 1 };
    }
    if (text.includes('FROM answer_keys')) {
      const k = this.keys.find((x) => x.shift_number === values[0] && x.version === values[1]);
      return { rows: k ? [k as unknown as T] : [], rowCount: k ? 1 : 0 };
    }
    if (text.includes('FROM sheets WHERE id = $1')) {
      const s = this.sheets.find((x) => x.id === values[0]);
      return { rows: s ? [s as unknown as T] : [], rowCount: s ? 1 : 0 };
    }
    if (text.includes('FROM sheets') && text.includes('LIMIT $3')) {
      const shift = Number(values[0]);
      const after = values[1] as string | null;
      const limit = Number(values[2]);
      const rows = this.sheets
        .filter((s) => s.shift_number === shift && (!after || s.id > after))
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (text.includes('INSERT INTO sheet_scores')) {
      const sheetId = String(values[1]);
      const keyVersion = Number(values[5]);
      if (this.scores.some((s) => s.sheet_id === sheetId && s.key_version === keyVersion)) {
        return { rows: [], rowCount: 0 };
      }
      const row: SheetScoreRow = {
        id: String(values[0]),
        sheet_id: sheetId,
        candidate_id: String(values[2]),
        shift_number: Number(values[3]),
        sheet_image_key: String(values[4]),
        key_version: keyVersion,
        normalisation_version: Number(values[6]),
        raw_marks: Number(values[7]),
        wrong_count: Number(values[8]),
        normalised_marks: null,
        breakdown: JSON.parse(String(values[9])),
      };
      this.scores.push(row);
      return { rows: [row as unknown as T], rowCount: 1 };
    }
    if (text.includes('FROM sheet_scores WHERE sheet_id = $1 AND key_version = $2')) {
      const s = this.scores.find((x) => x.sheet_id === values[0] && x.key_version === values[1]);
      return { rows: s ? [s as unknown as T] : [], rowCount: s ? 1 : 0 };
    }
    if (text.includes('FROM sheet_scores WHERE key_version = $1')) {
      const rows = this.scores.filter((x) => x.key_version === values[0]);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (text.includes('UPDATE sheet_scores SET normalised_marks')) {
      const s = this.scores.find((x) => x.id === values[0]);
      if (s) {
        s.normalised_marks = Number(values[1]);
        s.normalisation_version = Number(values[2]);
      }
      return { rows: [], rowCount: s ? 1 : 0 };
    }
    if (text.includes('INSERT INTO rescore_sagas')) {
      const row: RescoreSagaRow = {
        id: String(values[0]),
        shift_number: Number(values[1]),
        from_key_version: Number(values[2]),
        to_key_version: Number(values[3]),
        status: 'RESCORING',
        last_sheet_id: null,
        processed_count: 0,
        last_error: null,
      };
      this.sagas.set(row.id, row);
      return { rows: [row as unknown as T], rowCount: 1 };
    }
    if (text.includes('FROM rescore_sagas WHERE id = $1')) {
      const s = this.sagas.get(String(values[0]));
      return { rows: s ? [s as unknown as T] : [], rowCount: s ? 1 : 0 };
    }
    if (text.includes('UPDATE rescore_sagas') && text.includes('last_sheet_id = $2')) {
      const s = this.sagas.get(String(values[0]));
      if (s) {
        s.last_sheet_id = String(values[1]);
        s.processed_count += Number(values[2]);
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('UPDATE rescore_sagas SET status = $2')) {
      const s = this.sagas.get(String(values[0]));
      if (s) {
        s.status = values[1] as RescoreSagaRow['status'];
        s.last_error = (values[2] as string | null) ?? null;
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('INSERT INTO score_explanations')) {
      const cid = String(values[1]);
      const fromV = Number(values[2]);
      const toV = Number(values[3]);
      if (!this.explanations.some((e) => e.candidate_id === cid && e.from_key_version === fromV && e.to_key_version === toV)) {
        this.explanations.push({
          candidate_id: cid,
          from_key_version: fromV,
          to_key_version: toV,
          old_raw: Number(values[4]),
          new_raw: Number(values[5]),
          reasons: JSON.parse(String(values[6])),
        });
      }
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

function makeKey(overrides: Record<number, { correctOptions?: string[]; dropped?: boolean }> = {}): AnswerKeyQuestion[] {
  return Array.from({ length: 150 }, (_, idx) => {
    const qNum = idx + 1;
    const ov = overrides[qNum];
    return {
      questionNumber: qNum,
      correctOptions: ov?.correctOptions ?? ['A'],
      dropped: ov?.dropped ?? false,
    };
  });
}

describe('Stage 7: Scoring, normalisation, merit, Scenarios 10 & 11 (Invariants 5 & 6)', () => {
  const logger = createLogger('stage7-test');

  it('scores +1/-0.25/0, multi-answer, dropped +1, normalises to 2 decimals, and ranks merit tie-breaks', () => {
    const key = makeKey({
      1: { correctOptions: ['A', 'B'], dropped: false },
      2: { correctOptions: ['C'], dropped: true }, // everyone gets +1
    });
    const answers = Array.from({ length: 150 }, (_, i) => {
      if (i === 0) return 'B'; // multi-answer correct (+1)
      if (i === 1) return null; // dropped (+1)
      if (i === 2) return 'D'; // wrong (-0.25)
      if (i === 3) return null; // blank (0)
      return 'A'; // 146 correct (+146)
    });

    const scored = scoreSheet(answers, key);
    expect(scored.rawMarks).toBe(147.75);
    expect(scored.wrongCount).toBe(1);

    const norm = normaliseScore(147.75, { mean: 120, sd: 10 }, { mean: 115, sd: 12 });
    expect(norm).toBe(148.3);

    const ranked = rankMerit([
      { candidateId: 'c3', normalisedMarks: 120, wrongCount: 4, dobIso: '1999-05-01' },
      { candidateId: 'c1', normalisedMarks: 120, wrongCount: 2, dobIso: '2000-01-01' },
      { candidateId: 'c2', normalisedMarks: 120, wrongCount: 2, dobIso: '1998-03-15' },
    ]);
    expect(ranked.map((r) => r.candidateId)).toEqual(['c2', 'c1', 'c3']);
  });

  it('Scenarios 10 & 11: revised key (3 changed, 1 dropped), worker killed halfway resumes, traceability & park on failure', async () => {
    const db = new InMemoryScoringDb();
    for (let i = 1; i <= 4; i++) {
      db.sheets.push({
        id: `00000000-0000-4000-8000-00000000000${i}`,
        candidate_id: `10000000-0000-4000-8000-00000000000${i}`,
        shift_number: 1,
        image_key: `sheets/batch1/cand-${i}.img`,
        answers: Array.from({ length: 150 }, () => (i === 1 ? 'B' : 'A')),
      });
    }

    const service = new ScoringService(new ScoringRepository(db), new FakeClock(), logger);

    // Publish v1 provisional key and score all 4 sheets
    await service.publishAnswerKey({
      shiftNumber: 1,
      version: 1,
      status: 'PROVISIONAL',
      questions: makeKey(),
      traceId: 't-k1',
    });

    for (const s of db.sheets) {
      await service.scoreSingleSheet({ sheetId: s.id, keyVersion: 1, normalisationVersion: 1 });
    }
    await service.normaliseKeyVersion({ keyVersion: 1, normalisationVersion: 1 });

    // Scenario 10: publish v2 final key (change Q1, Q2, Q3 to B; drop Q4)
    const rev = await service.publishAnswerKey({
      shiftNumber: 1,
      version: 2,
      status: 'FINAL',
      fromKeyVersion: 1,
      questions: makeKey({
        1: { correctOptions: ['B'] },
        2: { correctOptions: ['B'] },
        3: { correctOptions: ['B'] },
        4: { dropped: true },
      }),
      traceId: 't-k2',
    });
    expect(rev.sagaId).toBeDefined();
    expect(db.outbox.some((e) => e.event_type === 'KeyRevised')).toBe(true);

    // Scenario 11: worker 1 killed after 2 sheets
    const part1 = await service.runRescoreSaga({
      sagaId: rev.sagaId!,
      normalisationVersion: 2,
      chunkSize: 2,
      shouldAbortAfter: 2,
      traceId: 't-saga-1',
    });
    expect(part1).toEqual({ status: 'RESCORING', processed: 2, completed: false });

    // Worker 2 resumes and completes remaining 2 sheets
    const part2 = await service.runRescoreSaga({
      sagaId: rev.sagaId!,
      normalisationVersion: 2,
      chunkSize: 2,
      traceId: 't-saga-2',
    });
    expect(part2).toEqual({ status: 'COMPLETED', processed: 2, completed: true });

    // Verify all 4 sheets scored for v2 with traceability (Invariant 5) & explanations
    const v2Scores = db.scores.filter((s) => s.key_version === 2);
    expect(v2Scores).toHaveLength(4);
    for (const sc of v2Scores) {
      expect(sc.sheet_image_key).toContain('sheets/batch1/');
      expect(sc.key_version).toBe(2);
      expect(sc.normalisation_version).toBe(2);
      expect(sc.normalised_marks).not.toBeNull();
    }
    expect(db.explanations).toHaveLength(4);
    expect(db.explanations[0]?.reasons.length).toBeGreaterThanOrEqual(3);

    // Saga failure parks in PARKED_ALERT and raises alert
    const badRev = await service.publishAnswerKey({
      shiftNumber: 1,
      version: 3,
      status: 'FINAL',
      fromKeyVersion: 2,
      questions: makeKey(),
      traceId: 't-k3',
    });
    const failedSaga = await service.runRescoreSaga({
      sagaId: badRev.sagaId!,
      normalisationVersion: 3,
      simulateFailure: true,
      traceId: 't-fail',
    });
    expect(failedSaga.status).toBe('PARKED_ALERT');
    expect(db.outbox.some((e) => e.event_type === 'ScoringSagaParkedAlert')).toBe(true);
  });
});
