import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { recordBaseline, resolveBaseline } from '../../action/baseline.js';
import { computeNewFlakes } from '../../action/diff.js';
import { ingestReports, reportDiagnosticMessage } from '../../application/ingest-reports.js';
import { discoverReportFiles } from '../../application/report-discovery.js';
import { isFlakyVerdict } from '../../engine/classification.js';
import { classifyAll } from '../../engine/classify.js';
import { gitlabEnvFromProcess, upsertMrNote } from '../../report/gitlab.js';
import { renderJson } from '../../report/json.js';
import { buildPrComment } from '../../report/markdown.js';
import { renderTerminal } from '../../report/terminal.js';
import { escapeControlChars } from '../../report/text.js';
import { snapshotPath } from '../../store/history-store.js';
import type { TestVerdict } from '../../types.js';
import { redact } from '../../util/redact.js';
import { type Globals, gitSha, printStoreWarnings, resolveCfg, storeFor } from '../context.js';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/**
 * Commit sha for `ci` (QA ACT-18): the CI system's own variable wins —
 * GitHub's GITHUB_SHA, GitLab's CI_COMMIT_SHA — because a CI checkout may be
 * shallow, detached, or have no git at all, and HEAD can differ from the sha
 * the pipeline is reporting on. Falls back to `git rev-parse HEAD`.
 */
function ciCommitSha(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  for (const key of ['GITHUB_SHA', 'CI_COMMIT_SHA']) {
    const v = env[key]?.trim();
    if (v && SHA_RE.test(v)) return v.toLowerCase();
  }
  return gitSha(cwd);
}

/**
 * The previous verdict snapshot for the new-flake diff, or null when there is
 * none. A corrupt or wrongly-shaped snapshot is ignored WITH a warning (QA
 * CLI-29): silently treating it as "no baseline" made every flake NEW, and a
 * non-array crashed the diff with a TypeError. Entries that are not
 * verdict-shaped are dropped.
 */
function readSnapshot(file: string): TestVerdict[] | null {
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    console.warn(
      `flakefinder: ignoring unreadable verdict snapshot ${file} (${(err as Error).message}) — no baseline this run, every current flake counts as new; it is rewritten below`,
    );
    return null;
  }
  if (!Array.isArray(parsed)) {
    console.warn(
      `flakefinder: ignoring verdict snapshot ${file}: expected an array — no baseline this run, every current flake counts as new; it is rewritten below`,
    );
    return null;
  }
  return parsed.filter(
    (v): v is TestVerdict =>
      typeof v === 'object' &&
      v !== null &&
      typeof (v as TestVerdict).testId === 'string' &&
      typeof (v as TestVerdict).classification === 'string',
  );
}

function pruneWorkflowBaselines(dir: string, maxRuns: number): void {
  const baselines = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^\d+\.json$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => b.length - a.length || b.localeCompare(a));
  for (const name of baselines.slice(maxRuns)) rmSync(path.join(dir, name), { force: true });
}

function ghEscape(s: string): string {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

export function registerCi(
  program: Command,
  globals: () => Globals,
  setExitCode: (code: number) => void,
): void {
  program
    .command('ci')
    .description(
      'CI one-shot: ingest configured reports, report, GitHub annotations, snapshot diff',
    )
    .option(
      '--fail-on-new-flakes',
      'exit 1 when flakes appear that were not flaky in the previous snapshot',
    )
    .action(async (opts: { failOnNewFlakes?: boolean }) => {
      const g = globals();
      const cfg = resolveCfg(g);
      const targets = discoverReportFiles(g.cwd, cfg.reports);
      if (targets.length === 0) {
        console.error(
          'flakefinder ci: no report files matched — configure "reports" globs (flakefinder init)',
        );
        setExitCode(2);
        return;
      }
      const store = storeFor(g, cfg);
      const runId = randomUUID();
      const batch = ingestReports(targets, {
        cwd: g.cwd,
        reportScopes: cfg.reportScopes,
        runId,
        attempt: 1,
        source: 'action',
        commitSha: ciCommitSha(g.cwd),
      });
      for (const diagnostic of batch.diagnostics) {
        console.warn(`flakefinder: ${reportDiagnosticMessage(diagnostic)}`);
      }
      const usable = batch.reports.filter(({ record }) => record.results.length > 0);
      for (const { record } of usable) store.append(record);
      const ingestedFiles = usable.length;
      if (opts.failOnNewFlakes && ingestedFiles === 0) {
        console.error('flakefinder ci: no usable report data for the new-flakes gate');
        setExitCode(2);
        return;
      }
      if (ingestedFiles > 0) store.prune(cfg.maxRuns);
      const verdicts = classifyAll(store.runs(), cfg, (message) =>
        console.warn(`flakefinder: ${message}`),
      );
      printStoreWarnings(store);

      console.log(renderTerminal(verdicts, { color: false, flakesOnly: false }));

      for (const v of verdicts.filter(isFlakyVerdict)) {
        console.log(
          `::warning title=flakefinder::${ghEscape(escapeControlChars(`${redact(v.suite)} :: ${redact(v.name)} (${v.classification}, score ${v.flakeScore})`))}`,
        );
      }

      const reportPath = path.resolve(g.cwd, 'flakefinder-report.json');
      writeFileSync(reportPath, renderJson(verdicts, cfg), 'utf8');
      console.log(`json report → ${reportPath}`);

      const storeDir = path.resolve(g.cwd, cfg.storeDir);
      const snap = snapshotPath(storeDir);
      const workflowRunId = process.env.GITHUB_RUN_ID?.trim() ?? '';
      const baselineDir = path.join(storeDir, 'ci-baselines');
      const baselineFile = /^\d+$/.test(workflowRunId)
        ? path.join(baselineDir, `${workflowRunId}.json`)
        : null;
      const baseline = baselineFile ? resolveBaseline(storeDir, workflowRunId, baselineFile) : null;
      for (const warning of baseline?.warnings ?? []) console.warn(`flakefinder: ${warning}`);
      const previous = baseline ? baseline.previous : readSnapshot(snap);
      const newFlakes = computeNewFlakes(verdicts, previous);
      // nothing parsed on a first run → no store dir yet (QA ACT-5 / CLI-7)
      mkdirSync(path.dirname(snap), { recursive: true });
      if (baselineFile && baseline?.source !== 'earlier-attempt') {
        recordBaseline(storeDir, workflowRunId, previous, baselineFile);
        pruneWorkflowBaselines(baselineDir, cfg.maxRuns);
      }
      writeFileSync(snap, JSON.stringify(verdicts), 'utf8');

      // GitLab MR note (D4): activates only on GitLab CI with the user's vars set
      const gl = gitlabEnvFromProcess();
      if (gl) {
        try {
          const noteVerdict = await upsertMrNote(gl, buildPrComment(verdicts, previous));
          if (noteVerdict === 'unavailable') {
            console.warn(
              'flakefinder: GitLab MR note could not be posted (check GITLAB_TOKEN scope)',
            );
          } else {
            console.log(`gitlab: MR note ${noteVerdict}`);
          }
        } catch (err) {
          console.warn(`flakefinder: GitLab MR note failed: ${(err as Error).message}`);
        }
      }

      if (opts.failOnNewFlakes && newFlakes.length > 0) {
        console.error(`flakefinder ci: ${newFlakes.length} NEW flake(s):`);
        for (const v of newFlakes)
          console.error(
            `  ${escapeControlChars(redact(v.suite))} :: ${escapeControlChars(redact(v.name))} (score ${v.flakeScore})`,
          );
        setExitCode(1);
      }
    });
}
