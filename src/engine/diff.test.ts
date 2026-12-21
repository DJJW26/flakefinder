import { describe, expect, it } from 'vitest';
import type { TestVerdict } from '../types.js';
import { computeNewFlakes } from './diff.js';

function verdict(testId: string, classification: TestVerdict['classification']): TestVerdict {
  return {
    testId,
    suite: 's.ts',
    name: `n-${testId}`,
    classification,
    tags: [],
    flakeScore: classification.startsWith('flaky') ? 70 : 0,
    confidence: 100,
    passRate: 0.5,
    runsObserved: 5,
    lastStatus: 'pass',
    lastSeen: new Date().toISOString(),
    medianDurationMs: null,
    p95DurationMs: null,
    sameShaFlips: 0,
    retryRescues: 0,
    directionChanges: 0,
  };
}

describe('computeNewFlakes', () => {
  it('null previous → every flaky verdict is new', () => {
    const current = [
      verdict('a', 'flaky-confirmed'),
      verdict('b', 'passing'),
      verdict('c', 'flaky-retry'),
    ];
    expect(computeNewFlakes(current, null).map((v) => v.testId)).toEqual(['a', 'c']);
  });
  it('only flakes absent from the previous flaky set are new', () => {
    const previous = [verdict('a', 'flaky-confirmed'), verdict('x', 'passing')];
    const current = [
      verdict('a', 'flaky-suspected'),
      verdict('b', 'flaky-confirmed'),
      verdict('c', 'failing'),
    ];
    expect(computeNewFlakes(current, previous).map((v) => v.testId)).toEqual(['b']);
  });
  it('a test flaky before AND now is known, not new', () => {
    const previous = [verdict('a', 'flaky-retry')];
    const current = [verdict('a', 'flaky-confirmed')];
    expect(computeNewFlakes(current, previous)).toEqual([]);
  });

  it('treats unknown persisted classifications as non-flaky', () => {
    const previous = JSON.parse(
      JSON.stringify([{ ...verdict('a', 'passing'), classification: '__proto__' }]),
    );
    const current = [verdict('a', 'flaky-confirmed')];
    expect(computeNewFlakes(current, previous)).toEqual(current);
  });
});
