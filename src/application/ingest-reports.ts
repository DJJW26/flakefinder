import {
  detectParser,
  parseReport,
  unrecognizedReason,
  validateReportScopes,
} from '../parsers/index.js';
import type { ResolvedConfig, RunRecord } from '../types.js';
import { readTextFile } from '../util/read-text.js';
import { testFileScope } from '../util/test-id.js';

type RunContext = Pick<
  RunRecord,
  'runId' | 'attempt' | 'source' | 'commitSha' | 'branch' | 'ciRunId'
> & {
  cwd: string;
  reportScopes?: ResolvedConfig['reportScopes'];
};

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
export function ingestReports(files: string[], { cwd, reportScopes, ...context }: RunContext) {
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
    const parser = detectParser(content);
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
        timestamp: new Date().toISOString(),
        parsedFrom: parser.name,
        ...(parser.recordSourceFile ? { reportFile: testFileScope(file, cwd) } : {}),
        results: parsed.results,
      },
    });
  }
  return { reports, diagnostics, observations };
}
