import type { DashboardRun, RunRecord, TestStatus } from '../types.js';
import { reconcileReportResults } from '../util/project-results.js';
import { runKey } from '../util/run-key.js';
import { executedOutcome } from './evidence.js';

type RunGroup = { key: string; start: RunRecord; time: number; records: RunRecord[] };

/**
 * Order runs by their earliest timestamp, retaining file order for ties and
 * undated legacy groups. Keep retry attempts together and in attempt order.
 */
export function groupRuns(records: RunRecord[]): RunGroup[] {
  const groups = new Map<string, RunGroup>();
  for (const record of records) {
    const parsed = Date.parse(record.timestamp);
    const time = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    const key = runKey(record);
    const group = groups.get(key);
    if (group) {
      if (time < group.time) {
        group.time = time;
        group.start = record;
      }
      group.records.push(record);
    } else {
      groups.set(key, { key, start: record, time, records: [record] });
    }
  }
  const ordered = [...groups.values()].sort((a, b) => a.time - b.time);
  for (const group of ordered) group.records.sort((a, b) => a.attempt - b.attempt);
  return ordered;
}

/** One column per run, using each test's latest executed outcome. */
export function summarizeRuns(records: RunRecord[], limit: number): DashboardRun[] {
  const groups = groupRuns(records).filter((group) =>
    group.records.some((record) => record.results.length > 0),
  );
  return groups.slice(Math.max(0, groups.length - limit)).map((group) => {
    const outcomes = new Map<string, TestStatus>();
    for (const record of reconcileReportResults(group.records)) {
      for (const result of record.results) {
        const status = executedOutcome(result);
        if (status !== undefined) outcomes.set(result.testId, status);
      }
    }
    let passCount = 0;
    let failCount = 0;
    for (const status of outcomes.values()) {
      if (status === 'pass') passCount++;
      else if (status !== 'skip') failCount++;
    }
    return {
      runId: group.start.runId,
      timestamp: group.start.timestamp,
      commitSha: group.start.commitSha,
      ...(group.start.environment === undefined ? {} : { environment: group.start.environment }),
      passCount,
      failCount,
    };
  });
}
