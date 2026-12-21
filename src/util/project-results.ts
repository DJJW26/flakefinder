import type { RunRecord, TestCaseResult, TestStatus } from '../types.js';

export const statusSeverity: Record<TestStatus, number> = { skip: 0, pass: 1, fail: 2, error: 3 };

function attemptKey(record: RunRecord): string {
  return JSON.stringify([record.runId, record.attempt, record.environment]);
}

type Group = {
  attempt: string;
  kind: 'project' | 'fileless';
  results: Map<string, TestCaseResult>;
};

function groupKind(result: TestCaseResult, report: string | undefined): Group['kind'] | undefined {
  if (result.playwrightProject !== undefined) return 'project';
  if (report && result.file === undefined && result.reportScope === undefined) return 'fileless';
  return undefined;
}

/** Reconcile parallel evidence within one attempt without manufacturing retries. */
export function reconcileReportResults(
  records: RunRecord[],
  warn?: (message: string) => void,
): RunRecord[] {
  const firstReport = new Map<string, string>();
  const multiple = new Set<string>();
  for (const record of records) {
    if (record.parsedFrom !== 'junit' || !record.reportFile) continue;
    const attempt = attemptKey(record);
    const first = firstReport.get(attempt);
    if (first === undefined) firstReport.set(attempt, record.reportFile);
    else if (first !== record.reportFile) multiple.add(attempt);
  }

  const groups = new Map<string, Group>();
  for (const record of records) {
    const attempt = attemptKey(record);
    const report =
      record.parsedFrom === 'junit' && multiple.has(attempt) ? record.reportFile : undefined;
    for (const result of record.results) {
      const kind = groupKind(result, report);
      if (!kind) continue;
      const key = JSON.stringify([attempt, result.testId, kind]);
      let group = groups.get(key);
      if (!group) {
        group = { attempt, kind, results: new Map() };
        groups.set(key, group);
      }
      const source = (kind === 'project' ? result.playwrightProject : report)!;
      const previous = group.results.get(source);
      if (!previous || result.status !== 'skip') group.results.set(source, result);
    }
  }

  const winners = new Map<string, TestCaseResult>();
  const conflictCounts = new Map<string, number>();
  const affected = new Set<string>();
  for (const [key, group] of groups) {
    if (group.results.size < 2) continue;
    let winner: TestCaseResult | undefined;
    let conflict = false;
    for (const result of group.results.values()) {
      if (winner && winner.status !== result.status) conflict = true;
      if (!winner || statusSeverity[result.status] > statusSeverity[winner.status]) winner = result;
    }
    if (!winner || (group.kind === 'fileless' && !conflict)) continue;
    winners.set(key, winner);
    affected.add(group.attempt);
    if (group.kind === 'fileless' && warn) {
      conflictCounts.set(group.attempt, (conflictCounts.get(group.attempt) ?? 0) + 1);
    }
  }
  for (const [attempt, count] of conflictCounts) {
    const [runId, attemptNumber] = JSON.parse(attempt) as [string, number, string | null];
    warn?.(
      `run ${JSON.stringify(runId)} attempt ${attemptNumber}: ${count} test identit${count === 1 ? 'y has' : 'ies have'} conflicting rows across JUnit reports without file information. Kept the strongest result. Add file paths or distinct reportScopes.`,
    );
  }
  if (winners.size === 0) return records;

  const emitted = new Set<string>();
  return records.map((record) => {
    const attempt = attemptKey(record);
    if (!affected.has(attempt)) return record;
    const report =
      record.parsedFrom === 'junit' && multiple.has(attempt) ? record.reportFile : undefined;
    return {
      ...record,
      results: record.results.flatMap((result) => {
        const kind = groupKind(result, report);
        if (!kind) return [result];
        const key = JSON.stringify([attempt, result.testId, kind]);
        const winner = winners.get(key);
        if (!winner) return [result];
        if (emitted.has(key)) return [];
        emitted.add(key);
        return [winner];
      }),
    };
  });
}
