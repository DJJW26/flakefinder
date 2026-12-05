import { randomUUID } from 'node:crypto';
import type { Command } from 'commander';
import { ingestReports, reportDiagnosticMessage } from '../../application/ingest-reports.js';
import { discoverReportFiles } from '../../application/report-discovery.js';
import { escapeControlChars } from '../../report/text.js';
import type { RunRecord } from '../../types.js';
import { reconcileReportResults } from '../../util/project-results.js';
import {
  ciCommitSha,
  flagInt,
  type Globals,
  printStoreWarnings,
  resolveCfg,
  storeFor,
} from '../context.js';

/**
 * --run-id: a UUID, a CI run number (`$GITHUB_RUN_ID`, `$CI_PIPELINE_ID`) or a
 * composed id like `1234567890-2`. Must start with a letter or digit, so an
 * all-punctuation id (`----------`) is rejected; capped at 128 characters.
 */
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function registerIngest(
  program: Command,
  globals: () => Globals,
  setExitCode: (code: number) => void,
): void {
  program
    .command('ingest')
    .description('parse report files into the history store')
    .argument('[files...]', 'report files (omit to use configured globs)')
    .option('--attempt <n>', 'attempt number to record', '1')
    .option('--source <source>', 'live | report | action', 'report')
    .option(
      '--run-id <id>',
      'share a runId across ingests so fail→pass counts as a retry rescue (e.g. per CI job)',
    )
    .action((files: string[], opts: { attempt: string; source: string; runId?: string }) => {
      const g = globals();
      const attempt = flagInt('ingest --attempt', opts.attempt, 1, 1_000_000);
      if (attempt === null) {
        setExitCode(2);
        return;
      }
      const cfg = resolveCfg(g);
      if (!['live', 'report', 'action'].includes(opts.source)) {
        console.error(`flakefinder: --source must be live|report|action (got ${opts.source})`);
        setExitCode(2);
        return;
      }
      const targets = discoverReportFiles(g.cwd, cfg.reports, files);
      if (targets.length === 0) {
        console.error(
          'flakefinder: no report files matched — pass files explicitly or set "reports" globs (see flakefinder init)',
        );
        setExitCode(2);
        return;
      }
      let runId: string = randomUUID();
      if (opts.runId != null) {
        if (!RUN_ID_RE.test(opts.runId)) {
          console.error(
            `flakefinder: --run-id must be 1–128 characters of letters, digits, '.', '_' or '-', starting with a letter or digit — e.g. a UUID or "$GITHUB_RUN_ID" (got "${escapeControlChars(opts.runId)}")`,
          );
          setExitCode(2);
          return;
        }
        runId = opts.runId;
      }
      const store = storeFor(g, cfg);
      const batch = ingestReports(targets, {
        cwd: g.cwd,
        reportScopes: cfg.reportScopes,
        runId,
        attempt,
        source: opts.source as RunRecord['source'],
        commitSha: ciCommitSha(g.cwd),
      });
      const diagnostics = batch.diagnostics;
      let warnings = diagnostics.length;
      for (const diagnostic of diagnostics) {
        console.warn(`flakefinder: ${reportDiagnosticMessage(diagnostic)}`);
      }
      store.appendBatch(
        batch.reports.map(({ record }) => record).filter((record) => record.results.length > 0),
      );
      const used = batch.reports.length;
      if (used === 0) {
        // nothing was recorded: every file was missing, empty or unparseable —
        // a success exit here would let a broken CI pipeline look healthy
        console.error(
          `flakefinder: none of the ${targets.length} report file(s) could be read and parsed — nothing ingested`,
        );
        setExitCode(2);
        return;
      }
      if (batch.observations > 0) store.prune(cfg.maxRuns);
      printStoreWarnings(store);
      reconcileReportResults(
        store.runs().filter((r) => r.runId === runId && r.attempt === attempt),
        (message) => {
          warnings++;
          console.warn(`flakefinder: ${message}`);
        },
      );
      console.log(
        `ingested ${batch.observations} test result(s) from ${used}/${targets.length} file(s) (${warnings} warning(s)) → ${store.path}`,
      );
    });
}
