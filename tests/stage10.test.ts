import { describe, expect, it } from 'vitest';
import { parseScenarioArgs } from '../scenarios/run.js';
import { percentile } from '../scenarios/load.js';

describe('Stage 10: Scenario runner & load test helpers', () => {
  it('parses --scenario and --seed CLI flags deterministically', () => {
    expect(parseScenarioArgs(['--scenario', '4', '--seed', '456'])).toEqual({
      scenario: '4',
      seed: 456,
    });
    expect(parseScenarioArgs([])).toEqual({
      scenario: 'hello',
      seed: 123,
    });
  });

  it('computes p95 latency accurately', () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(sorted, 95)).toBe(96);
    expect(percentile([], 95)).toBe(0);
  });
});
