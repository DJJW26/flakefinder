/**
 * Performance smoke (B5): regenerates a worst-case history store (300 runs ×
 * 500 tests = 150,000 observations, ~13 MB) and asserts the CLI's report and
 * dashboard paths stay within generous CI budgets. The same populated store
 * is used to time small and large CI writes, including two competing writers. Failing this means a performance
 * regression shipped — fail loudly.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const RUNS = 300;
const TESTS = 500;
const BUDGET_REPORT_MS = 5_000;
const BUDGET_HTML_MS = 5_000;
const BUDGET_INGEST_MS = 5_000;
const runCli = promisify(execFile);

function reportWorkspace(parent, name, count, storeDir) {
  const dir = path.join(parent, name);
  mkdirSync(dir);
  writeFileSync(
    path.join(dir, 'flakefinder.config.json'),
    JSON.stringify({ storeDir, reports: ['report-*.xml'] }),
  );
  for (let i = 0; i < count; i++) {
    writeFileSync(
      path.join(dir, `report-${i}.xml`),
      `<testsuite name="perf"><testcase name="${name}-${i}"/></testsuite>`,
    );
  }
  return dir;
}

async function runCi(dir, runId) {
  const started = performance.now();
  await runCli(process.execPath, [CLI, '--cwd', dir, 'ci', '--no-color'], {
    timeout: BUDGET_INGEST_MS,
    env: { ...process.env, GITHUB_RUN_ID: runId },
  });
  return performance.now() - started;
}

function timed(label, fn) {
  const t0 = performance.now();
  fn();
  const ms = performance.now() - t0;
  console.log(`  ${label}: ${ms.toFixed(0)} ms`);
  return ms;
}

const dir = mkdtempSync(path.join(tmpdir(), 'ff-perf-'));
let failed = false;
try {
  const storeDir = path.join(dir, '.flakefinder');
  mkdirSync(storeDir, { recursive: true });
  const records = [];
  for (let r = 1; r <= RUNS; r++) {
    const results = [];
    for (let t = 0; t < TESTS; t++) {
      const flaky = t % 11 === 0;
      const failing = t % 97 === 0 && r < 100;
      const failed = failing || (flaky && (t + r) % 3 === 0);
      results.push({
        testId: `id${t}`,
        suite: `suite-${t % 25}`,
        name: `test-${t}`,
        status: failed ? 'fail' : 'pass',
        durationMs: 5 + (t % 40),
        message: failed ? `boom ${t}` : undefined,
      });
    }
    records.push(
      JSON.stringify({
        runId: `run-${r}`,
        timestamp: new Date(Date.now() - (RUNS + 1 - r) * 3600e3).toISOString(),
        source: 'report',
        parsedFrom: 'junit',
        attempt: 1,
        commitSha: `sha${r}`,
        results,
      }),
    );
  }
  writeFileSync(path.join(storeDir, 'history.jsonl'), `${records.join('\n')}\n`, 'utf8');
  const mb = (statSync(path.join(storeDir, 'history.jsonl')).size / 1e6).toFixed(1);
  console.log(`perf-smoke: ${RUNS} runs × ${TESTS} tests (${mb} MB store)`);

  let report;
  const reportMs = timed('report', () => {
    report = execFileSync(process.execPath, [CLI, '--cwd', dir, 'report', '--no-color'], {
      encoding: 'utf8',
    });
  });
  assert.ok(
    report.includes(`${TESTS} tracked test(s)`),
    'Report did not read the generated history',
  );
  const htmlMs = timed('html', () => {
    execFileSync(process.execPath, [CLI, '--cwd', dir, 'html']);
  });
  const dashboard = readFileSync(path.join(dir, 'flakefinder-report.html'), 'utf8');
  const payload = dashboard.match(/<script id="ff-data" type="application\/json">(.*?)<\/script>/s);
  assert.ok(payload, 'Dashboard JSON payload is missing');
  assert.equal(
    JSON.parse(payload[1]).verdicts.length,
    TESTS,
    'Dashboard did not read the generated history',
  );

  const one = reportWorkspace(dir, 'one-report', 1, storeDir);
  const many = reportWorkspace(dir, 'many-reports', 32, storeDir);
  console.log(`  ci with one report: ${(await runCi(one, '1')).toFixed(0)} ms`);
  console.log(`  ci with 32 reports: ${(await runCi(many, '2')).toFixed(0)} ms`);
  const concurrent = await Promise.allSettled([runCi(one, '3'), runCi(many, '4')]);
  for (const result of concurrent) {
    if (result.status === 'rejected') throw result.reason;
  }
  for (const [index, result] of concurrent.entries()) {
    console.log(`  concurrent ci writer ${index + 1}: ${result.value.toFixed(0)} ms`);
  }

  if (reportMs > BUDGET_REPORT_MS) {
    console.error(`FAIL: report took ${reportMs.toFixed(0)} ms (budget ${BUDGET_REPORT_MS})`);
    failed = true;
  }
  if (htmlMs > BUDGET_HTML_MS) {
    console.error(`FAIL: html took ${htmlMs.toFixed(0)} ms (budget ${BUDGET_HTML_MS})`);
    failed = true;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
