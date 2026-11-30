import { isFlakyVerdict } from '../engine/classification.js';
import type { BaselineVerdict, TestVerdict } from '../types.js';

/** Flaky now, and not flaky in the previous snapshot. Null previous → all flaky are new. */
export function computeNewFlakes(
  current: TestVerdict[],
  previous: BaselineVerdict[] | null,
): TestVerdict[] {
  const prevFlaky = new Set((previous ?? []).filter((v) => isFlakyVerdict(v)).map((v) => v.testId));
  return current.filter((v) => isFlakyVerdict(v) && !prevFlaky.has(v.testId));
}

/** Was flaky before, and is not flaky anymore (fixed, or degraded to failing). */
export function computeFixedFlakes(
  current: TestVerdict[],
  previous: TestVerdict[] | null,
): TestVerdict[] {
  if (previous === null) return [];
  const currentById = new Map(current.map((v) => [v.testId, v]));
  return previous.filter((v) => {
    if (!isFlakyVerdict(v)) return false;
    const now = currentById.get(v.testId);
    return now === undefined || !isFlakyVerdict(now);
  });
}
