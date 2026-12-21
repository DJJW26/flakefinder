import type { RunRecord } from '../types.js';

/** Keep equally named invocations in different environments independent. */
export function runKey(run: Pick<RunRecord, 'runId' | 'environment'>): string {
  return run.environment === undefined
    ? `:${run.runId}`
    : JSON.stringify([run.environment, run.runId]);
}
