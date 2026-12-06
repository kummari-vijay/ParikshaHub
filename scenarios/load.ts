export interface LoadStageResult {
  concurrency: number;
  requests: number;
  rps: number;
  p95Ms: number;
  errorRate: number;
}

export function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(sortedValues.length - 1, Math.floor((p / 100) * sortedValues.length));
  return sortedValues[idx]!;
}

export async function runLoadStage(
  url: string,
  concurrency: number,
  durationMs: number,
): Promise<LoadStageResult> {
  const latencies: number[] = [];
  let errors = 0;
  const deadline = Date.now() + durationMs;

  const worker = async () => {
    while (Date.now() < deadline) {
      const t0 = performance.now();
      try {
        const res = await fetch(url, {
          headers: { 'x-role': 'ADMIN', 'x-trace-id': 'load-test' },
        });
        if (!res.ok && res.status !== 404) errors += 1;
      } catch {
        errors += 1;
      }
      latencies.push(performance.now() - t0);
    }
  };

  const tStart = performance.now();
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const totalSec = (performance.now() - tStart) / 1000;

  latencies.sort((a, b) => a - b);
  const requests = latencies.length;
  return {
    concurrency,
    requests,
    rps: Math.round(requests / totalSec),
    p95Ms: Math.round(percentile(latencies, 95) * 100) / 100,
    errorRate: requests === 0 ? 0 : Math.round((errors / requests) * 10000) / 10000,
  };
}

const isMain = process.argv[1]?.endsWith('load.ts') || process.argv[1]?.endsWith('load.js');
if (isMain) {
  const target =
    process.env['LOAD_TARGET_URL'] ??
    `${process.env['SCORING_SERVICE_URL'] ?? 'http://localhost:3003'}/api/v1/hello`;

  (async () => {
    const results: LoadStageResult[] = [];
    for (const c of [10, 50, 100, 200]) {
      results.push(await runLoadStage(target, c, 2000));
    }
    console.log(JSON.stringify({ target, results }, null, 2));
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
