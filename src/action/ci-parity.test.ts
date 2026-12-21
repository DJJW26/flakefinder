import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { main } from '../cli/index.js';
import type { JsonResult } from '../report/json.js';
import { runAction } from './main.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function report(dir: string): JsonResult {
  return JSON.parse(readFileSync(path.join(dir, 'flakefinder-report.json'), 'utf8'));
}

// Both gates list the new tests as "suite :: name (score N)" on failure.
function gateNames(message: string): string[] {
  return Array.from(message.matchAll(/ :: (.+?) \(score \d+\)/g), (match) => match[1]!).sort();
}

it('CLI ci and the Action agree on saved reports, including the original gate on a re-run', async ({
  onTestFinished,
}) => {
  const cli = mkdtempSync(path.join(tmpdir(), 'ff-cli-'));
  const action = mkdtempSync(path.join(tmpdir(), 'ff-action-'));
  for (const dir of [cli, action]) {
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(
      path.join(dir, 'flakefinder.config.json'),
      JSON.stringify({ reports: ['report.xml'] }),
    );
  }
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubEnv('GITLAB_CI', undefined);
  vi.stubEnv('FLAKEFINDER_ENVIRONMENT', undefined);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const steps = [
    { id: '1', confirmed: [], added: [] },
    { id: '2', failing: 'known', confirmed: ['known'], added: ['known'] },
    { id: '3', confirmed: ['known'], added: [] },
    { id: '4', failing: 'fresh', confirmed: ['known', 'fresh'], added: ['fresh'] },
    { id: '4', attempt: '2', confirmed: ['known', 'fresh'], added: ['fresh'] },
    { id: '5', confirmed: ['known', 'fresh'], added: [] },
  ];
  for (const [index, { id, attempt = '1', failing, confirmed, added }] of steps.entries()) {
    vi.setSystemTime(Date.UTC(2026, 0, 1, 0, index));
    const env = { GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: 'a'.repeat(40) };
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const cases = ['known', 'fresh', 'stable'].map(
      (name) => `<testcase name="${name}">${failing === name ? '<failure/>' : ''}</testcase>`,
    );
    for (const dir of [cli, action]) {
      writeFileSync(
        path.join(dir, 'report.xml'),
        `<testsuite name="suite">${cases.join('')}</testsuite>`,
      );
    }

    errors.mockClear();
    const status = await main(['--cwd', cli, 'ci', '--fail-on-new-flakes']);
    const failures: string[] = [];
    const outputs: Record<string, string | number> = {};
    await runAction({
      baseDir: action,
      env: { ...env, 'INPUT_FAIL-ON-NEW-FLAKES': 'true', 'INPUT_UPLOAD-DASHBOARD': 'false' },
      core: {
        info: vi.fn(),
        warning: vi.fn(),
        setFailed: (message) => failures.push(message),
        setOutput: (key, value) => {
          outputs[key] = value;
        },
        writeSummary: vi.fn(),
      },
      glob: async () => [path.join(action, 'report.xml')],
      cache: { isFeatureAvailable: () => false, restoreCache: vi.fn(), saveCache: vi.fn() },
      uploadArtifact: vi.fn(),
      fetchImpl: vi.fn(),
      chdir: vi.fn(),
    });

    const { verdicts } = report(cli);
    expect(report(action).verdicts).toEqual(verdicts);
    expect(verdicts).toHaveLength(3);
    expect(verdicts).toContainEqual(
      expect.objectContaining({ name: 'stable', classification: 'passing', flakeScore: 0 }),
    );
    expect(outputs['flaky-count']).toBe(confirmed.length);
    for (const name of confirmed) {
      expect(verdicts).toContainEqual(
        expect.objectContaining({
          name,
          classification: 'flaky-confirmed',
          flakeScore: 50,
        }),
      );
    }
    expect(status).toBe(added.length ? 1 : 0);
    expect(failures).toHaveLength(added.length ? 1 : 0);
    expect(outputs['new-flaky-count']).toBe(added.length);
    expect(gateNames(errors.mock.calls.flat().join('\n'))).toEqual(added);
    expect(gateNames(failures.join('\n'))).toEqual(added);
  }
});
