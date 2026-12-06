export interface AnswerKeyQuestion {
  questionNumber: number; // 1..150
  correctOptions: string[]; // supports multiple correct answers
  dropped: boolean; // if true, everyone gets +1
}

export interface QuestionBreakdown {
  questionNumber: number;
  selected: string | null;
  outcome: 'CORRECT' | 'WRONG' | 'BLANK' | 'DROPPED';
  delta: number;
}

export interface RawScoreResult {
  rawMarks: number;
  wrongCount: number;
  breakdown: QuestionBreakdown[];
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Scores 150 questions:
 * - Dropped question: +1 for everyone
 * - Blank (null or ''): 0
 * - Correct (matches any in correctOptions): +1
 * - Wrong: -0.25
 */
export function scoreSheet(
  answers: ReadonlyArray<string | null>,
  keyQuestions: ReadonlyArray<AnswerKeyQuestion>,
): RawScoreResult {
  let rawMarks = 0;
  let wrongCount = 0;
  const breakdown: QuestionBreakdown[] = [];

  for (let i = 0; i < keyQuestions.length; i++) {
    const q = keyQuestions[i]!;
    const selected = answers[i] ?? null;

    if (q.dropped) {
      rawMarks += 1;
      breakdown.push({
        questionNumber: q.questionNumber,
        selected,
        outcome: 'DROPPED',
        delta: 1,
      });
    } else if (!selected) {
      breakdown.push({
        questionNumber: q.questionNumber,
        selected: null,
        outcome: 'BLANK',
        delta: 0,
      });
    } else if (q.correctOptions.includes(selected)) {
      rawMarks += 1;
      breakdown.push({
        questionNumber: q.questionNumber,
        selected,
        outcome: 'CORRECT',
        delta: 1,
      });
    } else {
      rawMarks -= 0.25;
      wrongCount += 1;
      breakdown.push({
        questionNumber: q.questionNumber,
        selected,
        outcome: 'WRONG',
        delta: -0.25,
      });
    }
  }

  return { rawMarks: round2(rawMarks), wrongCount, breakdown };
}

export interface ShiftDistribution {
  mean: number;
  sd: number;
}

export function computeMeanAndSd(values: ReadonlyArray<number>): ShiftDistribution {
  if (values.length === 0) return { mean: 0, sd: 0 };
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return { mean, sd: Math.sqrt(variance) };
}

/**
 * Normalised = (raw - shift mean) / shift SD * overall SD + overall mean, rounded to 2 decimals.
 */
export function normaliseScore(
  raw: number,
  shiftStats: ShiftDistribution,
  overallStats: ShiftDistribution,
): number {
  if (shiftStats.sd === 0) {
    return round2(overallStats.mean);
  }
  const z = (raw - shiftStats.mean) / shiftStats.sd;
  return round2(z * overallStats.sd + overallStats.mean);
}

export interface MeritEntry {
  candidateId: string;
  normalisedMarks: number;
  wrongCount: number;
  dobIso: string; // YYYY-MM-DD
}

/**
 * Merit order:
 * 1. Higher normalised marks
 * 2. Fewer wrong answers
 * 3. Earlier date of birth
 * 4. candidateId ascending (deterministic tie-break)
 */
export function rankMerit<T extends MeritEntry>(entries: ReadonlyArray<T>): Array<T & { rank: number }> {
  const sorted = [...entries].sort((a, b) => {
    if (b.normalisedMarks !== a.normalisedMarks) return b.normalisedMarks - a.normalisedMarks;
    if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
    if (a.dobIso !== b.dobIso) return a.dobIso < b.dobIso ? -1 : 1;
    return a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0;
  });

  return sorted.map((entry, idx) => ({ ...entry, rank: idx + 1 }));
}

export function explainScoreChange(
  oldBreakdown: ReadonlyArray<QuestionBreakdown>,
  newBreakdown: ReadonlyArray<QuestionBreakdown>,
): Array<{ questionNumber: number; oldDelta: number; newDelta: number; reason: string }> {
  const changes: Array<{ questionNumber: number; oldDelta: number; newDelta: number; reason: string }> = [];
  for (let i = 0; i < newBreakdown.length; i++) {
    const o = oldBreakdown[i];
    const n = newBreakdown[i]!;
    if (!o || o.delta !== n.delta || o.outcome !== n.outcome) {
      changes.push({
        questionNumber: n.questionNumber,
        oldDelta: o?.delta ?? 0,
        newDelta: n.delta,
        reason:
          n.outcome === 'DROPPED'
            ? `Question ${n.questionNumber} dropped (+1 awarded)`
            : `Key revised for Q${n.questionNumber}: ${o?.outcome ?? 'NONE'} -> ${n.outcome}`,
      });
    }
  }
  return changes;
}
