import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { resolveConfig } from '../config.js';
import { goTestParser } from '../parsers/gotest.js';
import type { RunRecord, TestCaseResult, TestStatus } from '../types.js';
import { buildHistories, classifyAll } from './classify.js';
import { summarizeRuns } from './runs.js';

const cfg = resolveConfig();

function record(results: TestCaseResult[], options: Partial<RunRecord> = {}): RunRecord {
  return {
    runId: 'go',
    timestamp: '2026-11-30T00:00:00Z',
    source: 'report',
    parsedFrom: 'go-test',
    attempt: 1,
    results,
    ...options,
  };
}

function parse(...statuses: TestStatus[]): TestCaseResult[] {
  const stream = statuses
    .flatMap((status) => ['run', status])
    .map((Action) => JSON.stringify({ Action, Package: 'example.com/demo', Test: 'TestRepeat' }))
    .join('\n');
  return goTestParser.parse(stream, 'go-report.jsonl').results;
}

it('keeps real Go repeats in execution order while preserving the failing aggregate', () => {
  const fixture = readFileSync('tests/parsers-fixtures/go-count2.jsonl', 'utf8');
  const test = goTestParser
    .parse(fixture, 'go-count2.jsonl')
    .results.find((result) => result.name === 'TestFlaky')!;
  expect(test).toMatchObject({
    status: 'fail',
    attempts: ['fail', 'pass'],
    independentRepeats: true,
  });
  expect(buildHistories([record([test])])[0]?.observations.map(({ status }) => status)).toEqual([
    'fail',
    'pass',
  ]);
  expect(classifyAll([record([test])], cfg)[0]).toMatchObject({
    lastStatus: 'fail',
    retryRescues: 0,
    sameShaFlips: 0,
  });
  expect(classifyAll([record([test], { commitSha: 'same' })], cfg)[0]).toMatchObject({
    lastStatus: 'fail',
    classification: 'flaky-confirmed',
    retryRescues: 0,
    sameShaFlips: 1,
  });
  expect(summarizeRuns([record([test])], 50)[0]).toMatchObject({ passCount: 0, failCount: 1 });
});

it.each([
  { statuses: ['pass', 'skip'], passCount: 1, failCount: 0 },
  { statuses: ['fail', 'skip'], passCount: 0, failCount: 1 },
  { statuses: ['skip', 'skip'], passCount: 0, failCount: 0 },
] as const)(
  'counts a Go run with executions $statuses consistently',
  ({ statuses, passCount, failCount }) => {
    const records = [record(parse(...statuses))];
    expect(summarizeRuns(records, 50)[0]).toMatchObject({ passCount, failCount });
    expect(classifyAll(records, cfg)[0]?.runsObserved).toBe(passCount + failCount);
  },
);

it('uses the Go aggregate at the boundary of actual live retry attempts', () => {
  const rescued = [record(parse('fail', 'pass')), record(parse('pass'), { attempt: 2 })];
  expect(classifyAll(rescued, cfg)[0]?.retryRescues).toBe(1);
  const notRescued = [record(parse('fail')), record(parse('pass', 'fail'), { attempt: 2 })];
  expect(classifyAll(notRescued, cfg)[0]?.retryRescues).toBe(0);
});

it('keeps the old interpretation for history without the independent repeat marker', () => {
  const old = parse('fail')[0]!;
  const runs = [record([{ ...old, attempts: ['pass', 'fail'] }])];
  expect(buildHistories(runs)[0]?.observations.map(({ status }) => status)).toEqual([
    'pass',
    'fail',
  ]);
  expect(classifyAll(runs, cfg)[0]).toMatchObject({ lastStatus: 'fail', retryRescues: 0 });
});
