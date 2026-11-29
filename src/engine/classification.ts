import type { Classification, TestVerdict } from '../types.js';

const FLAKY_BY_CLASS = {
  'flaky-confirmed': true,
  'flaky-retry': true,
  'flaky-suspected': true,
  failing: false,
  'new-failure': false,
  passing: false,
  skipped: false,
  gone: false,
} satisfies Record<Classification, boolean>;

export function isFlakyVerdict(verdict: Pick<TestVerdict, 'classification'>): boolean {
  return FLAKY_BY_CLASS[verdict.classification] === true;
}
