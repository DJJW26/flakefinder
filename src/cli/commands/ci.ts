import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { ingestReports, reportDiagnosticMessage } from '../../application/ingest-reports.js';
import { discoverReportFiles, reportDiscoveryHint } from '../../application/report-discovery.js';
import { isFlakyVerdict } from '../../engine/classification.js';
import { classifyAll } from '../../engine/classify.js';
import { computeNewFlakes } from '../../engine/diff.js';
import { gitlabEnvFromProcess, upsertMrNote } from '../../integrations/gitlab.js';
import { renderJson } from '../../report/json.js';
import { buildPrComment } from '../../report/markdown.js';
import { renderTerminal } from '../../report/terminal.js';
import { escapeControlChars } from '../../report/text.js';
import { baselinePath, updateVerdictState } from '../../store/baseline-store.js';
import { PENDING_CI_DIR, snapshotPath } from '../../store/history-store.js';
import { redact } from '../../util/redact.js';
import { ciCommitSha, type Globals, resolveCfg } from '../context.js';

/** Stable identity for the baseline gate. GitLab job IDs change on retry, so
 * scope the baseline to the project, pipeline, and job name instead. */
function ciRunId(env: Record<string, string | undefined> = process.env): string {
  const github = env.GITHUB_RUN_ID?.trim();
  if (github && /^\d+$/.test(github)) return github;
  if (env.GITLAB_CI?.trim().toLowerCase() !== 'true') return '';
  const project = (env.CI_PROJECT_ID ?? env.CI_PROJECT_PATH)?.trim();
  const pipeline = env.CI_PIPELINE_ID?.trim();
  const job = env.CI_JOB_NAME?.trim();
  if (!project || !pipeline || !job) return '';
  const tuple = [
    (env.CI_SERVER_URL ?? env.CI_SERVER_HOST)?.trim() ?? '',
    project,
    pipeline,
    job,
    env.CI_NODE_INDEX?.trim() ?? '',
  ];
  return `gitlab-${createHash('sha256').update(JSON.stringify(tuple)).digest('hex')}`;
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
    .option(
      '--json-out <file>',
      'write the JSON report to this file (default: flakefinder-report.json)',
    )
    .option('--no-json-out', 'do not write a JSON report file')
    .action(async (opts: { failOnNewFlakes?: boolean; jsonOut?: string | false }) => {
      const g = globals();
      const cfg = resolveCfg(g);
      const targets = discoverReportFiles(g.cwd, cfg.reports);
      if (targets.length === 0) {
        console.error(
          'flakefinder ci: no report files matched — configure "reports" globs (flakefinder init)',
        );
        console.error(reportDiscoveryHint(g.cwd, cfg.reports));
        setExitCode(2);
        return;
      }
      let reportPath =
        opts.jsonOut === false ? undefined : path.join(g.cwd, 'flakefinder-report.json');
      if (typeof opts.jsonOut === 'string') {
        if (opts.jsonOut.trim() === '') {
          console.error('flakefinder ci: --json-out needs a file path (got an empty string)');
          setExitCode(2);
          return;
        }
        const outputPath = path.resolve(g.cwd, opts.jsonOut);
        const samePath = (a: string, b: string): boolean =>
          process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
        const pathIsWithin = (candidate: string, directory: string): boolean => {
          const relative = path.relative(directory, candidate);
          return (
            relative === '' ||
            (relative !== '..' &&
              !relative.startsWith(`..${path.sep}`) &&
              !path.isAbsolute(relative))
          );
        };
        const configPath = path.resolve(g.cwd, g.config ?? 'flakefinder.config.json');
        const storePath = path.resolve(g.cwd, cfg.storeDir);
        const protectedFiles = [
          path.join(storePath, 'history.jsonl'),
          `${path.join(storePath, 'history.jsonl')}.lock`,
          snapshotPath(storePath),
          baselinePath(storePath),
        ];
        const protectedDirs = [
          path.join(storePath, PENDING_CI_DIR),
          path.join(storePath, 'ci-baselines'),
        ];
        const targetsProtectedStore =
          protectedFiles.some((file) => samePath(outputPath, file)) ||
          protectedDirs.some((dir) => pathIsWithin(outputPath, dir));
        if (
          targets.some((target) => samePath(outputPath, path.resolve(target))) ||
          samePath(outputPath, configPath) ||
          samePath(outputPath, path.resolve(g.cwd, cfg.quarantineFile)) ||
          targetsProtectedStore
        ) {
          console.error(
            'flakefinder ci: --json-out must not overwrite an input report or project state',
          );
          setExitCode(2);
          return;
        }
        reportPath = outputPath;
      }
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
      const ingestedFiles = usable.length;
      if (opts.failOnNewFlakes && ingestedFiles === 0) {
        console.error('flakefinder ci: no usable report data for the new-flakes gate');
        setExitCode(2);
        return;
      }
      const { baseline, verdicts, warnings } = updateVerdictState(
        {
          storeDir: path.resolve(g.cwd, cfg.storeDir),
          runId: ciRunId(),
          source: 'cli',
          maxRuns: cfg.maxRuns,
        },
        usable.map(({ record }) => record),
        (history) =>
          classifyAll(history, cfg, (message) => console.warn(`flakefinder: ${message}`)),
      );
      for (const warning of warnings) console.warn(`flakefinder: ${warning}`);

      console.log(renderTerminal(verdicts, { color: false, flakesOnly: false }));

      if (process.env.GITHUB_ACTIONS === 'true') {
        for (const v of verdicts.filter(isFlakyVerdict)) {
          console.log(
            `::warning title=flakefinder::${ghEscape(escapeControlChars(`${redact(v.suite)} :: ${redact(v.name)} (${v.classification}, score ${v.flakeScore})`))}`,
          );
        }
      }

      if (reportPath) {
        mkdirSync(path.dirname(reportPath), { recursive: true });
        writeFileSync(reportPath, renderJson(verdicts, cfg), 'utf8');
        console.log(`json report → ${reportPath}`);
      }

      for (const warning of baseline.warnings) console.warn(`flakefinder: ${warning}`);
      const previous = baseline.previous;
      const newFlakes = computeNewFlakes(verdicts, previous);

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
