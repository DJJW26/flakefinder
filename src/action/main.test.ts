import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { create } from '@actions/glob';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PR_COMMENT_MARKER } from '../report/markdown.js';
import { snapshotPath } from '../store/history-store.js';
import * as atomicRename from '../util/atomic-rename.js';
import type { CacheApi } from './history-cache.js';
import { type ActionDeps, inputFromEnv, runAction } from './main.js';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function workspace(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'ff-action-'));
  dirs.push(dir);
  return dir;
}

const junit = (status: 'pass' | 'fail') =>
  `<testsuites><testsuite name="s"><testcase classname="s" name="stable"/><testcase classname="s" name="wobbly">${
    status === 'fail' ? '<failure message="boom">boom</failure>' : ''
  }</testcase></testsuite></testsuites>`;

interface Recorder {
  failed: string[];
  warnings: string[];
  infos: string[];
  outputs: Record<string, string | number>;
  summaries: string[];
  uploads: string[][];
  artifactNames: string[];
  requests: Array<{ url: string; method: string; body?: string }>;
}

/** GitHub REST fake: GET comments → `comments`, /user → 403 (GITHUB_TOKEN), writes → 2xx. */
function fakeFetch(rec: Recorder, comments: unknown[] = []): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    rec.requests.push({ url: String(url), method, body: init?.body as string | undefined });
    if (String(url).endsWith('/user')) return new Response('{}', { status: 403 });
    if (method === 'GET') return new Response(JSON.stringify(comments), { status: 200 });
    return new Response('{"id":1}', { status: method === 'POST' ? 201 : 200 });
  }) as typeof fetch;
}

const noCache: CacheApi = {
  isFeatureAvailable: () => false,
  restoreCache: async () => undefined,
  saveCache: async () => -1,
};

function deps(
  baseDir: string,
  env: NodeJS.ProcessEnv,
  opts: { comments?: unknown[]; cache?: CacheApi } = {},
): { deps: ActionDeps; rec: Recorder } {
  const rec: Recorder = {
    failed: [],
    warnings: [],
    infos: [],
    outputs: {},
    summaries: [],
    uploads: [],
    artifactNames: [],
    requests: [],
  };
  return {
    rec,
    deps: {
      env: {
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_SHA: 'abc123',
        GITHUB_JOB: 'test',
        GITHUB_API_URL: 'https://api.example',
        'INPUT_GITHUB-TOKEN': 'ghs_token',
        ...env,
      },
      baseDir,
      core: {
        info: (m) => rec.infos.push(m),
        warning: (m) => rec.warnings.push(m),
        setFailed: (m) => rec.failed.push(m),
        setOutput: (k, v) => {
          rec.outputs[k] = v;
        },
        writeSummary: async (html) => {
          rec.summaries.push(html);
        },
      },
      cache: opts.cache ?? noCache,
      uploadArtifact: async (name, files) => {
        rec.artifactNames.push(name);
        rec.uploads.push(files);
      },
      glob: async (patterns, cwd) => {
        // The production entry point sets cwd before expanding patterns. Use
        // absolute patterns here because Vitest workers cannot change cwd.
        const absolute = patterns.map((pattern) => {
          const prefix = /^!*/.exec(pattern)![0];
          return prefix + path.resolve(cwd, pattern.slice(prefix.length));
        });
        return (await create(absolute.join('\n'), { matchDirectories: false })).glob();
      },
      fetchImpl: fakeFetch(rec, opts.comments),
      chdir: () => {},
      now: () => new Date('2026-01-01T00:00:00Z'),
    },
  };
}

function prEvent(dir: string, number = 5): string {
  const file = path.join(dir, 'event.json');
  writeFileSync(file, JSON.stringify({ pull_request: { number } }), 'utf8');
  return file;
}

describe('inputFromEnv', () => {
  it('mirrors @actions/core getInput (INPUT_<NAME>, trimmed)', () => {
    expect(inputFromEnv({ 'INPUT_HISTORY-KEY': '  x ' }, 'history-key')).toBe('x');
    expect(inputFromEnv({}, 'comment')).toBe('');
  });
});

