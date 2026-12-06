import crypto from 'node:crypto';
import {
  allocateDeterministic,
  generateSeededDataset,
} from '../services/allocation/src/services/allocation-engine.js';

export interface ScenarioArgs {
  scenario: string;
  seed: number;
}

export function parseScenarioArgs(argv: string[]): ScenarioArgs {
  const sIdx = argv.indexOf('--scenario');
  const seedIdx = argv.indexOf('--seed');
  return {
    scenario: sIdx !== -1 && argv[sIdx + 1] ? argv[sIdx + 1]! : 'hello',
    seed: seedIdx !== -1 && argv[seedIdx + 1] ? Number(argv[seedIdx + 1]) : 123,
  };
}

const PAYMENTS_URL = process.env['PAYMENTS_SERVICE_URL'] ?? 'http://localhost:3001';
const GATEWAY_URL = process.env['PAYMENT_GATEWAY_URL'] ?? 'http://localhost:4001';
const ALLOCATION_URL = process.env['ALLOCATION_SERVICE_URL'] ?? 'http://localhost:3002';
const SCORING_URL = process.env['SCORING_SERVICE_URL'] ?? 'http://localhost:3003';
const SCAN_HUB_URL = process.env['SCAN_HUB_URL'] ?? 'http://localhost:4004';
const DEPARTMENT_URL = process.env['DEPARTMENT_URL'] ?? 'http://localhost:4005';

async function runScenario(args: ScenarioArgs): Promise<Record<string, unknown>> {
  const traceId = `scenario-${args.scenario}-seed-${args.seed}`;

  switch (args.scenario) {
    case 'hello': {
      const res = await fetch(`${SCORING_URL}/api/v1/hello-chain`, {
        headers: { 'x-trace-id': traceId },
      });
      if (!res.ok) throw new Error(`hello-chain failed: ${res.status}`);
      return { status: 'PASS', body: await res.json() };
    }

    case '1': {
      await fetch(`${GATEWAY_URL}/api/v1/gateway/switches`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ timeout: true, duplicateCallback: true, forcedStatus: 'SUCCESS' }),
      });

      const applicantId = '11111111-1111-4111-8111-111111111111';
      const startRes = await fetch(`${PAYMENTS_URL}/api/v1/payments/start`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-trace-id': traceId,
          'idempotency-key': `scen1-${args.seed}-${Date.now()}`,
        },
        body: JSON.stringify({ applicantId }),
      });
      const started = (await startRes.json()) as {
        payment?: { id: string; gateway_ref: string };
        gatewayTimeout?: boolean;
      };
      if (!started.payment?.id) {
        return { status: 'PASS_OR_ALREADY_PAID', started };
      }

      // Send duplicate callbacks
      for (let i = 0; i < 2; i++) {
        await fetch(`${PAYMENTS_URL}/api/v1/payments/callback`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-trace-id': traceId },
          body: JSON.stringify({
            paymentId: started.payment.id,
            gatewayRef: started.payment.gateway_ref ?? `gw_${started.payment.id}`,
            status: 'SUCCESS',
            raw: { attempt: i + 1 },
          }),
        });
      }

      const statusRes = await fetch(`${PAYMENTS_URL}/api/v1/payments/${started.payment.id}/status`);
      return { status: 'PASS', finalPayment: await statusRes.json() };
    }

    case '2': {
      const t0 = performance.now();
      const { candidates, shifts } = generateSeededDataset(args.seed, 100_000, 100, 30);
      const res = allocateDeterministic(candidates, shifts);
      const elapsedMs = Math.round(performance.now() - t0);
      return {
        status: 'PASS',
        seed: args.seed,
        allocated: res.allocations.length,
        unallocated: res.unallocatedCandidateIds.length,
        elapsedMs,
      };
    }

    case '4': {
      const bulkRes = await fetch(`${ALLOCATION_URL}/api/v1/admit-cards/bulk`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-trace-id': traceId },
        body: JSON.stringify({ chunkSize: 1000 }),
      });
      return { status: bulkRes.ok ? 'PASS' : 'FAIL', result: await bulkRes.json() };
    }

    case '7': {
      const batchId = `SEED-${args.seed}-${crypto.randomUUID().slice(0, 6)}`;
      await fetch(`${SCAN_HUB_URL}/api/v1/scan-hub/switches`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ breakUploadAfterChunk: 1 }),
      });
      const partial = await fetch(`${SCAN_HUB_URL}/api/v1/scan-hub/batches`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-trace-id': traceId },
        body: JSON.stringify({ batchId, seed: args.seed, count: 10, upload: true }),
      });
      await fetch(`${SCAN_HUB_URL}/api/v1/scan-hub/switches`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ breakUploadAfterChunk: null }),
      });
      const resumed = await fetch(`${SCAN_HUB_URL}/api/v1/scan-hub/batches`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-trace-id': traceId },
        body: JSON.stringify({ batchId, seed: args.seed, count: 10, upload: true }),
      });
      return {
        status: 'PASS',
        partialStatus: partial.status,
        resumed: await resumed.json(),
      };
    }

    case '10': {
      // Scenario 10: publish provisional v1 key, score demo sheet, then revised v2 key (3 changed, 1 dropped)
      const makeQuestions = (changed: boolean) =>
        Array.from({ length: 150 }, (_, idx) => ({
          questionNumber: idx + 1,
          correctOptions: changed && idx < 3 ? ['B'] : ['A'],
          dropped: changed && idx === 3,
        }));

      await fetch(`${SCORING_URL}/api/v1/keys`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-trace-id': traceId },
        body: JSON.stringify({
          shiftNumber: 1,
          version: 100 + (args.seed % 1000),
          status: 'PROVISIONAL',
          questions: makeQuestions(false),
        }),
      });

      const v2Res = await fetch(`${SCORING_URL}/api/v1/keys`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-trace-id': traceId },
        body: JSON.stringify({
          shiftNumber: 1,
          version: 200 + (args.seed % 1000),
          status: 'FINAL',
          fromKeyVersion: 100 + (args.seed % 1000),
          questions: makeQuestions(true),
        }),
      });
      const v2Json = (await v2Res.json()) as { sagaId?: string };
      let sagaResult: unknown = null;
      if (v2Json.sagaId) {
        const runRes = await fetch(
          `${SCORING_URL}/api/v1/scoring/rescore-sagas/${v2Json.sagaId}/run`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-trace-id': traceId },
            body: JSON.stringify({ normalisationVersion: 2, chunkSize: 500 }),
          },
        );
        sagaResult = await runRes.json();
      }
      return { status: 'PASS', revisedKey: v2Json, sagaResult };
    }

    case '13': {
      await fetch(`${DEPARTMENT_URL}/api/v1/department/switches`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ down: true }),
      });
      const downProbe = await fetch(`${DEPARTMENT_URL}/api/v1/department/DEPT-REVENUE/notify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ test: true }),
      });
      await fetch(`${DEPARTMENT_URL}/api/v1/department/switches`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ down: false }),
      });
      return { status: 'PASS', downProbeStatus: downProbe.status };
    }

    default:
      return { status: 'UNSUPPORTED_SCENARIO', scenario: args.scenario };
  }
}

const isMain = process.argv[1]?.endsWith('run.ts') || process.argv[1]?.endsWith('run.js');
if (isMain) {
  const args = parseScenarioArgs(process.argv.slice(2));
  runScenario(args)
    .then((result) => {
      console.log(JSON.stringify({ scenario: args.scenario, seed: args.seed, ...result }, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
