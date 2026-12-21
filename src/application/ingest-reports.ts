import {
  detectParser,
  parseReport,
  unrecognizedReason,
  validateReportScopes,
} from '../parsers/index.js';
import type { ReportParser, ResolvedConfig, RunRecord } from '../types.js';
import { readTextFile } from '../util/read-text.js';
import { redact } from '../util/redact.js';
import { testFileScope } from '../util/test-id.js';

type RunContext = Pick<
  RunRecord,
  'runId' | 'attempt' | 'source' | 'commitSha' | 'branch' | 'ciRunId'
> & {
  cwd: string;
  reportScopes?: ResolvedConfig['reportScopes'];
  env?: NodeJS.ProcessEnv;
  parser?: ReportParser;
  timestamp?: RunRecord['timestamp'];
};

export function executionEnvironment(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const label = env.FLAKEFINDER_ENVIRONMENT?.trim();
  if (!label) return undefined;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(label) || redact(label) !== label) {
    throw new Error(
      'FLAKEFINDER_ENVIRONMENT must be a non-sensitive label of 1–128 letters, digits, dots, underscores or hyphens, starting with a letter or digit',
    );
  }
  return label;
}

type ReportDiagnostic =
  | { kind: 'read' | 'unrecognized'; file: string; message: string }
  | { kind: 'parser' | 'parse-failed'; file: string; parser: string; message: string }
  | { kind: 'empty'; file: string; parser: string };

export function reportDiagnosticMessage(diagnostic: ReportDiagnostic, live = false): string {
  switch (diagnostic.kind) {
    case 'read':
      return `cannot read ${live ? 'report ' : ''}${diagnostic.file}: ${diagnostic.message}`;
    case 'unrecognized':
      return `${diagnostic.message} — skipped ${diagnostic.file}`;
    case 'parser':
      return live ? `${diagnostic.parser}: ${diagnostic.message}` : diagnostic.message;
    case 'parse-failed':
      return `${diagnostic.parser}: failed to parse ${diagnostic.file} — skipped (${diagnostic.message})`;
    case 'empty':
      return `${diagnostic.parser}: no test results in ${diagnostic.file}`;
  }
}

/** Parse a complete batch before the caller applies its persistence and gate policies. */
export function ingestReports(
  files: string[],
  {
    cwd,
    reportScopes,
    env = process.env,
    parser: forcedParser,
    timestamp = new Date().toISOString(),
    ...context
  }: RunContext,
) {
  const environment = executionEnvironment(env);
  validateReportScopes(files, cwd, reportScopes);
  const reports: { file: string; record: RunRecord }[] = [];
  const diagnostics: ReportDiagnostic[] = [];
  let observations = 0;
  for (const file of files) {
    let content: string;
    try {
      content = readTextFile(file);
    } catch (err) {
      diagnostics.push({ kind: 'read', file, message: (err as Error).message });
      continue;
    }
    const parser = forcedParser ?? detectParser(content);
    if (!parser) {
      diagnostics.push({ kind: 'unrecognized', file, message: unrecognizedReason(content) });
      continue;
    }
    let parsed: ReturnType<typeof parser.parse>;
    try {
      parsed = parseReport(parser, content, file, cwd, reportScopes);
    } catch (err) {
      diagnostics.push({
        kind: 'parse-failed',
        file,
        parser: parser.name,
        message: (err as Error).message,
      });
      continue;
    }
    for (const message of parsed.warnings) {
      diagnostics.push({ kind: 'parser', file, parser: parser.name, message });
    }
    if (parsed.results.length === 0) {
      diagnostics.push({ kind: 'empty', file, parser: parser.name });
    }
    observations += parsed.results.length;
    reports.push({
      file,
      record: {
        ...context,
        timestamp,
        parsedFrom: parser.name,
        ...(environment === undefined ? {} : { environment }),
        ...(parser.recordSourceFile ? { reportFile: testFileScope(file, cwd) } : {}),
        results: parsed.results,
      },
    });
  }
  return { reports, diagnostics, observations };
}