describe('runAction (QA ACT-14)', () => {
  it('finds nested reports from bare config includes and honors Toolkit exclusions', async () => {
    const ws = workspace();
    mkdirSync(path.join(ws, 'nested'));
    writeFileSync(path.join(ws, 'nested', 'junit-results.xml'), junit('pass'));
    writeFileSync(path.join(ws, 'nested', 'junit-excluded.xml'), junit('fail'));
    writeFileSync(
      path.join(ws, 'flakefinder.config.json'),
      JSON.stringify({ reports: ['junit-*.xml', '!nested/junit-excluded.xml'] }),
    );
    const { deps: d, rec } = deps(ws, {});

    await runAction(d);

    expect(rec.failed).toEqual([]);
    expect(rec.outputs['failing-count']).toBe(0);
    expect(
      JSON.parse(readFileSync(String(rec.outputs['report-json']), 'utf8')).verdicts,
    ).toHaveLength(2);
  });

  it('rejects overlapping scopes before saving any report in the batch', async () => {
    const ws = workspace();
    writeFileSync(path.join(ws, 'a.xml'), junit('pass'));
    writeFileSync(path.join(ws, 'b-overlap.xml'), junit('fail'));
    writeFileSync(
      path.join(ws, 'flakefinder.config.json'),
      JSON.stringify({
        reports: ['*.xml'],
        reportScopes: { 'b*.xml': 'one', '*overlap.xml': 'two' },
      }),
    );
    const { deps: d, rec } = deps(ws, { 'INPUT_FAIL-ON-NEW-FLAKES': 'true' });

    await runAction(d);

    expect(rec.failed).toEqual([expect.stringContaining('reportScopes overlap')]);
    expect(existsSync(path.join(ws, '.flakefinder'))).toBe(false);
    expect(rec.outputs).toEqual({});
  });

  it('still gates a new flake after an interrupted baseline write', async () => {
    const ws = workspace();
    const report = path.join(ws, 'junit.xml');
    const env = { INPUT_REPORTS: 'junit.xml', 'INPUT_FAIL-ON-NEW-FLAKES': 'true' };
    writeFileSync(report, junit('pass'));
    await runAction(deps(ws, { ...env, GITHUB_RUN_ID: '10' }).deps);
    writeFileSync(report, junit('fail'));
    const first = deps(ws, { ...env, GITHUB_RUN_ID: '11', GITHUB_RUN_ATTEMPT: '1' });
    const rename = atomicRename.renameOverSync;
    const write = vi
      .spyOn(atomicRename, 'renameOverSync')
      .mockImplementation((from, to, options) => {
        if (path.basename(to) === 'action-baseline.json')
          throw new Error('interrupted baseline write');
        rename(from, to, options);
      });
    try {
      await expect(runAction(first.deps)).rejects.toThrow('interrupted baseline write');
    } finally {
      write.mockRestore();
    }

    writeFileSync(report, junit('pass'));
    const interleaved = deps(ws, { ...env, GITHUB_RUN_ID: '12' });
    await runAction(interleaved.deps);
    expect(interleaved.rec.outputs['new-flaky-count']).toBe(0);

    writeFileSync(report, junit('fail'));
    const retry = deps(ws, { ...env, GITHUB_RUN_ID: '11', GITHUB_RUN_ATTEMPT: '2' });
    await runAction(retry.deps);

    expect(retry.rec.outputs['new-flaky-count']).toBe(1);
    expect(retry.rec.failed).toEqual([expect.stringContaining('1 NEW flaky test(s)')]);
  });

  it('recovers an interrupted snapshot before another workflow can claim the flake', async () => {
    const ws = workspace();
    const report = path.join(ws, 'junit.xml');
    const env = { INPUT_REPORTS: 'junit.xml', 'INPUT_FAIL-ON-NEW-FLAKES': 'true' };
    const invoke = async (id: string, attempt = '1') => {
      const { deps: d, rec } = deps(ws, { ...env, GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt });
      await runAction(d);
      return rec;
    };
    writeFileSync(report, junit('pass'));
    await invoke('10');
    writeFileSync(report, junit('fail'));
    const rename = atomicRename.renameOverSync;
    const write = vi
      .spyOn(atomicRename, 'renameOverSync')
      .mockImplementation((from, to, options) => {
        if (path.basename(to) === 'verdicts-snapshot.json') throw new Error('interrupted snapshot');
        rename(from, to, options);
      });
    try {
      await expect(invoke('11')).rejects.toThrow('interrupted snapshot');
    } finally {
      write.mockRestore();
    }

    writeFileSync(report, junit('pass'));
    expect((await invoke('12')).outputs['new-flaky-count']).toBe(0);
    writeFileSync(report, junit('fail'));
    const retry = await invoke('11', '2');
    expect(retry.outputs['new-flaky-count']).toBe(1);
    expect(retry.failed).toEqual([expect.stringContaining('1 NEW flaky test(s)')]);
  });

  it('uses the original baseline when a different run finishes before the retry', async () => {
    const ws = workspace();
    const report = path.join(ws, 'junit.xml');
    const env = { INPUT_REPORTS: 'junit.xml', 'INPUT_FAIL-ON-NEW-FLAKES': 'true' };
    const invoke = async (runId: string, attempt = '1') => {
      const { deps: d, rec } = deps(ws, {
        ...env,
        GITHUB_RUN_ID: runId,
        GITHUB_RUN_ATTEMPT: attempt,
      });
      await runAction(d);
      return rec;
    };

    writeFileSync(report, junit('pass'));
    expect((await invoke('10')).failed).toEqual([]);
    writeFileSync(report, junit('fail'));
    expect((await invoke('11')).outputs['new-flaky-count']).toBe(1);
    expect((await invoke('12')).outputs['new-flaky-count']).toBe(0);
    const retry = await invoke('11', '2');
    expect(retry.outputs['new-flaky-count']).toBe(1);
    expect(retry.failed).toEqual([expect.stringContaining('1 NEW flaky test(s)')]);
  });

  it('push event: ingests, sets outputs, writes report + summary + dashboard, no comment', async () => {
    const ws = workspace();
    writeFileSync(path.join(ws, 'junit.xml'), junit('pass'), 'utf8');
    const cacheCalls: string[] = [];
    const cache: CacheApi = {
      isFeatureAvailable: () => true,
      restoreCache: async (_p, key, restore) => {
        cacheCalls.push(`restore ${key} ${restore?.join(',')}`);
        return undefined;
      },
      saveCache: async (_p, key) => {
        cacheCalls.push(`save ${key}`);
        return 1;
      },
    };
    const { deps: d, rec } = deps(
      ws,
      { INPUT_REPORTS: 'junit.xml', GITHUB_RUN_ID: '1', GITHUB_REF: 'refs/heads/main' },
      { cache },
    );
    await runAction(d);
    expect(rec.failed).toEqual([]);
    expect(rec.outputs).toMatchObject({
      'flaky-count': 0,
      'new-flaky-count': 0,
      'failing-count': 0,
    });
    const reportJson = String(rec.outputs['report-json']);
    expect(reportJson).toBe(path.join(ws, 'flakefinder-report.json'));
    expect(JSON.parse(readFileSync(reportJson, 'utf8')).verdicts).toHaveLength(2);
    expect(rec.summaries[0]).toContain('No flaky tests detected');
    expect(rec.uploads).toEqual([[path.join(ws, 'flakefinder-dashboard.html')]]);
    expect(existsSync(snapshotPath(path.join(ws, '.flakefinder')))).toBe(true);
    expect(rec.requests).toEqual([]); // not a PR: no API calls
    expect(cacheCalls[0]).toMatch(/^restore flakefinder-history-[0-9a-f]{8}-abc123-1-1 /);
    expect(cacheCalls[2]).toMatch(/^save flakefinder-history-[0-9a-f]{8}-abc123-1-1$/);
  });

  it('PR event: creates the PR comment when none exists', async () => {
    const ws = workspace();
    writeFileSync(path.join(ws, 'junit.xml'), junit('fail'), 'utf8');
    const { deps: d, rec } = deps(ws, {
      INPUT_REPORTS: 'junit.xml',
      GITHUB_RUN_ID: '2',
      GITHUB_EVENT_PATH: prEvent(ws),
    });
    await runAction(d);
    expect(rec.failed).toEqual([]);
    const post = rec.requests.find((r) => r.method === 'POST');
    expect(post?.url).toBe('https://api.example/repos/o/r/issues/5/comments');
    const body = JSON.parse(post?.body ?? '{}').body as string;
    expect(body).toContain(PR_COMMENT_MARKER);
    expect(body).toContain('flakefinder-dashboard'); // the upload happened
    expect(rec.infos).toContain('PR comment: created');
  });

  it('PR event: updates our existing marker comment in place', async () => {
    const ws = workspace();
    writeFileSync(path.join(ws, 'junit.xml'), junit('pass'), 'utf8');
    const { deps: d, rec } = deps(
      ws,
      { INPUT_REPORTS: 'junit.xml', GITHUB_RUN_ID: '3', GITHUB_EVENT_PATH: prEvent(ws) },
      { comments: [{ id: 42, body: `${PR_COMMENT_MARKER}\nold`, user: { type: 'Bot' } }] },
    );
    await runAction(d);
    expect(rec.requests.filter((r) => r.method === 'POST')).toEqual([]);
    const patch = rec.requests.find((r) => r.method === 'PATCH');
    expect(patch?.url).toBe('https://api.example/repos/o/r/issues/comments/42');
    expect(rec.infos).toContain('PR comment: updated');
  });

  it('keeps other shards PR comments when publishing and updating its results', async () => {
    const ws = workspace();
    writeFileSync(path.join(ws, 'junit.xml'), junit('pass'));
    const env = {
      INPUT_REPORTS: 'junit.xml',
      GITHUB_EVENT_PATH: prEvent(ws),
      'INPUT_HISTORY-KEY': 'linux',
    };
    const first = deps(ws, env);
    await runAction(first.deps);
    const linux = JSON.parse(first.rec.requests.find((r) => r.method === 'POST')!.body!).body;
    const saved = [{ id: 42, body: linux, user: { type: 'Bot' } }];
    const windows = deps(ws, { ...env, 'INPUT_HISTORY-KEY': 'windows' }, { comments: saved });
    await runAction(windows.deps);
    expect(windows.rec.requests.some((r) => r.method === 'POST')).toBe(true);
    expect(windows.rec.requests.some((r) => r.method === 'PATCH')).toBe(false);
    const rerun = deps(ws, env, { comments: saved });
    await runAction(rerun.deps);
    expect(rerun.rec.requests.find((r) => r.method === 'PATCH')?.url).toMatch(/comments\/42$/);
  });

  it('comment: false skips the API entirely on a PR', async () => {
    const ws = workspace();
    writeFileSync(path.join(ws, 'junit.xml'), junit('pass'), 'utf8');
    const { deps: d, rec } = deps(ws, {
      INPUT_REPORTS: 'junit.xml',
      INPUT_COMMENT: 'false',
      GITHUB_EVENT_PATH: prEvent(ws),
    });
    await runAction(d);
    expect(rec.requests).toEqual([]);
  });

  it('an unparsable report on a first run warns and completes (no crash, no failure)', async () => {
    const ws = workspace();
    writeFileSync(path.join(ws, 'junit.xml'), 'this is not a test report', 'utf8');
    const { deps: d, rec } = deps(ws, { INPUT_REPORTS: 'junit.xml', GITHUB_RUN_ID: '4' });
    await runAction(d);
    expect(rec.failed).toEqual([]);
    expect(rec.warnings.some((w) => w.includes('unrecognized report format'))).toBe(true);
    expect(rec.outputs).toMatchObject({ 'flaky-count': 0, 'new-flaky-count': 0 });
    expect(existsSync(snapshotPath(path.join(ws, '.flakefinder')))).toBe(true);
  });

  it('no matching report and no history fails with a hint', async () => {
    const ws = workspace();
    const { deps: d, rec } = deps(ws, { INPUT_REPORTS: 'missing.xml' });
    await runAction(d);
    expect(rec.failed[0]).toContain('no files matched missing.xml');
    expect(rec.outputs).toEqual({});
  });

  it.each(['missing.xml', 'empty.xml', 'bad.xml'])(
    'requires usable current evidence when gating: %s',
    async (report) => {
      const ws = workspace();
      writeFileSync(path.join(ws, 'good.xml'), junit('pass'));
      await runAction(deps(ws, { INPUT_REPORTS: 'good.xml', GITHUB_RUN_ID: '1' }).deps);
      writeFileSync(path.join(ws, 'empty.xml'), '<testsuites></testsuites>');
      writeFileSync(path.join(ws, 'bad.xml'), 'unrecognized');
      const { deps: d, rec } = deps(ws, {
        INPUT_REPORTS: report,
        GITHUB_RUN_ID: '2',
        'INPUT_FAIL-ON-NEW-FLAKES': 'true',
      });
      await runAction(d);
      expect(rec.failed).toHaveLength(1);
      expect(rec.outputs).toEqual({});
      expect(rec.uploads).toEqual([]);
      expect(
        JSON.parse(readFileSync(path.join(ws, '.flakefinder', 'action-baseline.json'), 'utf8'))
          .runId,
      ).toBe('1');
    },
  );

  it('uploads independent dashboard artifacts across shards and reruns', async () => {
    const ws = workspace();
    writeFileSync(path.join(ws, 'good.xml'), junit('pass'));
    const names = [];
    for (const [shard, attempt] of [
      ['one', '1'],
      ['two', '1'],
      ['one', '2'],
    ]) {
      const { deps: d, rec } = deps(ws, {
        INPUT_REPORTS: 'good.xml',
        'INPUT_HISTORY-KEY': shard,
        GITHUB_RUN_ATTEMPT: attempt,
      });
      await runAction(d);
      names.push(...rec.artifactNames);
    }
    expect(names).toHaveLength(3);
    expect(new Set(names).size).toBe(3);
  });

  it.each(['history-key', 'working-directory'])(
    'keeps local history and baselines separate by %s when the cache misses',
    async (scope) => {
      const ws = workspace();
      writeFileSync(path.join(ws, 'flakefinder.config.json'), '{"storeDir": ".shared"}');
      const cache: CacheApi = {
        isFeatureAvailable: () => true,
        restoreCache: async () => undefined,
        saveCache: async () => 1,
      };
      const run = async (stream: string, status: 'pass' | 'fail', runId = '1') => {
        const dir = scope === 'working-directory' ? path.join(ws, stream) : ws;
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'junit.xml'), junit(status));
        const { deps: d, rec } = deps(
          ws,
          {
            INPUT_REPORTS: 'junit.xml',
            [`INPUT_${scope.toUpperCase()}`]: stream,
            'INPUT_FAIL-ON-NEW-FLAKES': 'true',
            GITHUB_RUN_ID: runId,
          },
          { cache },
        );
        await runAction(d);
        return rec;
      };

      const first = await run('first', 'fail');
      expect(first.failed).toEqual([]);
      const firstReport = String(first.outputs['report-json']);
      const firstDashboard = first.uploads[0]![0]!;
      const second = await run('second', 'pass');
      expect(second.failed).toEqual([]);
      expect(second.outputs['new-flaky-count']).toBe(0);
      expect(second.infos).not.toContain(
        're-run detected: comparing against the baseline of this run’s first attempt',
      );
      const secondReport = String(second.outputs['report-json']);
      const secondDashboard = second.uploads[0]![0]!;
      expect(firstReport).not.toBe(secondReport);
      expect(firstDashboard).not.toBe(secondDashboard);
      expect(JSON.parse(readFileSync(firstReport, 'utf8')).verdicts).toContainEqual(
        expect.objectContaining({ name: 'wobbly', lastStatus: 'fail' }),
      );
      expect(JSON.parse(readFileSync(secondReport, 'utf8')).verdicts).toContainEqual(
        expect.objectContaining({ name: 'wobbly', lastStatus: 'pass' }),
      );
      expect(readFileSync(firstDashboard, 'utf8')).toContain('"lastStatus":"fail"');
      expect(readFileSync(secondDashboard, 'utf8')).not.toContain('"lastStatus":"fail"');
      const firstAgain = await run('first', 'pass', '2');
      expect(firstAgain.failed).toHaveLength(1);
      expect(firstAgain.outputs['new-flaky-count']).toBe(1);
    },
  );

  it('invalid inputs fail before any side effect', async () => {
    const ws = workspace();
    const { deps: d, rec } = deps(ws, { INPUT_COMMENT: 'yes', INPUT_REPORTS: 'junit.xml' });
    await runAction(d);
    expect(rec.failed[0]).toContain('comment: expected true or false');
    expect(existsSync(path.join(ws, '.flakefinder'))).toBe(false);
  });

  it('fail-on-new-flakes fails the job when a NEW flake appears, naming it', async () => {
    const ws = workspace();
    const env = { INPUT_REPORTS: 'junit.xml', 'INPUT_FAIL-ON-NEW-FLAKES': 'true' };
    // run 1: all green → baseline without flakes
    writeFileSync(path.join(ws, 'junit.xml'), junit('pass'), 'utf8');
    const first = deps(ws, { ...env, GITHUB_RUN_ID: '10' });
    await runAction(first.deps);
    expect(first.rec.failed).toEqual([]);
    // run 2, same commit: `wobbly` now fails → same-sha flip = confirmed flake, new
    writeFileSync(path.join(ws, 'junit.xml'), junit('fail'), 'utf8');
    const second = deps(ws, { ...env, GITHUB_RUN_ID: '11' });
    await runAction(second.deps);
    expect(second.rec.outputs['new-flaky-count']).toBe(1);
    expect(second.rec.failed).toHaveLength(1);
    expect(second.rec.failed[0]).toContain('1 NEW flaky test(s)');
    expect(second.rec.failed[0]).toContain('wobbly');
  });

  it('reports current flakes without failing the gate on a scoring change or its retry', async () => {
    const ws = workspace();
    const storeDir = path.join(ws, '.flakefinder');
    mkdirSync(storeDir);
    writeFileSync(
      snapshotPath(storeDir),
      JSON.stringify([
        { testId: 'old', classification: 'passing', flakeScore: 0, scoringVersion: 2 },
      ]),
    );
    writeFileSync(
      path.join(ws, 'junit.xml'),
      junit('pass').replace('</testcase>', '<flakyFailure/></testcase>'),
    );
    for (const attempt of ['1', '2']) {
      const { deps: d, rec } = deps(ws, {
        INPUT_REPORTS: 'junit.xml',
        'INPUT_FAIL-ON-NEW-FLAKES': 'true',
        GITHUB_RUN_ID: '30',
        GITHUB_RUN_ATTEMPT: attempt,
      });
      await runAction(d);
      expect(rec.failed).toEqual([]);
      expect(rec.outputs).toMatchObject({ 'flaky-count': 1, 'new-flaky-count': 0 });
      expect(rec.warnings).toContainEqual(expect.stringContaining('scoring version changed'));
    }
  });

  it.each([
    { skip: undefined, hasBaseline: false, shouldFail: true },
    { skip: 'true', hasBaseline: false, shouldFail: false },
    { skip: 'true', hasBaseline: true, shouldFail: true },
  ])(
    'enforces the new-flakes gate with skip=$skip and baseline=$hasBaseline',
    async ({ skip, hasBaseline, shouldFail }) => {
      const ws = workspace();
      const reports = junit('pass').replace('</testcase>', '<flakyFailure/></testcase>');
      writeFileSync(path.join(ws, 'junit.xml'), reports, 'utf8');
      if (hasBaseline) {
        const storeDir = path.join(ws, '.flakefinder');
        mkdirSync(storeDir);
        writeFileSync(snapshotPath(storeDir), '[]', 'utf8');
      }
      const { deps: d, rec } = deps(ws, {
        INPUT_REPORTS: 'junit.xml',
        'INPUT_FAIL-ON-NEW-FLAKES': 'true',
        'INPUT_SKIP-NEW-FLAKES-GATE-ON-MISSING-BASELINE': skip,
        GITHUB_RUN_ID: '30',
      });
      await runAction(d);
      expect(rec.outputs).toMatchObject({ 'flaky-count': 1, 'new-flaky-count': 1 });
      expect(existsSync(path.join(ws, '.flakefinder', 'history.jsonl'))).toBe(true);
      expect(existsSync(String(rec.outputs['report-json']))).toBe(true);
      expect(rec.summaries).toHaveLength(1);
      expect(rec.failed).toHaveLength(shouldFail ? 1 : 0);
      const skipWarning = rec.warnings.find((m) => m.includes('skipping fail-on-new-flakes'));
      expect(Boolean(skipWarning)).toBe(!shouldFail);
    },
  );

  it('still rejects missing reports when the new-flakes gate can skip a missing baseline', async () => {
    const { deps: d, rec } = deps(workspace(), {
      INPUT_REPORTS: 'junit.xml',
      'INPUT_FAIL-ON-NEW-FLAKES': 'true',
      'INPUT_SKIP-NEW-FLAKES-GATE-ON-MISSING-BASELINE': 'true',
    });
    await runAction(d);
    expect(rec.failed[0]).toContain('no files matched');
    expect(rec.warnings.join('\n')).not.toContain('skipping fail-on-new-flakes');
  });

  it('without fail-on-new-flakes a new flake is reported but does not fail', async () => {
    const ws = workspace();
    writeFileSync(path.join(ws, 'junit.xml'), junit('pass'), 'utf8');
    await runAction(deps(ws, { INPUT_REPORTS: 'junit.xml', GITHUB_RUN_ID: '20' }).deps);
    writeFileSync(path.join(ws, 'junit.xml'), junit('fail'), 'utf8');
    const second = deps(ws, { INPUT_REPORTS: 'junit.xml', GITHUB_RUN_ID: '21' });
    await runAction(second.deps);
    expect(second.rec.outputs['new-flaky-count']).toBe(1);
    expect(second.rec.failed).toEqual([]);
  });
});
