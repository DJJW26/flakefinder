import type { TestCaseResult, TestStatus } from '../types.js';

const STATUSES: ReadonlySet<string> = new Set(['pass', 'fail', 'skip', 'error']);

/**
 * The executions a result stands for, oldest first. In-report retries
 * (`attempts`, PLAN §5) expand into one execution each; the final one is
 * normally the result's `status`. An explicit aggregate outcome is tracked
 * separately so it cannot create a fictional retry execution.
 */
export function executionStatuses(r: TestCaseResult): TestStatus[] {
  if (!Array.isArray(r.attempts)) return [r.status];
  const statuses = r.attempts.filter((s): s is TestStatus => STATUSES.has(s as string));
  if ((r.reportedOutcome || r.independentRepeats) && statuses.length > 0) return statuses;
  if (statuses[statuses.length - 1] !== r.status) statuses.push(r.status);
  return statuses.length < 2 ? [r.status] : statuses;
}

export function reportedAggregate(result: TestCaseResult): TestStatus | undefined {
  if (result.reportedOutcome || (result.independentRepeats && result.status !== 'skip')) {
    return result.status;
  }
  return undefined;
}

export function effectiveRunStatus(
  execution: TestStatus,
  aggregateStatus: TestStatus | undefined,
): TestStatus {
  return aggregateStatus ?? execution;
}

/** A wholly skipped row cannot replace previously executed evidence. */
export function executedOutcome(result: TestCaseResult): TestStatus | undefined {
  const executions = executionStatuses(result);
  for (let i = executions.length - 1; i >= 0; i--) {
    const status = executions[i]!;
    if (status !== 'skip') return effectiveRunStatus(status, reportedAggregate(result));
  }
  return undefined;
}
