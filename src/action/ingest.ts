import { randomUUID } from 'node:crypto';
import {
  ingestReports as readReports,
  reportDiagnosticMessage,
} from '../application/ingest-reports.js';
import { classifyAll } from '../engine/classify.js';
import { HistoryStore } from '../store/history-store.js';
import type { ResolvedConfig, TestVerdict } from '../types.js';

export interface IngestContext {
  cwd?: string;
  commitSha?: string;
  branch?: string;
  ciRunId?: string;
}

export interface IngestOutcome {
  store: HistoryStore;
  verdicts: TestVerdict[];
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
  const ingestedFiles: string[] = [];
  for (const { file, record } of batch.reports) {
    if (record.results.length === 0) continue;
    store.append(record);
    ingestedFiles.push(file);
  }

  if (ingestedFiles.length > 0) store.prune(cfg.maxRuns);
  const verdicts = classifyAll(store.runs(), cfg, (message) => warnings.push(message));
  return { store, verdicts, ingestedFiles, warnings: [...warnings, ...store.warnings] };
}
