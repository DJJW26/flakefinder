import type { BaselineVerdict, TestVerdict } from '../types.js';
import { isFlakyVerdict } from './classification.js';

/** Flaky now, and not flaky in the previous snapshot. Null previous → all flaky are new. */
export function computeNewFlakes(
  current: TestVerdict[],
  previous: BaselineVerdict[] | null,
): TestVerdict[] {
  const prevFlaky = new Set((previous ?? []).filter((v) => isFlakyVerdict(v)).map((v) => v.testId));
  return current.filter((v) => isFlakyVerdict(v) && !prevFlaky.has(v.testId));
}
