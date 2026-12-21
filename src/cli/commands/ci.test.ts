import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../index.js';

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function project(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'ff-ci-json-out-'));
  dirs.push(dir);
  writeFileSync(
    path.join(dir, 'flakefinder.config.json'),
    JSON.stringify({ reports: ['report.xml'] }),
  );
  writeFileSync(
    path.join(dir, 'report.xml'),
    '<testsuites><testsuite name="suite"><testcase name="test"/></testsuite></testsuites>',
  );
  return dir;
}

async function run(dir: string, flags: string[] = []): Promise<{ status: number; output: string }> {
  const logs: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...args) => logs.push(args.join(' ')));
  const warn = vi.spyOn(console, 'warn').mockImplementation((...args) => logs.push(args.join(' ')));
  const error = vi
    .spyOn(console, 'error')
    .mockImplementation((...args) => logs.push(args.join(' ')));
  const envKeys = ['GITHUB_ACTIONS', 'GITHUB_RUN_ID', 'GITHUB_SHA', 'GITLAB_CI', 'CI_COMMIT_SHA'];
  const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  for (const key of envKeys) delete process.env[key];
  try {
    const status = await main(['--cwd', dir, 'ci', ...flags]);
    return {
      status,
      output: [log, warn, error]
        .flatMap((spy) => spy.mock.calls.map((call) => call.join(' ')))
        .join('\n'),
    };
  } finally {
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('ci JSON output', () => {
  it('keeps the default report path under --cwd', async () => {
    const dir = project();
    const result = await run(dir);
    const report = path.join(dir, 'flakefinder-report.json');
    expect(result.status).toBe(0);
    expect(existsSync(report)).toBe(true);
    expect(JSON.parse(readFileSync(report, 'utf8'))).toEqual(
      expect.objectContaining({ schemaVersion: 1, verdicts: expect.any(Array) }),
    );
    expect(result.output).toContain(report);
  });

  it('writes --json-out relative to --cwd and creates parent directories', async () => {
    const dir = project();
    const result = await run(dir, ['--json-out', 'artifacts/flake-report.json']);
    const report = path.join(dir, 'artifacts', 'flake-report.json');
    expect(result.status).toBe(0);
    expect(existsSync(report)).toBe(true);
    expect(result.output).toContain(report);
    expect(existsSync(path.join(dir, 'flakefinder-report.json'))).toBe(false);
  });

  it('allows the normal default output when storeDir is the working directory', async () => {
    const dir = project();
    writeFileSync(
      path.join(dir, 'flakefinder.config.json'),
      JSON.stringify({ reports: ['report.xml'], storeDir: '.' }),
    );
    const result = await run(dir);
    expect(result.status).toBe(0);
    expect(existsSync(path.join(dir, 'flakefinder-report.json'))).toBe(true);
    expect(existsSync(path.join(dir, 'history.jsonl'))).toBe(true);
  });

  it('suppresses JSON file writing with --no-json-out', async () => {
    const dir = project();
    const result = await run(dir, ['--no-json-out']);
    expect(result.status).toBe(0);
    expect(existsSync(path.join(dir, 'flakefinder-report.json'))).toBe(false);
    expect(result.output).not.toContain('json report');
  });

  it('keeps the new-flakes gate active when JSON output is suppressed', async () => {
    const dir = project();
    writeFileSync(
      path.join(dir, 'flakefinder.config.json'),
      JSON.stringify({ reports: ['report.xml'], minRuns: 2 }),
    );
    const junit = (fail: boolean): string =>
      `<testsuites><testsuite name="suite"><testcase name="test">${fail ? '<failure message="failed"/>' : ''}</testcase></testsuite></testsuites>`;
    const statuses: number[] = [];
    for (const fail of [false, true, false, true]) {
      writeFileSync(path.join(dir, 'report.xml'), junit(fail));
      const result = await run(dir, ['--fail-on-new-flakes', '--no-json-out']);
      statuses.push(result.status);
    }
    expect(statuses).toContain(1);
    expect(existsSync(path.join(dir, '.flakefinder', 'verdicts-snapshot.json'))).toBe(true);
    expect(existsSync(path.join(dir, 'flakefinder-report.json'))).toBe(false);
  });

  it('rejects output paths that would replace an input report before ingesting it', async () => {
    const dir = project();
    const original = readFileSync(path.join(dir, 'report.xml'), 'utf8');
    const result = await run(dir, ['--json-out', 'report.xml']);
    expect(result.status).toBe(2);
    expect(readFileSync(path.join(dir, 'report.xml'), 'utf8')).toBe(original);
    expect(existsSync(path.join(dir, '.flakefinder'))).toBe(false);
  });
});
