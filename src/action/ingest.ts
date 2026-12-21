import { randomUUID } from 'node:crypto';
import {
  ingestReports as readReports,
  reportDiagnosticMessage,
} from '../application/ingest-reports.js';
import type { ResolvedConfig, RunRecord } from '../types.js';

export interface IngestContext {
  cwd?: string;
  commitSha?: string;
  branch?: string;
  ciRunId?: string;
  env?: NodeJS.ProcessEnv;
}

export interface IngestOutcome {
  records: RunRecord[];
  warnings: string[];
}

/**
 * Action-side ingest: expand report globs (already-resolved file list is
 * injected for testability), parse each file into one RunRecord per file
 * (shared runId, attempt 1). The caller commits the records with verdict state.
 */
export function ingestReports(
  files: string[],
  cfg: ResolvedConfig,
  ctx: IngestContext,
): IngestOutcome {
  const batch = readReports(files, {
    cwd: ctx.cwd ?? process.cwd(),
    env: ctx.env,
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
  return { records: usable.map(({ record }) => record), warnings };
}
