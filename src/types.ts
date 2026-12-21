/**
 * Shared report, history, configuration, and verdict types.
 * See docs/PLAN.md §4 for compatibility guidance.
 */

/** Status of a single test case in a single run. `fail` and `error` form the "fail family". */
export type TestStatus = 'pass' | 'fail' | 'skip' | 'error';

/** How a RunRecord entered the store. */
export type RunSource = 'live' | 'report' | 'action';

/** One test case as parsed from a report file or live run. */
export interface TestCaseResult {
  /** Stable identity, scoped to the test file when the parser supplies one. */
  testId: string;
  /** Suite / file / package the test belongs to (parser-specific, documented in PLAN). */
  suite: string;
  /** Human-readable test name (not including suite). */
  name: string;
  /** File scope for reports whose suite and name alone do not identify the test. */
  file?: string;
  /** Browser project from a recognized Playwright JUnit report. */
  playwrightProject?: string;
  /** Explicit identity namespace assigned by the workspace's reportScopes config. */
  reportScope?: string;
  status: TestStatus;
  durationMs: number | null;
  /** Failure message (first line or trimmed excerpt). */
  message?: string;
  /** Stack trace excerpt, if the report carries one. */
  stack?: string;
  /**
   * In-report retry attempts, oldest first, when the reporter itself retried
   * the test (jest/vitest/mocha retries, Surefire reruns, go -count,
   * Playwright retries). The last entry equals `status` unless the runner
   * supplied a separate aggregate outcome. Absent when the test ran once.
   */
  attempts?: TestStatus[];
  /** Ordered, independent executions from one report, such as Go's -count. */
  independentRepeats?: true;
  /** Playwright aggregate verdict when it differs from the chronological attempts. */
  reportedOutcome?: 'expected' | 'unexpected' | 'flaky' | 'skipped';
}

/** One full test-run record persisted in the history store. */
export interface RunRecord {
  /** Shared across retry attempts of the same invocation. */
  runId: string;
  /** ISO 8601. */
  timestamp: string;
  source: RunSource;
  /** Parser name: 'junit' | 'jest' | 'mocha' | 'go' | 'tap' | 'trx' | 'playwright' | 'pytest-json' | 'suite' | 'unknown'. */
  parsedFrom: string;
  /** Source report path relative to the workspace, when known. */
  reportFile?: string;
  /** 1-based retry attempt; >1 means a retry of the same code state. */
  attempt: number;
  commitSha?: string;
  branch?: string;
  /** CI run id when running inside CI. */
  ciRunId?: string;
  /** Explicit execution environment, shared by reports and attempts of one invocation. */
  environment?: string;
  results: TestCaseResult[];
}

/** A single chronological observation of a test. */
export interface Observation {
  runId: string;
  /** ISO 8601. */
  timestamp: string;
  status: TestStatus;
  attempt: number;
  commitSha?: string;
  environment?: string;
  message?: string;
  /** Carried from TestCaseResult when available. */
  durationMs?: number;
}

/** All observations for one test, chronological. */
export interface TestHistory {
  testId: string;
  suite: string;
  name: string;
  observations: Observation[];
}

export type Classification =
  | 'flaky-confirmed'
  | 'flaky-retry'
  | 'flaky-suspected'
  | 'failing'
  | 'new-failure'
  | 'passing'
  | 'skipped'
  | 'gone';

export type TestTag = 'slow' | 'recently-fixed' | 'long-unseen';

export interface EnvironmentVerdict {
  /** Null identifies records that did not specify an environment. */
  environment: string | null;
  classification: Classification;
  flakeScore: number;
  runsObserved: number;
  lastStatus: TestStatus;
}

/** The engine's verdict for one test. Field semantics: PLAN §5. */
export interface TestVerdict {
  testId: string;
  suite: string;
  name: string;
  file?: string;
  reportScope?: string;
  classification: Classification;
  tags: TestTag[];
  /** 0–100. */
  flakeScore: number;
  /** 0–100. */
  confidence: number;
  /** 0–1 over non-skip observations. */
  passRate: number;
  runsObserved: number;
  lastStatus: TestStatus;
  /** ISO 8601. */
  lastSeen: string;
  lastMessage?: string;
  medianDurationMs: number | null;
  p95DurationMs: number | null;
  sameShaFlips: number;
  retryRescues: number;
  directionChanges: number;
  environments?: EnvironmentVerdict[];
  /** Explicit environments disagree on the latest observed outcome at one code state. */
  environmentSpecificFailure?: true;
}

export type RunnerKind = 'auto' | 'pytest' | 'jest' | 'mocha' | 'go' | 'generic';

/** How `run` re-executes failing attempts (PLAN §8).
 * - `auto`: attempt 1 full suite; attempts 2+ re-run only the failed tests
 *   via runner-native selectors when an adapter exists, else full re-run.
 * - `failed`: force targeted re-runs (error when no adapter applies).
 * - `full`: always re-run the whole command (v0.2 behavior). */
export type RetryMode = 'auto' | 'failed' | 'full';

/** User-facing config (flakefinder.config.json). All fields optional. */
export interface FlakefinderConfig {
  /** Optional schema reference used by editors. */
  $schema?: string;
  /** Report file globs relative to cwd (e.g. "junit*.xml", "test-results/*.json"). */
  reports?: string[];
  /** Report glob to stable identity scope, for producers that omit source files. */
  reportScopes?: Record<string, string>;
  storeDir?: string;
  maxRuns?: number;
  minRuns?: number;
  liveRetries?: number;
  /** Report inclusion threshold; confirmed/retry flakes always included. */
  flakeScoreThreshold?: number;
  slowThresholdMs?: number | null;
  slowMultiplier?: number;
  quarantineFile?: string;
  runner?: RunnerKind;
  failOnFlakes?: boolean;
  /** Retry strategy for `run` (see RetryMode). */
  retryMode?: RetryMode;
  /** Per-attempt wall-clock timeout for `run` in seconds (null = unlimited). */
  timeoutSeconds?: number | null;
}

export type ResolvedConfig = Required<Omit<FlakefinderConfig, 'reportScopes' | '$schema'>> &
  Pick<FlakefinderConfig, 'reportScopes'>;

/** A report-format parser. `sniff` must be cheap and side-effect free. */
export interface ReportParser {
  name: string;
  /** Rows with identical suite and title can refer to different tests. */
  reconcileFilelessRows?: true;
  /** Keep the source report path for cross-report reconciliation. */
  recordSourceFile?: true;
  sniff(content: string): boolean;
  parse(
    content: string,
    sourcePath: string,
    cwd?: string,
  ): { results: TestCaseResult[]; warnings: string[] };
}

export interface QuarantineEntry {
  testId: string;
  suite: string;
  name: string;
  reason: string;
  owner?: string;
  issue?: string;
  /** ISO 8601 deadline. At or after this instant the entry is informational. */
  expiresAt?: string;
  /** ISO 8601. */
  quarantinedAt: string;
  flakeScore: number;
}

/** The fields used to compare a previous CI snapshot. */
export type BaselineVerdict = Pick<TestVerdict, 'testId' | 'classification' | 'flakeScore'>;

/** One column in the dashboard's runs strip chart. */
export interface DashboardRun {
  runId: string;
  timestamp: string;
  commitSha?: string;
  environment?: string;
  passCount: number;
  failCount: number;
}

/** Input to renderDashboard. */
export interface DashboardData {
  generatedAt: string;
  flakefinderVersion: string;
  verdicts: TestVerdict[];
  runs: DashboardRun[];
}

export const FLAKEFINDER_VERSION = '1.2.3';
