import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeNewFlakes } from '../engine/diff.js';
import { buildPrComment } from '../report/markdown.js';
import { updateVerdictState } from '../store/baseline-store.js';
import { snapshotPath } from '../store/history-store.js';
import type { TestVerdict } from '../types.js';
import { baselinePath, cacheKeys, recordBaseline, resolveBaseline } from './baseline.js';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
function storeDir(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'ff-baseline-'));
  dirs.push(d);
  return path.join(d, '.flakefinder');
}

function v(testId: string, classification: TestVerdict['classification']): TestVerdict {
  return {
    testId,
    suite: 's',
    name: testId,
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

/** One action execution against a (restored) store dir — mirrors action/index.ts steps 2 + 4. */
function actionRun(dir: string, runId: string, verdicts: TestVerdict[]): TestVerdict[] {
  const { previous } = resolveBaseline(dir, runId);
  const newFlakes = computeNewFlakes(verdicts, previous);
  mkdirSync(dir, { recursive: true });
  writeFileSync(snapshotPath(dir), JSON.stringify(verdicts), 'utf8');
  recordBaseline(dir, runId, previous);
  return newFlakes;
}

describe('cache keys (R5 #11)', () => {
  it('save key is unique per run attempt and job; restore is by prefix', () => {
    const a1 = cacheKeys({ sha: 'abc', runId: '100', runAttempt: '1', job: 'test' });
    const a2 = cacheKeys({ sha: 'abc', runId: '100', runAttempt: '2', job: 'test' });
    expect(a1.saveKey).toMatch(/^flakefinder-history-[0-9a-f]{8}-abc-100-1$/);
    expect(a2.saveKey).not.toBe(a1.saveKey);
    expect(a2.restoreKeys).toEqual([a1.saveKey.slice(0, -1), ...a1.restoreKeys]);
    expect(a1.restoreKeys).toEqual([a1.saveKey.slice(0, 29)]);
    expect(a1.saveKey.startsWith(a1.restoreKeys[0]!)).toBe(true);
  });
});

describe('cache key scope (QA ACT-4)', () => {
  const gh = { sha: 'abc', runId: '100', runAttempt: '1', job: 'test' };
  it('matrix legs with distinct history-keys get distinct save keys AND restore prefixes', () => {
    const a = cacheKeys(gh, { workingDirectory: '.', historyKey: 'node18' });
    const b = cacheKeys(gh, { workingDirectory: '.', historyKey: 'node20' });
    expect(a.saveKey).not.toBe(b.saveKey);
    expect(a.restoreKeys[0]).not.toBe(b.restoreKeys[0]);
    expect(a.restoreKeys.some((prefix) => b.saveKey.startsWith(prefix))).toBe(false);
  });
  it('two steps on different working directories do not collide', () => {
    const a = cacheKeys(gh, { workingDirectory: 'packages/a', historyKey: '' });
    const b = cacheKeys(gh, { workingDirectory: 'packages/b', historyKey: '' });
    expect(a.saveKey).not.toBe(b.saveKey);
  });
  it('the stream id is stable across runs, branches and attempts', () => {
    const s = { workingDirectory: '.', historyKey: '' };
    const k1 = cacheKeys(gh, s);
    const k2 = cacheKeys({ ...gh, sha: 'def', runId: '200', runAttempt: '3' }, s);
    expect(k2.restoreKeys.at(-1)).toBe(k1.restoreKeys[0]);
    expect(k2.saveKey.startsWith(k1.restoreKeys[0]!)).toBe(true);
  });
});

describe('re-running a failed job does not bypass fail-on-new-flakes (R5 #11)', () => {
  it('attempt 2 restores attempt 1’s cache but still diffs against the pre-run baseline', () => {
    const dir = storeDir();
    // state from the base branch's last run: nothing flaky
    actionRun(dir, 'base-run', [v('a', 'passing'), v('b', 'passing')]);

    // PR run 500, attempt 1: `a` became flaky → gate fails
    const attempt1 = actionRun(dir, '500', [v('a', 'flaky-confirmed'), v('b', 'passing')]);
    expect(attempt1.map((x) => x.testId)).toEqual(['a']);

    // attempt 2 (same run id) restores the cache attempt 1 saved — whose
    // snapshot already says `a` is flaky. It must still be NEW.
    const attempt2 = actionRun(dir, '500', [v('a', 'flaky-confirmed'), v('b', 'passing')]);
    expect(attempt2.map((x) => x.testId)).toEqual(['a']);
    const attempt3 = actionRun(dir, '500', [v('a', 'flaky-confirmed'), v('b', 'passing')]);
    expect(attempt3.map((x) => x.testId)).toEqual(['a']);
  });

  it('a later, different run diffs against the previous run’s snapshot as before', () => {
    const dir = storeDir();
    actionRun(dir, '500', [v('a', 'flaky-confirmed')]);
    expect(actionRun(dir, '501', [v('a', 'flaky-confirmed')])).toEqual([]); // known flake
    expect(resolveBaseline(dir, '502').source).toBe('snapshot');
  });

  it('first run: no snapshot → null baseline; corrupt snapshot → warning', () => {
    const dir = storeDir();
    expect(resolveBaseline(dir, '1')).toEqual({ previous: null, source: 'none', warnings: [] });
    mkdirSync(dir, { recursive: true });
    writeFileSync(snapshotPath(dir), '{nope', 'utf8');
    expect(resolveBaseline(dir, '1').warnings[0]).toContain('unreadable');
  });

  it('rejects malformed snapshot entries and never substitutes the current run for a broken baseline', () => {
    const dir = storeDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(snapshotPath(dir), '[null]');
    expect(resolveBaseline(dir, '7').warnings[0]).toContain('unreadable');
    writeFileSync(snapshotPath(dir), JSON.stringify([v('a', 'flaky-retry')]));
    writeFileSync(baselinePath(dir), JSON.stringify({ runId: '7', previous: [{}] }));
    expect(resolveBaseline(dir, '7').previous).toBeNull();
    expect(resolveBaseline(dir, '7').warnings[0]).toContain('unreadable');
    writeFileSync(baselinePath(dir), '{');
    expect(resolveBaseline(dir, '7').previous).toBeNull();
  });

  it('a first-run baseline (null) is reused on re-run: everything flaky stays new', () => {
    const dir = storeDir();
    expect(actionRun(dir, '7', [v('a', 'flaky-retry')])).toHaveLength(1);
    expect(actionRun(dir, '7', [v('a', 'flaky-retry')])).toHaveLength(1);
  });

  it('resolveBaseline does not create the store dir (read-only until recordBaseline)', () => {
    const dir = storeDir();
    resolveBaseline(dir, '1');
    expect(existsSync(dir)).toBe(false);
    recordBaseline(dir, '1', null);
    expect(existsSync(baselinePath(dir))).toBe(true);
  });
});

describe('stored comparison baselines', () => {
  const knownFlake = { ...v('known', 'flaky-retry'), lastMessage: 'old diagnostic' };
  const legacy = [v('new', 'passing'), knownFlake, v('broken', 'failing')];
  const compact = [{ testId: 'known', classification: 'flaky-retry', flakeScore: 70 }];
  const current = [
    v('new', 'flaky-confirmed'),
    { ...v('known', 'flaky-suspected'), flakeScore: 45 },
  ];
  const gitlabRunId = `gitlab-${'a'.repeat(64)}`;

  it.each([
    { source: 'action', runId: '7', file: 'action-baseline.json' },
    { source: 'cli', runId: '7', file: 'ci-baselines/7.json' },
    { source: 'cli', runId: gitlabRunId, file: `ci-baselines/gitlab/${gitlabRunId}.json` },
  ] as const)('writes only flakes in $file and reuses them on retry', ({ source, runId, file }) => {
    const dir = storeDir();
    const baselineFile = path.join(dir, file);
    mkdirSync(path.dirname(baselineFile), { recursive: true });
    writeFileSync(baselineFile, JSON.stringify({ runId, previous: legacy }));
    expect(resolveBaseline(dir, runId, baselineFile).previous).toEqual(legacy);

    rmSync(baselineFile);
    writeFileSync(snapshotPath(dir), JSON.stringify(legacy));
    const run = () =>
      updateVerdictState({ storeDir: dir, source, runId, maxRuns: 3 }, [], () => current);
    const first = run();
    expect(first.baseline.source).toBe('snapshot');
    expect(JSON.parse(readFileSync(snapshotPath(dir), 'utf8'))).toEqual(
      current.map((row) => ({ ...row, scoringVersion: 1 })),
    );
    expect(JSON.parse(readFileSync(baselineFile, 'utf8'))).toEqual({
      runId,
      scoringVersion: 1,
      previous: compact,
    });

    const retry = run();
    expect(retry.baseline).toEqual({ previous: compact, source: 'earlier-attempt', warnings: [] });
    expect(computeNewFlakes(current, retry.baseline.previous).map(({ testId }) => testId)).toEqual([
      'new',
    ]);
    const retryComment = buildPrComment(current, retry.baseline.previous);
    expect(retryComment).toBe(buildPrComment(current, first.baseline.previous));
    expect(retryComment).toContain('↓25');
  });

  it.each([
    ['action', '7'],
    ['cli', '7'],
    ['cli', gitlabRunId],
    ['cli', ''],
  ] as const)(
    'resets incompatible %s comparisons for "%s" and resumes on the next run',
    (source, runId) => {
      const dir = storeDir();
      mkdirSync(dir, { recursive: true });
      writeFileSync(snapshotPath(dir), JSON.stringify([{ ...legacy[0], scoringVersion: 2 }]));
      const run = (id: string, rows = current) =>
        updateVerdictState({ storeDir: dir, source, runId: id, maxRuns: 3 }, [], () => rows);
      const first = run(runId);
      expect(first.baseline.warnings[0]).toContain('scoring version changed from 2 to 1');
      expect(computeNewFlakes(current, first.baseline.previous)).toEqual([]);
      const added = v('added', 'flaky-retry');
      const next = run('8', [...current, added]);
      expect(next.baseline.warnings).toEqual([]);
      expect(computeNewFlakes(next.verdicts, next.baseline.previous)).toEqual([added]);
      if (runId) {
        const retry = run(runId);
        expect(retry.baseline.source).toBe('earlier-attempt');
        expect(retry.baseline.warnings).toEqual(first.baseline.warnings);
        expect(computeNewFlakes(current, retry.baseline.previous)).toEqual([]);
      }
    },
  );

  it('does not grant a reset for malformed or mixed scoring versions', () => {
    const dir = storeDir();
    mkdirSync(dir, { recursive: true });
    for (const version of [null, '2', 0, 1.5, 2]) {
      writeFileSync(
        snapshotPath(dir),
        JSON.stringify([legacy[0], { ...knownFlake, scoringVersion: version }]),
      );
      const baseline = resolveBaseline(dir, '9');
      expect(baseline.previous).toBeNull();
      expect(baseline.warnings[0]).toContain('unreadable');
    }
  });

  it('compacts legacy Action archives and retains null and empty comparisons', () => {
    const dir = storeDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      baselinePath(dir),
      JSON.stringify({
        runId: '3',
        previous: legacy,
        recent: [
          { runId: '2', previous: [legacy[0]] },
          { runId: '1', previous: null },
        ],
      }),
    );
    expect(resolveBaseline(dir, '2').previous).toEqual([legacy[0]]);
    recordBaseline(dir, '4', [], baselinePath(dir), 3);
    expect(JSON.parse(readFileSync(baselinePath(dir), 'utf8'))).toEqual({
      runId: '4',
      scoringVersion: 1,
      previous: [],
      recent: [
        { runId: '3', scoringVersion: 1, previous: compact },
        { runId: '2', scoringVersion: 1, previous: [] },
        { runId: '1', scoringVersion: 1, previous: null },
      ],
    });
    expect(resolveBaseline(dir, '3').previous).toEqual(compact);
    expect(resolveBaseline(dir, '2').previous).toEqual([]);
    expect(resolveBaseline(dir, '1').previous).toBeNull();
  });
});
