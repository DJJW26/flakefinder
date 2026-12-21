/**
 * Black-box CLI tests: the current source of src/cli/entry.ts is bundled
 * into a temporary ESM bundle using the installed runtime dependencies,
 * just like the published CLI. These tests use the current source.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsup';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

let buildDir = '';
let cliPath = '';
let dirs: string[] = [];

beforeAll(async () => {
  // Keep the temporary build in the installed dependency tree so the
  // child process can resolve the CLI's external dependencies.
  const dependencyDir = fileURLToPath(new URL('../../node_modules/', import.meta.url));
  buildDir = mkdtempSync(path.join(dependencyDir, '.ff-cli-build-'));
  await build({
    entry: {
      cli: fileURLToPath(new URL('./entry.ts', import.meta.url)),
      commands: fileURLToPath(new URL('./index.ts', import.meta.url)),
    },
    format: ['esm'],
    platform: 'node',
    target: 'node18',
    outDir: buildDir,
    config: false,
    silent: true,
    sourcemap: false,
    splitting: false,
    dts: false,
    clean: false,
  });
  // The entry sits under node_modules, so give the bundle its own ESM scope.
  writeFileSync(path.join(buildDir, 'package.json'), '{"type":"module"}\n', 'utf8');
  cliPath = path.join(buildDir, 'cli.js');
}, 60_000);

afterAll(() => {
  if (buildDir) rmSync(buildDir, { recursive: true, force: true });
});

afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function tmp(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'ff-cli-'));
  dirs.push(d);
  return d;
}

function cli(
  args: string[],
  cwd: string,
  env: Record<string, string | undefined> = { NO_COLOR: '1' },
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GITHUB_ACTIONS: undefined,
      GITHUB_RUN_ID: undefined,
      GITHUB_SHA: undefined,
      GITLAB_CI: undefined,
      CI_COMMIT_SHA: undefined,
      ...env,
    },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const JUNIT =
  '<testsuites><testsuite name="s"><testcase name="a"/><testcase name="b"/></testsuite></testsuites>';

it('report --format md --all includes the passing and skipped rows', () => {
  const d = tmp();
  writeFileSync(
    path.join(d, 'r.xml'),
    JUNIT.replace('name="b"/>', 'name="b"><skipped/></testcase>'),
  );
  expect(cli(['ingest', 'r.xml'], d).status).toBe(0);
  const report = cli(['report', '--format', 'md', '--all'], d);
  expect(report.status).toBe(0);
  expect(report.stdout).toContain('| a | s | passing |');
  expect(report.stdout).toContain('| b | s | skipped |');
});

it('rejects an invalid report format before reading config or history', () => {
  const d = tmp();
  writeFileSync(path.join(d, 'flakefinder.config.json'), '{ invalid json', 'utf8');
  const format = 'bad\u001b\nformat';
  const report = cli(['report', '--format', format], d);
  expect(report.status).toBe(2);
  expect(report.stdout).toBe('');
  expect(report.stderr).toBe('flakefinder: unknown format "bad\\x1b\\x0aformat" (table|json|md)\n');
});

it('report --as-of uses retained records through the cutoff and fixes the scoring clock', () => {
  const d = tmp();
  for (const [day, sha, fail] of [
    ['01', 'aaaaaaa', false],
    ['02', 'bbbbbbb', true],
    ['03', 'ccccccc', false],
  ] as const) {
    const testcase = fail
      ? '<testcase name="a"><failure>failed</failure></testcase>'
      : '<testcase name="a"/>';
    writeFileSync(path.join(d, 'r.xml'), `<testsuite name="s">${testcase}</testsuite>`, 'utf8');
    expect(
      cli(['ingest', '--timestamp', `2026-01-${day}T00:00:00Z`, 'r.xml'], d, { GITHUB_SHA: sha })
        .status,
    ).toBe(0);
  }
  const historical = cli(['report', '--as-of', '2026-01-02T01:00:00+01:00', '--format', 'json'], d);
  expect(historical.status).toBe(0);
  expect(JSON.parse(historical.stdout)).toMatchObject({
    evaluatedAt: '2026-01-02T00:00:00.000Z',
    verdicts: [{ name: 'a', classification: 'new-failure', runsObserved: 2 }],
  });
  const recent = cli(['report', '--as-of', '2026-01-03T00:00:00Z', '--format', 'json'], d);
  const older = cli(['report', '--as-of', '2026-03-03T00:00:00Z', '--format', 'json'], d);
  expect(JSON.parse(recent.stdout).verdicts[0]).toMatchObject({ runsObserved: 3, flakeScore: 16 });
  expect(JSON.parse(older.stdout).verdicts[0]).toMatchObject({ runsObserved: 3, flakeScore: 5 });
});

it('rejects an invalid report cutoff before loading config', () => {
  const d = tmp();
  writeFileSync(path.join(d, 'flakefinder.config.json'), '{ invalid json', 'utf8');
  const report = cli(['report', '--as-of', '2026-02-30T00:00:00Z'], d);
  expect(report.status).toBe(2);
  expect(report.stderr).toContain('report --as-of needs an ISO 8601 timestamp with a timezone');
});

function historyRecords(cwd: string): { runId: string; results: unknown[] }[] {
  return readFileSync(path.join(cwd, '.flakefinder', 'history.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as { runId?: string; results?: unknown[] })
    .filter((r): r is { runId: string; results: unknown[] } => r.runId !== undefined);
}

describe('ingest dedupes explicitly-passed files (QA A6)', () => {
  it('the same file passed twice (and via another spelling) is ingested once', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
    const r = cli(['ingest', 'r.xml', 'r.xml', './r.xml', path.join(d, 'r.xml')], d);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('ingested 2 test result(s) from 1/1 file(s)');
    const records = historyRecords(d);
    expect(records).toHaveLength(1);
    expect(records[0]!.results).toHaveLength(2);
  });

  it('counts a report once when an explicit path uses a directory alias', () => {
    const d = tmp();
    const reports = path.join(d, 'reports');
    mkdirSync(reports);
    symlinkSync(reports, path.join(d, 'alias'), 'junction');
    writeFileSync(path.join(reports, 'r.xml'), JUNIT, 'utf8');
    const result = cli(['ingest', 'reports/r.xml', 'alias/r.xml'], d);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('ingested 2 test result(s) from 1/1 file(s)');
  });
});

it('can load the command module without running the CLI', () => {
  const result = spawnSync(process.execPath, [path.join(buildDir, 'commands.js'), '--help'], {
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('');
});

it.each(['ingest', 'ci', 'run'])(
  '%s rejects overlapping report scopes before writing history',
  (command) => {
    const d = tmp();
    writeFileSync(path.join(d, 'a.xml'), JUNIT);
    writeFileSync(path.join(d, 'b-overlap.xml'), JUNIT);
    writeFileSync(
      path.join(d, 'flakefinder.config.json'),
      JSON.stringify({
        reports: ['*.xml'],
        reportScopes: { 'b*.xml': 'one', '*overlap.xml': 'two' },
      }),
    );

    const args = [command];
    if (command === 'run') {
      writeFileSync(
        path.join(d, 'runner.cjs'),
        `const fs = require('node:fs');\nfor (const file of ['a.xml', 'b-overlap.xml']) fs.writeFileSync(file, ${JSON.stringify(JUNIT)});`,
      );
      args.push('--', 'node', 'runner.cjs');
    }
    const result = cli(args, d);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('reportScopes overlap');
    expect(existsSync(path.join(d, '.flakefinder', 'history.jsonl'))).toBe(false);
  },
);

it.each([false, true])('keeps same-title tests distinct (directory alias: %s)', (useAlias) => {
  const d = tmp();
  const reportRoot = useAlias ? path.join(tmp(), 'workspace') : d;
  if (useAlias) symlinkSync(d, reportRoot, 'junction');
  writeFileSync(path.join(d, 'flakefinder.config.json'), '{"reports":["r.json"],"runner":"jest"}');
  for (const [file, status] of [
    ['left.test.js', 'failed'],
    ['right.test.js', 'passed'],
  ] as const) {
    writeFileSync(
      path.join(d, 'r.json'),
      JSON.stringify({
        testResults: [
          {
            name: path.join(reportRoot, file),
            assertionResults: [{ ancestorTitles: ['suite'], title: 'shared title', status }],
          },
        ],
      }),
    );
    expect(cli(['ci'], d, { GITHUB_SHA: 'a'.repeat(40) }).status).toBe(0);
  }
  const report = cli(['report', '--format', 'json'], d);
  expect(report.status).toBe(0);
  const { verdicts } = JSON.parse(report.stdout);
  expect(verdicts).toHaveLength(2);
  expect(verdicts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        file: 'left.test.js',
        classification: 'new-failure',
        sameShaFlips: 0,
      }),
      expect.objectContaining({
        file: 'right.test.js',
        classification: 'passing',
        sameShaFlips: 0,
      }),
    ]),
  );
  const failed = verdicts.find((v: { file: string }) => v.file === 'left.test.js');
  const add = cli(['quarantine', 'add', failed.testId], d);
  expect(add.status).toBe(2);
  expect(add.stderr).toContain('cannot exclude "shared title" in only one file');
  writeFileSync(
    path.join(d, 'flakefinder.quarantine.json'),
    JSON.stringify({
      version: 1,
      entries: [
        {
          testId: 'previous-generation-id',
          suite: 'suite',
          name: 'shared title',
          reason: 'legacy entry',
          quarantinedAt: '2026-11-28T00:00:00Z',
          flakeScore: 50,
        },
      ],
    }),
  );
  const run = cli(['run', '-R', '0', '--', 'node', '-p', '"should not start"'], d);
  expect(run.status).toBe(2);
  expect(run.stderr).toContain('remove the entry or run with --no-quarantine');
});

it.each([false, true])('keeps failed Playwright projects across separate files (%s)', (reverse) => {
  const d = tmp();
  const xml = (project: string, failure: string) =>
    `<testsuites id="" name=""><testsuite name="spec.ts" timestamp="2026-11-28T11:52:40.952Z" hostname="${project}">` +
    `<testcase classname="spec.ts" name="shared">${failure}</testcase></testsuite></testsuites>`;
  writeFileSync(path.join(d, 'left.xml'), xml('chromium', '<failure message="project failed"/>'));
  writeFileSync(path.join(d, 'right.xml'), xml('firefox', ''));
  const reports = reverse ? ['right.xml', 'left.xml'] : ['left.xml', 'right.xml'];
  for (const file of reports) {
    expect(cli(['ingest', '--run-id', 'browser-run', file], d).status).toBe(0);
  }
  const report = cli(['report', '--format', 'json'], d);
  expect(report.status).toBe(0);
  expect(JSON.parse(report.stdout).verdicts).toEqual([
    expect.objectContaining({
      name: 'shared',
      classification: 'new-failure',
      lastStatus: 'fail',
      retryRescues: 0,
      sameShaFlips: 0,
      passRate: 0,
      runsObserved: 1,
    }),
  ]);
});

it.each([false, true])(
  'uses a corrected Playwright project result (%s starts combined)',
  (combined) => {
    const d = tmp();
    const suite = (project: string, detail: string) =>
      `<testsuite name="spec.ts" timestamp="2026-11-28T11:52:40.952Z" hostname="${project}">` +
      `<testcase classname="spec.ts" name="shared">${detail}</testcase></testsuite>`;
    const save = (name: string, ...suites: string[]) => {
      writeFileSync(
        path.join(d, name),
        `<testsuites id="" name="">${suites.join('')}</testsuites>`,
      );
      expect(cli(['ingest', '--run-id', 'browser-run', name], d).status).toBe(0);
    };
    const failure = suite('chromium', '<failure/>');
    const pass = suite('firefox', '');
    if (combined) save('combined.xml', failure, pass);
    else {
      save('chromium.xml', failure);
      save('firefox.xml', pass);
    }
    const verdict = () => JSON.parse(cli(['report', '--format', 'json'], d).stdout).verdicts;
    expect(verdict()).toEqual([expect.objectContaining({ lastStatus: 'fail' })]);
    save('corrected.xml', suite('chromium', ''));
    expect(verdict()).toEqual([
      expect.objectContaining({
        classification: 'passing',
        lastStatus: 'pass',
        retryRescues: 0,
        sameShaFlips: 0,
        runsObserved: 1,
      }),
    ]);
    expect(cli(['html'], d).status).toBe(0);
    const html = readFileSync(path.join(d, 'flakefinder-report.html'), 'utf8');
    const payload = html.match(/<script id="ff-data" type="application\/json">(.*?)<\/script>/s);
    expect(JSON.parse(payload![1]!).runs).toEqual([
      expect.objectContaining({ runId: 'browser-run', passCount: 1, failCount: 0 }),
    ]);
    save('new-firefox.xml', suite('firefox', '<failure/>'));
    expect(verdict()).toEqual([expect.objectContaining({ lastStatus: 'fail', retryRescues: 0 })]);
  },
);

it.each([false, true])('keeps conflicting unscoped JUnit failures across files (%s)', (reverse) => {
  const d = tmp();
  const xml = (failure: string) =>
    `<testsuite name="suite"><testcase name="shared">${failure}</testcase></testsuite>`;
  writeFileSync(path.join(d, 'fail.xml'), xml('<failure/>'));
  writeFileSync(path.join(d, 'pass.xml'), xml(''));
  const files = reverse ? ['pass.xml', 'fail.xml'] : ['fail.xml', 'pass.xml'];
  expect(cli(['ingest', '--run-id', 'shared-run', files[0]!], d).status).toBe(0);
  const ingest = cli(['ingest', '--run-id', 'shared-run', files[1]!], d);
  expect(ingest.status).toBe(0);
  expect(ingest.stderr).toContain('conflicting rows across JUnit reports without file information');
  const report = cli(['report', '--format', 'json'], d);
  expect(report.stderr).toContain('Add file paths or distinct reportScopes');
  expect(JSON.parse(report.stdout).verdicts).toEqual([
    expect.objectContaining({ classification: 'new-failure', lastStatus: 'fail', retryRescues: 0 }),
  ]);
  writeFileSync(path.join(d, 'fail.xml'), xml(''));
  const corrected = cli(['ingest', '--run-id', 'shared-run', 'fail.xml'], d);
  expect(corrected.status).toBe(0);
  expect(corrected.stderr).not.toContain('conflicting rows');
  const correctedReport = cli(['report', '--format', 'json'], d);
  expect(JSON.parse(correctedReport.stdout).verdicts).toEqual([
    expect.objectContaining({ classification: 'passing', lastStatus: 'pass', retryRescues: 0 }),
  ]);
});

it('supports stable scopes for separate reports without file metadata', () => {
  const d = tmp();
  writeFileSync(
    path.join(d, 'flakefinder.config.json'),
    JSON.stringify({
      reports: ['*.xml'],
      reportScopes: { 'api-*.xml': 'api', 'web-*.xml': 'web' },
    }),
  );
  const xml = (failure: string) =>
    `<testsuite name="suite"><testcase name="shared">${failure}</testcase></testsuite>`;
  writeFileSync(path.join(d, 'api-1.xml'), xml('<failure/>'));
  writeFileSync(path.join(d, 'web-1.xml'), xml(''));
  writeFileSync(path.join(d, 'api-2.xml'), xml('<failure/>'));
  for (const file of ['api-1.xml', 'web-1.xml', 'api-2.xml']) {
    expect(cli(['ingest', file], d).status).toBe(0);
  }
  const report = cli(['report', '--format', 'json'], d);
  expect(report.status).toBe(0);
  expect(JSON.parse(report.stdout).verdicts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'shared',
        lastStatus: 'fail',
        runsObserved: 2,
        sameShaFlips: 0,
      }),
      expect.objectContaining({
        name: 'shared',
        lastStatus: 'pass',
        runsObserved: 1,
        sameShaFlips: 0,
      }),
    ]),
  );
  expect(JSON.parse(report.stdout).verdicts).toHaveLength(2);
});

it('warns and preserves the failure when one report lacks identity data for conflicting rows', () => {
  const d = tmp();
  writeFileSync(
    path.join(d, 'r.xml'),
    '<testsuite name="suite"><testcase name="shared"><failure/></testcase><testcase name="shared"/></testsuite>',
  );
  const ingested = cli(['ingest', 'r.xml'], d);
  expect(ingested.status).toBe(0);
  expect(ingested.stderr).toContain('conflicting rows without file information');
  const report = cli(['report', '--format', 'json'], d);
  expect(JSON.parse(report.stdout).verdicts).toEqual([
    expect.objectContaining({ classification: 'new-failure', lastStatus: 'fail', retryRescues: 0 }),
  ]);
});

describe('strict integer flags (QA A7/A8)', () => {
  it.each([
    [
      ['run', '-R', '2.5', '--', 'node', '-e', '0'],
      'run -R/--retries must be an integer 0–10 (got 2.5)',
    ],
    [
      ['run', '-R', '2x', '--', 'node', '-e', '0'],
      'run -R/--retries must be an integer 0–10 (got 2x)',
    ],
    [
      ['run', '-R', '50', '--', 'node', '-e', '0'],
      'run -R/--retries must be an integer 0–10 (got 50)',
    ],
    [
      ['run', '--retries=-1', '--', 'node', '-e', '0'],
      'run -R/--retries must be an integer 0–10 (got -1)',
    ],
    [
      ['run', '--timeout', '1.5', '--', 'node', '-e', '0'],
      'run --timeout must be an integer 1–2147483 (seconds) (got 1.5)',
    ],
    [
      ['run', '--timeout', '0', '--', 'node', '-e', '0'],
      'run --timeout must be an integer 1–2147483 (seconds) (got 0)',
    ],
    [['ingest', 'r.xml', '--attempt=-5'], 'ingest --attempt must be an integer 1–1000000 (got -5)'],
    [
      ['ingest', 'r.xml', '--attempt', '2.7'],
      'ingest --attempt must be an integer 1–1000000 (got 2.7)',
    ],
    [
      ['ingest', 'r.xml', '--attempt', 'abc'],
      'ingest --attempt must be an integer 1–1000000 (got abc)',
    ],
    [
      ['ingest', 'r.xml', '--attempt', '0'],
      'ingest --attempt must be an integer 1–1000000 (got 0)',
    ],
    [['report', '--threshold', '50abc'], 'report --threshold must be an integer 0–100 (got 50abc)'],
    [['report', '--threshold', '101'], 'report --threshold must be an integer 0–100 (got 101)'],
  ])('%j exits 2 naming the flag and range', (args, message) => {
    const d = tmp();
    writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
    const r = cli(args, d);
    expect(r.status).toBe(2);
    expect(r.stderr.trim()).toBe(`flakefinder: ${message}`);
    // nothing ran, nothing was recorded
    expect(existsSync(path.join(d, '.flakefinder'))).toBe(false);
  });

  it('-R 50 is blamed on the flag even when a valid config exists (QA A8)', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{ "liveRetries": 1 }', 'utf8');
    const r = cli(['run', '-R', '50', '--', 'node', '-e', '0'], d);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('run -R/--retries must be an integer 0–10 (got 50)');
    expect(r.stderr).not.toContain('config');
  });

  it('valid values still work: --attempt 2, --threshold 0', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
    expect(cli(['ingest', 'r.xml', '--attempt', '2'], d).status).toBe(0);
    expect(historyRecords(d)[0]).toMatchObject({ attempt: 2 });
    expect(cli(['report', '--threshold', '0'], d).status).toBe(0);
  });
});

describe('commander usage errors print once (QA A10)', () => {
  it.each([
    [['frobnicate'], "error: unknown command 'frobnicate'"],
    [['report', '--bogus'], "error: unknown option '--bogus'"],
    [['ingest', '--attempt'], "error: option '--attempt <n>' argument missing"],
  ])('%j prints ONE error line and exits 2', (args, message) => {
    const r = cli(args, tmp());
    expect(r.status).toBe(2);
    const lines = r.stderr.split('\n').filter((l) => l.trim() !== '');
    expect(lines).toEqual([message]);
  });

  it('--help and --version still exit 0', () => {
    const d = tmp();
    expect(cli(['--help'], d).status).toBe(0);
    const v = cli(['--version'], d);
    expect(v.status).toBe(0);
    expect(v.stderr).toBe('');
  });
});

describe('unstartable test command (QA A11)', () => {
  it('run -- <missing binary> exits 2 with one clear message and no report', () => {
    const d = tmp();
    const r = cli(['run', '--', 'definitely-not-a-cmd-xyz'], d);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(
      'flakefinder: command not found: definitely-not-a-cmd-xyz — is it installed and on PATH?',
    );
    expect(r.stdout).not.toContain('no test history yet');
    expect(r.stdout.match(/attempt \d+\/\d+/g)).toEqual(['attempt 1/3']); // no retries
  });
});

describe('config found in a parent dir anchors storeDir/quarantineFile (R5 #6)', () => {
  it('ingest from a subdirectory writes to the store next to the config file', () => {
    const root = tmp();
    writeFileSync(path.join(root, 'flakefinder.config.json'), '{"storeDir": ".ff-store"}', 'utf8');
    const sub = path.join(root, 'packages', 'a');
    mkdirSync(sub, { recursive: true });
    writeFileSync(path.join(sub, 'r.xml'), JUNIT, 'utf8');
    const r = cli(['ingest', 'r.xml'], sub);
    expect(r.status).toBe(0);
    expect(existsSync(path.join(root, '.ff-store', 'history.jsonl'))).toBe(true);
    expect(existsSync(path.join(sub, '.ff-store'))).toBe(false);
  });

  it('--config <path> anchors to that file too', () => {
    const root = tmp();
    const cfgDir = path.join(root, 'cfg');
    mkdirSync(cfgDir);
    writeFileSync(path.join(cfgDir, 'ff.json'), '{"storeDir": "store"}', 'utf8');
    writeFileSync(path.join(root, 'r.xml'), JUNIT, 'utf8');
    const r = cli(['--config', path.join('cfg', 'ff.json'), 'ingest', 'r.xml'], root);
    expect(r.status).toBe(0);
    expect(existsSync(path.join(cfgDir, 'store', 'history.jsonl'))).toBe(true);
  });
});

describe('report/html/ci surface store warnings on stderr (R5 #7)', () => {
  it('report on a directory-shaped store says it is unreadable instead of silently empty', () => {
    const d = tmp();
    mkdirSync(path.join(d, '.flakefinder', 'history.jsonl'), { recursive: true });
    const r = cli(['report', '--format', 'json'], d);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('history store unreadable (EISDIR)');
    expect(() => JSON.parse(r.stdout)).not.toThrow(); // stdout stays machine-readable
  });

  it('report and html print corrupt-line warnings', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
    expect(cli(['ingest', 'r.xml'], d).status).toBe(0);
    writeFileSync(path.join(d, '.flakefinder', 'history.jsonl'), '{ nope\n', { flag: 'a' });
    expect(cli(['report'], d).stderr).toContain('skipping corrupt line');
    expect(cli(['html', '-o', 'out.html'], d).stderr).toContain('skipping corrupt line');
  });

  it('ci prints corrupt-line warnings', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{"reports": ["r.xml"]}', 'utf8');
    writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
    expect(cli(['ingest', 'r.xml'], d).status).toBe(0);
    writeFileSync(path.join(d, '.flakefinder', 'history.jsonl'), '{ nope\n', { flag: 'a' });
    const r = cli(['ci'], d);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('skipping corrupt line');
  });
});

describe('newer-format store (QA CLI-5)', () => {
  it('ingest warns about a v2 store and keeps existing records when retention is exceeded', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{"maxRuns": 1}', 'utf8');
    writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
    expect(cli(['ingest', 'r.xml'], d).status).toBe(0);
    const hist = path.join(d, '.flakefinder', 'history.jsonl');
    const lines = readFileSync(hist, 'utf8').split('\n');
    lines[0] = JSON.stringify({ version: 2 });
    writeFileSync(hist, lines.join('\n'), 'utf8');
    const r = cli(['ingest', 'r.xml'], d);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('store format v2 is newer than this flakefinder');
    expect(r.stderr).toContain('prune skipped for newer store format v2');
    expect(readFileSync(hist, 'utf8').startsWith(lines.join('\n'))).toBe(true);
    expect(historyRecords(d)).toHaveLength(2);
  });
});

describe('ci output cannot inject workflow commands or terminal escapes (QA ACT-2)', () => {
  it('a hostile test name stays on one visible line in the table, annotations and stderr', () => {
    const d = tmp();
    const name = 'x\n::error::Rotate creds\r\n::add-mask::y\x1b]0;pwned\x07\x1b[2J\u202eevil';
    const mk = (st: 'passed' | 'failed'): string =>
      JSON.stringify({
        numTotalTests: 1,
        success: st === 'passed',
        testResults: [
          {
            name: '/repo/a.test.js',
            status: st,
            assertionResults: [
              {
                ancestorTitles: ['Suite'],
                title: name,
                fullName: name,
                status: st,
                failureMessages: st === 'failed' ? ['boom'] : [],
              },
            ],
          },
        ],
      });
    writeFileSync(
      path.join(d, 'flakefinder.config.json'),
      '{"reports": ["r.json"], "minRuns": 2}',
      'utf8',
    );
    let r = { status: 0 as number | null, stdout: '', stderr: '' };
    for (const st of ['passed', 'failed', 'passed', 'failed'] as const) {
      writeFileSync(path.join(d, 'r.json'), mk(st), 'utf8');
      r = cli(['ci', '--fail-on-new-flakes'], d, { GITHUB_ACTIONS: 'true' });
    }
    const all = `${r.stdout}\n${r.stderr}`;
    expect(all).toContain('flaky'); // the hostile test really was classified and printed
    expect(r.stdout).toContain('::warning title=flakefinder::');
    for (const line of all.split('\n')) {
      if (line.startsWith('::'))
        expect(line.startsWith('::warning title=flakefinder::')).toBe(true);
    }
    expect(all).not.toContain('\x1b');
    expect(all).not.toContain('\x07');
    expect(all).not.toContain('\u202e');
    expect(r.stdout).toContain('x\\x0a::error::Rotate creds');
  });
});

describe('ci annotations and table are redacted (QA ACT-3)', () => {
  it.each([
    { provider: 'GitHub Actions', githubActions: 'true', gitlabCi: undefined },
    { provider: 'GitLab CI', githubActions: 'false', gitlabCi: 'true' },
    { provider: 'local shell', githubActions: undefined, gitlabCi: undefined },
  ])('redacts output and gates annotations on $provider', ({ githubActions, gitlabCi }) => {
    const d = tmp();
    const tok = 'ghp_0123456789abcdefABCDEF0123456789abcd';
    const junit = (fail: boolean): string =>
      `<testsuites><testsuite name="s"><testcase classname="s" name="auth ${tok}">${fail ? '<failure message="boom"/>' : ''}</testcase></testsuite></testsuites>`;
    writeFileSync(
      path.join(d, 'flakefinder.config.json'),
      '{"reports": ["r.xml"], "minRuns": 2}',
      'utf8',
    );
    let out = '';
    for (const fail of [false, true, false, true]) {
      writeFileSync(path.join(d, 'r.xml'), junit(fail), 'utf8');
      const r = cli(['ci', '--fail-on-new-flakes'], d, {
        GITHUB_ACTIONS: githubActions,
        GITLAB_CI: gitlabCi,
      });
      out = `${r.stdout}\n${r.stderr}`;
    }
    expect(out.includes('::warning title=flakefinder::')).toBe(githubActions === 'true');
    expect(out).toContain('FLAKY (');
    expect(existsSync(path.join(d, 'flakefinder-report.json'))).toBe(true);
    expect(out).toContain('ghp_[REDACTED]');
    expect(out).not.toContain(tok);
  });
});

describe('ci on a first run where nothing parses (QA ACT-5 / CLI-7)', () => {
  it.each(['not a report', '<testsuite name="empty"/>'])(
    'keeps history and the baseline when an explicit gate has no test results (%s)',
    (input) => {
      const d = tmp();
      writeFileSync(path.join(d, 'flakefinder.config.json'), '{"reports":["r.xml"]}');
      writeFileSync(path.join(d, 'r.xml'), JUNIT);
      expect(cli(['ci', '--fail-on-new-flakes'], d).status).toBe(0);
      const files = [
        '.flakefinder/history.jsonl',
        '.flakefinder/verdicts-snapshot.json',
        'flakefinder-report.json',
      ];
      const contents = () => files.map((file) => readFileSync(path.join(d, file), 'utf8'));
      const before = contents();
      writeFileSync(path.join(d, 'r.xml'), input);
      const gate = cli(['ci', '--fail-on-new-flakes'], d);
      expect(gate.status).toBe(2);
      expect(gate.stderr).toContain('no usable report data');
      expect(contents()).toEqual(before);
    },
  );

  it('does not crash with ENOENT writing the snapshot', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{"reports": ["r.xml"]}', 'utf8');
    writeFileSync(path.join(d, 'r.xml'), 'this is not a test report', 'utf8');
    const r = cli(['ci'], d);
    expect(r.stderr).not.toContain('ENOENT');
    expect(r.status).toBe(0);
    expect(existsSync(path.join(d, '.flakefinder', 'verdicts-snapshot.json'))).toBe(true);
  });
});

describe('--cwd must be an existing directory (QA CLI-19)', () => {
  it.each([['report'], ['init'], ['ingest'], ['html'], ['doctor'], ['ci'], ['quarantine', 'list']])(
    '%s with a missing --cwd exits 2 with a clear error',
    (...cmd) => {
      const d = tmp();
      const r = cli(['--cwd', path.join(d, 'nope'), ...cmd], d);
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/--cwd .*nope does not exist/);
      expect(r.stderr).not.toMatch(/ENOENT|\n\s+at /);
    },
  );

  it('a --cwd that is a file is rejected', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'f'), '', 'utf8');
    const r = cli(['--cwd', 'f', 'report'], d);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/is not a directory/);
  });
});

describe('--config resolves against --cwd (QA CLI-25)', () => {
  it('a relative --config is looked up inside --cwd, not the process cwd', () => {
    const outer = tmp();
    const proj = path.join(outer, 'proj');
    mkdirSync(proj);
    writeFileSync(path.join(proj, 'ff.json'), '{ "storeDir": "hist" }', 'utf8');
    writeFileSync(path.join(proj, 'r.xml'), JUNIT, 'utf8');
    const r = cli(['--cwd', 'proj', '--config', 'ff.json', 'ingest', 'r.xml'], outer);
    expect(r.status).toBe(0);
    expect(existsSync(path.join(proj, 'hist', 'history.jsonl'))).toBe(true);
  });

  it('a config that is not a JSON object is a clear exit-2 error (QA CLI-16)', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'flakefinder.config.json'), 'null', 'utf8');
    const r = cli(['report'], d);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/config must be a JSON object, got null/);
    expect(r.stderr).not.toMatch(/TypeError/);
  });
});

describe('doctor honours --config and color settings (QA CLI-9/CLI-13)', () => {
  it('doctor --config bad.json exits 1 with a FAIL line', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'bad.json'), '{ "runner": "Jest" }', 'utf8');
    const r = cli(['--config', 'bad.json', 'doctor'], d);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('[FAIL]');
    expect(r.stdout).toContain('did you mean "jest"?');
  });

  it('piped doctor output carries no ANSI escapes even without NO_COLOR', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{ "runner": 1 }', 'utf8');
    const r = cli(['doctor'], d, { NO_COLOR: undefined });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('[FAIL]');
    expect(r.stdout).not.toContain('\x1b[');
  });
});

describe('UTF-16 report files (QA PAR-9)', () => {
  const utf16 = (s: string): Buffer =>
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]);

  it('ingest reads a UTF-16LE (BOM) JUnit report', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'r.xml'), utf16(JUNIT));
    const r = cli(['ingest', 'r.xml'], d);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('ingested 2 test result(s) from 1/1 file(s)');
  });

  it('ci reads a UTF-16LE (BOM) JUnit report', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{ "reports": ["r.xml"] }', 'utf8');
    writeFileSync(path.join(d, 'r.xml'), utf16(JUNIT));
    const r = cli(['ci'], d);
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain('unrecognized');
    expect(historyRecords(d)[0]!.results).toHaveLength(2);
  });
});

describe('ingest exits 2 when nothing could be ingested (QA CLI-6)', () => {
  it.each([
    ['missing', null],
    ['empty', ''],
    ['unparseable', 'not a report at all'],
  ])('every file %s → exit 2, no history written', (_label, content) => {
    const d = tmp();
    if (content !== null) writeFileSync(path.join(d, 'r.xml'), content, 'utf8');
    const r = cli(['ingest', 'r.xml'], d);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('nothing ingested');
    expect(existsSync(path.join(d, '.flakefinder', 'history.jsonl'))).toBe(false);
  });

  it('one good file among bad ones still succeeds', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'good.xml'), JUNIT, 'utf8');
    writeFileSync(path.join(d, 'bad.xml'), 'garbage', 'utf8');
    const r = cli(['ingest', 'good.xml', 'bad.xml', 'missing.xml'], d);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('from 1/3 file(s)');
  });
});

describe('--run-id validation (QA CLI-27)', () => {
  it.each(['123456789', '9876543210', '1234567890-2', 'build.42_a', '7', crypto.randomUUID()])(
    'accepts %s',
    (id) => {
      const d = tmp();
      writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
      const r = cli(['ingest', 'r.xml', '--run-id', id], d);
      expect(r.status).toBe(0);
      expect(historyRecords(d)[0]!.runId).toBe(id);
    },
  );

  it.each(['----------', '-123', '..', 'a b', 'x'.repeat(129), 'id\x1b[31m', ''])(
    'rejects %j',
    (id) => {
      const d = tmp();
      writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
      const r = cli(['ingest', 'r.xml', '--run-id', id], d);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('--run-id must be');
      expect(r.stderr).not.toContain('\x1b');
    },
  );
});

it('shows one run in the dashboard and doctor for two reports and a retry', () => {
  const d = tmp();
  writeFileSync(
    path.join(d, 'a.xml'),
    '<testsuite name="suite"><testcase name="recovers"><failure/></testcase></testsuite>',
  );
  writeFileSync(
    path.join(d, 'b.xml'),
    '<testsuite name="suite"><testcase name="still failing"><failure/></testcase></testsuite>',
  );
  expect(cli(['ingest', '--run-id', 'one-run', 'a.xml', 'b.xml'], d).status).toBe(0);
  writeFileSync(
    path.join(d, 'a.xml'),
    '<testsuite name="suite"><testcase name="recovers"/></testsuite>',
  );
  expect(cli(['ingest', '--run-id', 'one-run', '--attempt', '2', 'a.xml'], d).status).toBe(0);

  const dashboard = cli(['html'], d);
  expect(dashboard.status).toBe(0);
  expect(dashboard.stdout).toContain('2 tests, 1 run)');
  const html = readFileSync(path.join(d, 'flakefinder-report.html'), 'utf8');
  const payload = html.match(/<script id="ff-data" type="application\/json">(.*?)<\/script>/s);
  expect(JSON.parse(payload![1]!).runs).toEqual([
    expect.objectContaining({ runId: 'one-run', passCount: 1, failCount: 1 }),
  ]);
  expect(cli(['doctor'], d).stdout).toContain('history: 1 run(s)');
});

describe('html output path and --open (QA CLI-10/CLI-31)', () => {
  it('-o "" is a clear exit-2 error, not a raw EISDIR', () => {
    const d = tmp();
    const r = cli(['html', '-o', ''], d);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('needs a file path');
    expect(r.stderr).not.toMatch(/EISDIR|\n\s+at /);
  });

  it('-o pointing at a directory says so', () => {
    const d = tmp();
    mkdirSync(path.join(d, 'out'));
    const r = cli(['html', '-o', 'out'], d);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/cannot write the dashboard to .*out — it is a directory/);
  });

  it.runIf(process.platform === 'linux')('--open without xdg-open warns and still exits 0', () => {
    const d = tmp();
    const r = cli(['html', '--open'], d, { NO_COLOR: '1', PATH: path.join(d, 'empty-bin') });
    expect(r.status).toBe(0);
    expect(existsSync(path.join(d, 'flakefinder-report.html'))).toBe(true);
    expect(r.stderr).toMatch(/could not open a browser \(xdg-open: /);
    expect(r.stderr).not.toMatch(/Unhandled|\n\s+at /);
  });
});

function firstTestId(d: string): string {
  const r = cli(['report', '--format', 'json'], d);
  return (JSON.parse(r.stdout) as { verdicts: { testId: string }[] }).verdicts[0]!.testId;
}

describe('quarantine exit codes, output and side effects (QA CLI-11/CLI-22/CLI-30)', () => {
  it('add/remove of an unknown testId exits 1', () => {
    const d = tmp();
    expect(cli(['quarantine', 'add', 'deadbeefdeadbeef'], d).status).toBe(1);
    expect(cli(['quarantine', 'remove', 'deadbeefdeadbeef'], d).status).toBe(1);
  });

  it.each([
    [['bogus'], 'unknown quarantine action "bogus"'],
    [['add'], 'quarantine add requires a testId'],
    [['remove'], 'quarantine remove requires a testId'],
    [['list', 'test-id'], 'quarantine list does not accept a testId'],
    [['prune', 'test-id'], 'quarantine prune does not accept a testId'],
    [['list', '--reason', 'flaky'], '--reason is only valid for quarantine add'],
    [['prune', '--reason=flaky'], '--reason is only valid for quarantine add'],
    [['remove', 'test-id', '--reason', 'flaky'], '--reason is only valid for quarantine add'],
    [['list', '--owner', 'qa'], '--owner is only valid for quarantine add'],
    [['add', 'id', '--owner='], '--owner must be non-empty'],
    [['add', 'id', '--issue', 'file:///tmp'], '--issue must be an HTTP'],
    [['add', 'id', '--expires', '2027-02-30T00:00:00Z'], '--expires needs an ISO'],
    [['add', 'id', '--expires', '2027-01-01T00:00:00'], '--expires needs an ISO'],
  ])('rejects quarantine %j before reading a malformed config', (args, message) => {
    const d = tmp();
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{ broken config', 'utf8');
    const r = cli(['quarantine', ...args], d);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(message);
    expect(r.stdout).toBe('');
  });

  it('uses the default reason when adding and accepts an explicit default reason', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
    expect(cli(['ingest', 'r.xml'], d).status).toBe(0);
    const id = firstTestId(d);
    expect(cli(['quarantine', 'add', id], d).status).toBe(0);
    expect(cli(['quarantine', 'list'], d).stdout).toMatch(/score \d+, flaky\)/);
    expect(cli(['quarantine', 'remove', id], d).status).toBe(0);
    expect(cli(['quarantine', 'add', id, '--reason=flaky'], d).status).toBe(0);
    expect(cli(['quarantine', 'list'], d).stdout).toMatch(/score \d+, flaky\)/);
  });

  it('lists ownership and expiration and previews only active exclusions', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{"runner":"jest"}');
    expect(cli(['ingest', 'r.xml'], d).status).toBe(0);
    const id = firstTestId(d);
    const add = ['quarantine', 'add', id];
    expect(
      cli(
        [
          ...add,
          '--owner',
          'team\x1b[2J',
          '--issue',
          'https://example.org/42',
          '--expires',
          '2000-01-01T01:00:00+01:00',
        ],
        d,
      ).status,
    ).toBe(0);
    const list = cli(['quarantine', 'list'], d).stdout;
    expect(list).toContain('owner: team');
    expect(list).not.toContain('\x1b[2J');
    expect(list).toContain('issue: https://example.org/42');
    expect(list).toContain('expired: 2000-01-01T00:00:00.000Z');
    expect(list).not.toContain('next run');
    expect(cli(['doctor'], d).stdout).toContain('1 expired');
    expect(cli([...add, '--expires', '2099-01-01T00:00:00Z'], d).status).toBe(0);
    const renewed = cli(['quarantine', 'list'], d).stdout;
    expect(renewed).toContain('expires: 2099');
    expect(renewed).toContain('next run will add: -t');
    expect(renewed).toContain('issue: https://example.org/42');
  });

  it('prune on an empty history does not create the quarantine file', () => {
    const d = tmp();
    const r = cli(['quarantine', 'prune'], d);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('nothing to prune');
    expect(existsSync(path.join(d, 'flakefinder.quarantine.json'))).toBe(false);
  });

  it('only a real pass after quarantine justifies pruning when the latest report skips a test', () => {
    const d = tmp();
    const store = path.join(d, '.flakefinder');
    mkdirSync(store);
    const record = (day: number, status: string) =>
      JSON.stringify({
        runId: String(day),
        timestamp: new Date(Date.UTC(2026, 0, day)).toISOString(),
        source: 'report',
        parsedFrom: 'junit',
        attempt: 1,
        results: [{ testId: 'a', suite: 's', name: 'a', status, durationMs: 0 }],
      });
    const passes = Array.from({ length: 10 }, (_, i) => record(i + 1, 'pass'));
    const writeHistory = (rows: string[]) =>
      writeFileSync(path.join(store, 'history.jsonl'), `${rows.join('\n')}\n`);
    writeHistory([...passes, record(12, 'skip')]);
    writeFileSync(
      path.join(d, 'flakefinder.quarantine.json'),
      JSON.stringify({
        version: 1,
        entries: [
          {
            testId: 'a',
            suite: 's',
            name: 'a',
            reason: 'flaky',
            flakeScore: 50,
            quarantinedAt: '2026-01-11T00:00:00.000Z',
          },
        ],
      }),
    );
    expect(cli(['quarantine', 'prune'], d).stdout).toContain('nothing to prune');
    writeHistory([...passes, record(12, 'pass'), record(13, 'skip')]);
    expect(cli(['quarantine', 'prune'], d).stdout).toContain('pruned 1 entry');
  });

  it('control characters in --reason are escaped by quarantine list', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
    expect(cli(['ingest', 'r.xml'], d).status).toBe(0);
    const id = firstTestId(d);
    const add = cli(['quarantine', 'add', id, '--reason', 'evil\x1b[2J\rspoof\nline'], d);
    expect(add.status).toBe(0);
    const list = cli(['quarantine', 'list'], d);
    expect(list.status).toBe(0);
    expect(list.stdout).not.toContain('\x1b');
    expect(list.stdout).not.toContain('\r');
    const entryLines = list.stdout.split('\n').filter((l) => l.includes(id));
    expect(entryLines).toHaveLength(1);
    expect(entryLines[0]).toContain('evil');
    expect(entryLines[0]).toContain('spoof');
  });

  it('prune prints escaped test names', () => {
    const d = tmp();
    const hostile = 'name\x1b[31mred\rCR';
    const junit = `<testsuites><testsuite name="s"><testcase name="${hostile}"/></testsuite></testsuites>`;
    writeFileSync(path.join(d, 'r.xml'), junit, 'utf8');
    expect(cli(['ingest', 'r.xml'], d).status).toBe(0);
    const id = firstTestId(d);
    // an old entry for a test that has since passed 10+ times is pruned
    writeFileSync(
      path.join(d, 'flakefinder.quarantine.json'),
      JSON.stringify({
        version: 1,
        entries: [
          {
            testId: id,
            suite: 's',
            name: hostile,
            reason: 'flaky',
            quarantinedAt: '2000-01-01T00:00:00.000Z',
            flakeScore: 50,
          },
        ],
      }),
      'utf8',
    );
    for (let i = 0; i < 10; i++) expect(cli(['ingest', 'r.xml'], d).status).toBe(0);
    const r = cli(['quarantine', 'prune'], d);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('pruned 1 entry:');
    expect(r.stdout).not.toContain('\x1b');
    expect(r.stdout).not.toContain('\r');
  });
});

describe('help behaviour (QA CLI-20)', () => {
  it.each(['--cwd', '--config'])('reports the missing value for a trailing %s', (flag) => {
    const result = cli(['--no-color', flag], tmp());
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('argument missing');
  });

  it('bare flakefinder prints help to stdout and exits 0', () => {
    const d = tmp();
    for (const args of [[], ['--no-color'], ['--cwd', '.']]) {
      const r = cli(args, d);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('Usage: flakefinder');
      expect(r.stderr).toBe('');
    }
  });

  it('help <command> describes that command; help alone lists commands', () => {
    const d = tmp();
    const sub = cli(['help', 'ingest'], d);
    expect(sub.status).toBe(0);
    expect(sub.stdout).toContain('Usage: flakefinder ingest');
    const all = cli(['help'], d);
    expect(all.status).toBe(0);
    expect(all.stdout).toContain('Commands:');
  });

  it('help <unknown> exits 2 with an error instead of the general help', () => {
    const d = tmp();
    const r = cli(['help', 'nosuch'], d);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('unknown command "nosuch"');
  });
});

describe('init --runner auto (QA CLI-28)', () => {
  it('detects like the default and writes the detected runner with its report globs', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'go.mod'), 'module x\n', 'utf8');
    const r = cli(['init', '--runner', 'auto'], d);
    expect(r.status).toBe(0);
    const cfg = JSON.parse(readFileSync(path.join(d, 'flakefinder.config.json'), 'utf8'));
    expect(cfg).toEqual({ reports: ['test-output.jsonl'], runner: 'go' });
  });

  it('fails like the default when nothing can be detected (no reports: [] config)', () => {
    const d = tmp();
    const r = cli(['init', '--runner', 'auto'], d);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('could not detect a test runner');
    expect(existsSync(path.join(d, 'flakefinder.config.json'))).toBe(false);
  });
});

describe('ci verdict snapshot robustness (QA CLI-29)', () => {
  const FLAKY_RUNS = [false, true, false, true];
  function setupFlaky(d: string): void {
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{ "reports": ["r.xml"] }', 'utf8');
    for (const fail of FLAKY_RUNS) {
      const tc = fail
        ? '<testcase name="t"><failure message="x"/></testcase>'
        : '<testcase name="t"/>';
      writeFileSync(
        path.join(d, 'r.xml'),
        `<testsuites><testsuite name="s">${tc}</testsuite></testsuites>`,
        'utf8',
      );
      expect(cli(['ci'], d).status).toBe(0);
    }
  }

  it.each([
    ['corrupt JSON', '{ not json'],
    ['an object', '{"verdicts": []}'],
    ['a number', '42'],
    ['an array of junk', '[null, 1, "x", {"testId": 5}]'],
  ])('%s: warns (or drops junk), never crashes, and rewrites the snapshot', (_label, content) => {
    const d = tmp();
    setupFlaky(d);
    const snap = path.join(d, '.flakefinder', 'verdicts-snapshot.json');
    writeFileSync(snap, content, 'utf8');
    const r = cli(['ci', '--fail-on-new-flakes'], d);
    expect(r.stderr).not.toMatch(/TypeError|\n\s+at /);
    expect([0, 1]).toContain(r.status);
    if (!content.startsWith('[')) expect(r.stderr).toContain('ignoring');
    expect(Array.isArray(JSON.parse(readFileSync(snap, 'utf8')))).toBe(true);
  });
});

it('preserves the new-flakes gate baseline across GitHub workflow reruns', () => {
  const d = tmp();
  writeFileSync(path.join(d, 'flakefinder.config.json'), '{"reports":["r.xml"]}');
  const report = path.join(d, 'r.xml');
  writeFileSync(report, JUNIT);
  const gate = (runId: string, attempt: string) =>
    cli(['ci', '--fail-on-new-flakes'], d, {
      GITHUB_SHA: 'a'.repeat(40),
      GITHUB_RUN_ID: runId,
      GITHUB_RUN_ATTEMPT: attempt,
    });
  expect(gate('431', '1').status).toBe(0);
  writeFileSync(report, JUNIT.replace('name="a"/>', 'name="a"><failure/></testcase>'));
  expect(gate('432', '1').status).toBe(1);
  const rerun = gate('432', '2');
  expect(rerun.status).toBe(1);
  expect(rerun.stderr).toContain('1 NEW flake');
  expect(gate('433', '1').status).toBe(0);
  expect(gate('432', '3').status).toBe(1);
});

it('preserves the new-flakes gate across GitLab retries without sharing shard baselines', () => {
  const d = tmp();
  writeFileSync(path.join(d, 'flakefinder.config.json'), '{"reports":["r.xml"]}');
  const report = path.join(d, 'r.xml');
  writeFileSync(report, JUNIT);
  const gate = (pipeline: string, job: string, jobId: string, shard = '1') =>
    cli(['ci', '--fail-on-new-flakes'], d, {
      GITLAB_CI: 'true',
      CI_PROJECT_ID: '42',
      CI_PIPELINE_ID: pipeline,
      CI_JOB_NAME: job,
      CI_JOB_ID: jobId,
      CI_NODE_INDEX: shard,
      CI_COMMIT_SHA: 'a'.repeat(40),
    });
  expect(gate('10', 'unit/test', '1001').status).toBe(0);
  writeFileSync(report, JUNIT.replace('name="a"/>', 'name="a"><failure/></testcase>'));
  expect(gate('11', 'unit/test', '1102').status).toBe(1);
  expect(gate('11', 'unit/test', '1103').status).toBe(1);
  expect(gate('11', 'unit:test', '1104').status).toBe(0);
  expect(gate('11', 'unit/test', '1105', '2').status).toBe(0);
});

it('retains the latest GitLab job comparison independently of GitHub baselines', () => {
  const d = tmp();
  writeFileSync(path.join(d, 'flakefinder.config.json'), '{"reports":["r.xml"],"maxRuns":1}');
  writeFileSync(path.join(d, 'r.xml'), JUNIT);
  expect(cli(['ci'], d, { GITHUB_RUN_ID: '100' }).status).toBe(0);
  const root = path.join(d, '.flakefinder', 'ci-baselines');
  const gitlab = path.join(root, 'gitlab');
  const gate = (project: string, jobId: string) =>
    cli(['ci'], d, {
      GITLAB_CI: 'true',
      CI_PROJECT_ID: project,
      CI_PIPELINE_ID: '10',
      CI_JOB_NAME: 'unit',
      CI_JOB_ID: jobId,
    });
  expect(gate('42', '101').status).toBe(0);
  const first = readdirSync(gitlab);
  expect(first).toHaveLength(1);
  expect(gate('43', '102').status).toBe(0);
  const second = readdirSync(gitlab);
  expect(second).toHaveLength(1);
  expect(second).not.toEqual(first);
  expect(gate('43', '103').status).toBe(0);
  expect(readdirSync(gitlab)).toEqual(second);
  expect(readdirSync(root).sort()).toEqual(['100.json', 'gitlab']);
});

it('keeps GitHub workflow baselines within the configured run retention', () => {
  const d = tmp();
  writeFileSync(path.join(d, 'flakefinder.config.json'), '{"reports":["r.xml"],"maxRuns":2}');
  writeFileSync(path.join(d, 'r.xml'), JUNIT);
  for (const runId of ['98', '99', '100']) {
    expect(cli(['ci'], d, { GITHUB_RUN_ID: runId }).status).toBe(0);
  }
  const baseline = (id: string) => path.join(d, '.flakefinder', 'ci-baselines', `${id}.json`);
  expect(existsSync(baseline('98'))).toBe(false);
  expect(existsSync(baseline('99'))).toBe(true);
  expect(existsSync(baseline('100'))).toBe(true);
});

describe.each([
  ['ci', ['ci']],
  ['ingest', ['ingest', 'r.xml']],
])('%s commit SHA from the CI environment (QA ACT-18)', (_command, args) => {
  function shaOf(d: string, env: Record<string, string | undefined>): string | undefined {
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{ "reports": ["r.xml"] }', 'utf8');
    writeFileSync(path.join(d, 'r.xml'), JUNIT, 'utf8');
    expect(cli(args, d, { NO_COLOR: '1', ...env }).status).toBe(0);
    const recs = historyRecords(d) as unknown as { commitSha?: string }[];
    return recs[recs.length - 1]!.commitSha;
  }

  it('uses GITHUB_SHA before CI_COMMIT_SHA', () => {
    expect(shaOf(tmp(), { GITHUB_SHA: 'a'.repeat(40), CI_COMMIT_SHA: 'b'.repeat(40) })).toBe(
      'a'.repeat(40),
    );
  });

  it.each([undefined, 'not-a-sha'])('uses CI_COMMIT_SHA when GITHUB_SHA is %s', (githubSha) => {
    expect(shaOf(tmp(), { GITHUB_SHA: githubSha, CI_COMMIT_SHA: ` ${'B'.repeat(40)} ` })).toBe(
      'b'.repeat(40),
    );
  });

  it('falls back to local HEAD when neither CI SHA is valid', () => {
    const d = tmp();
    const git = (args: string[]): string => {
      const result = spawnSync('git', args, { cwd: d, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    git(['init', '-q']);
    git([
      '-c',
      'user.name=Flakefinder Tests',
      '-c',
      'user.email=flakefinder@example.invalid',
      'commit',
      '--allow-empty',
      '--no-gpg-sign',
      '-qm',
      'test commit',
    ]);

    const head = git(['rev-parse', 'HEAD']);
    expect(shaOf(d, { GITHUB_SHA: 'not-a-sha', CI_COMMIT_SHA: 'also-invalid' })).toBe(head);
    expect(shaOf(d, { GITHUB_SHA: 'a'.repeat(40), CI_COMMIT_SHA: 'b'.repeat(40) })).toBe(
      'a'.repeat(40),
    );
  });

  it('omits the commit SHA when neither the CI environment nor Git provides one', () => {
    expect(shaOf(tmp(), { GITHUB_SHA: 'not-a-sha', CI_COMMIT_SHA: undefined })).toBeUndefined();
  });
});

describe('run surfaces history-store warnings', () => {
  it('a corrupt history line is reported on stderr after a run', () => {
    const d = tmp();
    writeFileSync(path.join(d, 'flakefinder.config.json'), '{ "reports": ["r.xml"] }', 'utf8');
    mkdirSync(path.join(d, '.flakefinder'));
    writeFileSync(path.join(d, '.flakefinder', 'history.jsonl'), '{"version":1}\n{ corrupt\n');
    writeFileSync(
      path.join(d, 'write.js'),
      `require('fs').writeFileSync('r.xml', ${JSON.stringify(JUNIT)});`,
      'utf8',
    );
    const r = cli(['run', '--', process.execPath, 'write.js'], d);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('skipping corrupt line 2');
    expect(r.stderr.match(/skipping corrupt line 2/g)).toHaveLength(1);
  });
});
