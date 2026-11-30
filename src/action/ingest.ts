import { randomUUID } from 'node:crypto';
import {
  ingestReports as readReports,
  reportDiagnosticMessage,
} from '../application/ingest-reports.js';
import { HistoryStore } from '../store/history-store.js';
import type { ResolvedConfig } from '../types.js';

export interface IngestContext {
  cwd?: string;
  commitSha?: string;
  branch?: string;
  ciRunId?: string;
}

export interface IngestOutcome {
  store: HistoryStore;
  ingestedFiles: string[];
  warnings: string[];
}

/**
 * Action-side ingest: expand report globs (already-resolved file list is
 * injected for testability), parse each file into one RunRecord per file
 * (shared runId, attempt 1), append + prune + classify.
 */
export function ingestReports(
  files: string[],
  cfg: ResolvedConfig,
  storeDir: string,
  ctx: IngestContext,
): IngestOutcome {
  const store = new HistoryStore(storeDir);
  const batch = readReports(files, {
    cwd: ctx.cwd ?? process.cwd(),
    reportScopes: cfg.reportScopes,
    runId: randomUUID(),
    attempt: 1,
    source: 'action',
    commitSha: ctx.commitSha,
    branch: ctx.branch,
    ciRunId: ctx.ciRunId,
  });
  const warnings = batch.diagnostics.map((diagnostic) => reportDiagnosticMessage(diagnostic));
  const usable = batch.reports.filter(({ record }) => record.results.length > 0);
  store.appendBatch(usable.map(({ record }) => record));
  if (usable.length > 0) store.prune(cfg.maxRuns);
  return { store, ingestedFiles: usable.map(({ file }) => file), warnings };
}
