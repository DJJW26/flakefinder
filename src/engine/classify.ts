import type {
  Classification,
  Observation,
  ResolvedConfig,
  RunRecord,
  TestHistory,
  TestStatus,
  TestTag,
  TestVerdict,
} from '../types.js';
import { reconcileReportResults } from '../util/project-results.js';
import { runKey } from '../util/run-key.js';
import { effectiveRunStatus, executionStatuses, reportedAggregate } from './evidence.js';
import { groupRuns } from './runs.js';
import { durationStats, median } from './stats.js';

/** A test not seen for this many runs is classified `gone`. */
export const GONE_AFTER_RUNS = 30;
/** Window for "failing" (all recent observations fail) and "recently-fixed" checks. */
export const RECENT_WINDOW = 5;

const FAIL_FAMILY: ReadonlySet<TestStatus> = new Set(['fail', 'error'] as const);

function isFail(status: TestStatus): boolean {
  return FAIL_FAMILY.has(status);
}

/**
 * One execution of a test: a live attempt, or one entry of a result's
 * in-report `attempts` (the reporter retried the test itself). `sub` orders
 * in-report attempts within one (runId, attempt); it is 0 for results without
 * `attempts`, so those behave exactly like a single observation.
 */
interface Execution extends Observation {
  sub: number;
  final: boolean;
  aggregateStatus?: TestStatus;
  reportedFlaky?: boolean;
  repeatBoundary?: { first: boolean; last: boolean };
}

interface ExecutionHistory {
  testId: string;
  suite: string;
  name: string;
  file?: string;
  reportScope?: string;
  observations: Execution[];
}

function collectHistories(
  sortedRuns: RunRecord[],
  warn?: (message: string) => void,
): ExecutionHistory[] {
  const byId = new Map<string, ExecutionHistory>();
  for (const run of reconcileReportResults(sortedRuns, warn)) {
    for (const r of run.results) {
      let h = byId.get(r.testId);
      if (!h) {
        h = { testId: r.testId, suite: r.suite, name: r.name, observations: [] };
        if (r.file !== undefined) h.file = r.file;
        if (r.reportScope !== undefined) h.reportScope = r.reportScope;
        byId.set(r.testId, h);
      }
      h.suite = r.suite;
      h.name = r.name;
      const statuses = executionStatuses(r);
      const aggregateStatus = reportedAggregate(r);
      const reportedFlaky =
        r.reportedOutcome === 'flaky' && statuses.includes('pass') && statuses.some(isFail);
      const durationIndex =
        aggregateStatus === undefined ? statuses.length - 1 : statuses.lastIndexOf(aggregateStatus);
      const firstExecuted = r.independentRepeats
        ? statuses.findIndex((status) => status !== 'skip')
        : -1;
      let lastExecuted = statuses.length - 1;
      if (r.independentRepeats) {
        while (statuses[lastExecuted] === 'skip') lastExecuted--;
      }
      statuses.forEach((status, sub) => {
        h.observations.push({
          runId: run.runId,
          timestamp: run.timestamp,
          status,
          attempt: run.attempt,
          sub,
          final: sub === statuses.length - 1,
          ...(aggregateStatus === undefined ? {} : { aggregateStatus, reportedFlaky }),
          ...(r.independentRepeats
            ? { repeatBoundary: { first: sub === firstExecuted, last: sub === lastExecuted } }
            : {}),
          commitSha: run.commitSha,
          ...(run.environment === undefined ? {} : { environment: run.environment }),
          message: r.message,
          durationMs: sub === durationIndex ? (r.durationMs ?? undefined) : undefined,
        });
      });
    }
  }
  return [...byId.values()];
}

/**
 * Build one chronological TestHistory per testId. Suite/name taken from the
 * latest record. A result's in-report `attempts` become one observation each
 * (same runId and attempt, oldest first).
 */
export function buildHistories(runs: RunRecord[]): TestHistory[] {
  return collectHistories(groupRuns(runs).flatMap((group) => group.records)).map((h) => ({
    ...h,
    observations: h.observations.map(
      ({
        sub: _sub,
        final: _final,
        aggregateStatus: _status,
        reportedFlaky: _flaky,
        repeatBoundary: _repeatBoundary,
        ...o
      }) => o,
    ),
  }));
}

/**
 * For each (runId, attempt), score the latest row with a non-skip execution.
 * A replacement report supersedes the whole row, including its retry history.
 * An entirely skipped row leaves the previous execution evidence intact.
 */
function collapsePerAttempt(observations: Execution[]): Execution[] {
  const perAttempt = new Map<string, Execution[]>();
  let row: Execution[] = [];
  for (const o of observations) {
    if (o.sub === 0) row = [];
    if (o.status !== 'skip') row.push(o);
    if (o.final && row.length > 0) {
      perAttempt.set(`${o.runId}\u0000${o.attempt}`, row);
    }
  }
  return [...perAttempt.values()].flat();
}

/**
 * One observation per RUN (invocation / runId): its final execution. Retry
 * attempts of one invocation are evidence for rescues and same-SHA flips, but
 * they are not independent runs — `runsObserved`, `minRuns`, the `failing`
 * window and the data bonus count runs (PLAN §5).
 */
function collapsePerRun(collapsed: Execution[]): Execution[] {
  const perRun = new Map<string, Execution>();
  for (const o of collapsed) {
    // Groups are contiguous and attempts ascending.
    const status = effectiveRunStatus(o.status, o.aggregateStatus);
    perRun.set(o.runId, status === o.status ? o : { ...o, status });
  }
  return [...perRun.values()];
}

function countSameShaFlips(collapsed: Execution[]): number {
  const perSha = new Map<string, { hasPass: boolean; hasFail: boolean }>();
  for (const o of collapsed) {
    if (!o.commitSha) continue;
    const entry = perSha.get(o.commitSha) ?? { hasPass: false, hasFail: false };
    if (isFail(o.status)) entry.hasFail = true;
    else entry.hasPass = true;
    perSha.set(o.commitSha, entry);
  }
  let flips = 0;
  for (const e of perSha.values()) {
    if (e.hasPass && e.hasFail) flips++;
  }
  return flips;
}

/**
 * Fail → pass between two CONSECUTIVE executions of one invocation: live
 * attempt k → k+1, or in-report attempt i → i+1 within one result. Both are
 * re-runs of the same code state.
 */
function countRetryRescues(collapsed: Execution[]): number {
  let rescues = 0;
  for (let i = 1; i < collapsed.length; i++) {
    const prev = collapsed[i - 1]!;
    const cur = collapsed[i]!;
    if (prev.runId !== cur.runId) continue;
    const withinReport =
      !cur.repeatBoundary && cur.attempt === prev.attempt && cur.sub === prev.sub + 1;
    const acrossAttempts =
      (prev.repeatBoundary?.last ?? prev.final) &&
      cur.attempt === prev.attempt + 1 &&
      (cur.repeatBoundary?.first ?? cur.sub === 0);
    const before = prev.repeatBoundary
      ? effectiveRunStatus(prev.status, prev.aggregateStatus)
      : prev.status;
    const after = cur.repeatBoundary
      ? effectiveRunStatus(cur.status, cur.aggregateStatus)
      : cur.status;
    if ((withinReport || acrossAttempts) && isFail(before) && !isFail(after)) rescues++;
  }
  return rescues;
}

/**
 * Direction changes across code states, in chronological order. A state is a
 * commitSha; observations without one (runs outside a git repo) use their
 * runId instead, so SHA-less histories still get flip-flop detection while a
 * run's own retry attempts stay one state. Consecutive observations of the
 * same state form one VISIT whose family is its latest observation's;
 * returning to an earlier commit (a revert, A→B→A) is a new visit. Changes
 * are counted between consecutive visits. `lastChangeAt` is when the newest
 * change's family was first seen in its visit (the recency anchor).
 */
function directionChanges(collapsed: Execution[]): {
  changes: number;
  lastChangeAt: string | undefined;
} {
  const visits: Array<{ state: string; fail: boolean; since: string }> = [];
  for (const o of collapsed) {
    const state = o.commitSha !== undefined ? `sha:${o.commitSha}` : `run:${o.runId}`;
    const fail = isFail(
      o.repeatBoundary ? effectiveRunStatus(o.status, o.aggregateStatus) : o.status,
    );
    const last = visits[visits.length - 1];
    if (!last || last.state !== state) visits.push({ state, fail, since: o.timestamp });
    else if (last.fail !== fail) {
      last.fail = fail;
      last.since = o.timestamp;
    }
  }
  let changes = 0;
  let lastChangeAt: string | undefined;
  for (let i = 1; i < visits.length; i++) {
    if (visits[i]!.fail !== visits[i - 1]!.fail) {
      changes++;
      lastChangeAt = visits[i]!.since;
    }
  }
  return { changes, lastChangeAt };
}

function trailingConsecutiveFails(perRun: Observation[]): number {
  let n = 0;
  for (let i = perRun.length - 1; i >= 0; i--) {
    if (isFail(perRun[i]!.status)) n++;
    else break;
  }
  return n;
}

/** Keyed on the most recent direction change (flip), not the last failure. */
function recencyMultiplier(lastChangeAt: string | undefined, now: number): number {
  if (lastChangeAt === undefined) return 0.3;
  const ts = Date.parse(lastChangeAt);
  if (Number.isNaN(ts)) return 1.0; // unparseable timestamp: don't punish the score
  const ageDays = (now - ts) / 86_400_000;
  if (ageDays <= 14) return 1.0;
  if (ageDays <= 30) return 0.6;
  return 0.3;
}

function flakeScore(opts: {
  confirmed: boolean;
  retryRescues: number;
  directionChanges: number;
  runsObserved: number;
  lastChangeAt: string | undefined;
  now: number;
}): number {
  let score = opts.confirmed ? 50 : 0;
  score += Math.min(40, opts.retryRescues * 40);
  score += Math.min(24, opts.directionChanges * 8 * recencyMultiplier(opts.lastChangeAt, opts.now));
  if (opts.runsObserved >= 10) score += 10;
  return Math.min(100, Math.round(score));
}

function classify(opts: {
  seenRecently: boolean;
  perRun: Observation[];
  bothFamilies: boolean;
  confirmed: boolean;
  retryRescues: number;
  directionChanges: number;
  cfg: ResolvedConfig;
}): Classification {
  const { perRun, cfg } = opts;
  if (!opts.seenRecently) return 'gone';
  if (perRun.length === 0) return 'skipped';
  if (opts.confirmed) return 'flaky-confirmed';
  if (opts.retryRescues > 0) return 'flaky-retry';
  if (opts.directionChanges >= 2 && perRun.length >= cfg.minRuns && opts.bothFamilies)
    return 'flaky-suspected';
  // the last (up to) 5 RUNS all ended fail-family, with enough runs observed
  const lastWindow = perRun.slice(-RECENT_WINDOW);
  if (lastWindow.every((o) => isFail(o.status)) && perRun.length >= cfg.minRuns) return 'failing';
  const last = perRun[perRun.length - 1]!;
  if (isFail(last.status)) return 'new-failure';
  return 'passing';
}

function confidenceFor(
  classification: Classification,
  perRun: Observation[],
  executions: Observation[],
  cfg: ResolvedConfig,
): number {
  switch (classification) {
    case 'flaky-confirmed':
    case 'flaky-retry':
      return 100;
    case 'flaky-suspected':
      return Math.min(70, Math.round((35 * perRun.length) / Math.max(1, cfg.minRuns)));
    case 'failing':
      return Math.min(95, 25 + 5 * trailingConsecutiveFails(perRun));
    case 'new-failure':
      // every failed execution, retries included, is evidence of the failure
      return Math.min(50, 10 + 5 * executions.filter((o) => isFail(o.status)).length);
    default:
      return 100;
  }
}

/**
 * Relative `slow` needs a p95 of at least this many ms: suites of sub-ms
 * tests have a 0 ms median, which would make every 1 ms test "slow".
 */
export const SLOW_RELATIVE_FLOOR_MS = 100;

function scoreEnvironment(
  observations: Execution[],
  cfg: ResolvedConfig,
  recentRunIds: ReadonlySet<string>,
  now: number,
) {
  const collapsed = collapsePerAttempt(observations);
  const perRun = collapsePerRun(collapsed);
  const lastObs = observations[observations.length - 1]!;
  const sameShaFlips = countSameShaFlips(collapsed);
  const retryRescues = countRetryRescues(collapsed);
  // A runner-confirmed mixed outcome can be pass → fail, with no rescue.
  const confirmed =
    sameShaFlips > 0 || (retryRescues === 0 && collapsed.some((o) => o.reportedFlaky));
  const dc = directionChanges(collapsed);
  const seenRecently = observations.some((o) => recentRunIds.has(runKey(o)));
  const bothFamilies =
    collapsed.some((o) => isFail(o.status)) && collapsed.some((o) => !isFail(o.status));
  const classification = classify({
    seenRecently,
    perRun,
    bothFamilies,
    confirmed,
    retryRescues,
    directionChanges: dc.changes,
    cfg,
  });
  const score = bothFamilies
    ? flakeScore({
        confirmed,
        retryRescues,
        directionChanges: dc.changes,
        runsObserved: perRun.length,
        lastChangeAt: dc.lastChangeAt,
        now,
      })
    : 0;
  const tags: TestTag[] = [];
  if (!seenRecently) tags.push('long-unseen');
  const firstHalf = perRun.slice(0, Math.floor(perRun.length / 2));
  const lastWindow = perRun.slice(-RECENT_WINDOW);
  if (
    firstHalf.some((o) => isFail(o.status)) &&
    lastWindow.length > 0 &&
    lastWindow.every((o) => !isFail(o.status))
  ) {
    tags.push('recently-fixed');
  }
  return {
    environment: lastObs.environment ?? null,
    lastObs,
    lastStatus: lastObs.aggregateStatus ?? lastObs.status,
    classification,
    flakeScore: score,
    tags,
    confidence: confidenceFor(classification, perRun, collapsed, cfg),
    runsObserved: perRun.length,
    sameShaFlips,
    retryRescues,
    directionChanges: dc.changes,
    collapsed,
  };
}

type ScoredEnvironment = ReturnType<typeof scoreEnvironment>;

const CLASS_PRECEDENCE: Record<Classification, number> = {
  'flaky-confirmed': 7,
  'flaky-retry': 6,
  'flaky-suspected': 5,
  failing: 4,
  'new-failure': 3,
  passing: 2,
  skipped: 1,
  gone: 0,
};

function compareEnvironments(a: ScoredEnvironment, b: ScoredEnvironment): number {
  return (
    CLASS_PRECEDENCE[b.classification] - CLASS_PRECEDENCE[a.classification] ||
    b.flakeScore - a.flakeScore ||
    b.lastObs.timestamp.localeCompare(a.lastObs.timestamp)
  );
}

function hasEnvironmentSpecificFailure(environments: ScoredEnvironment[]): boolean {
  const passingShas = new Set(
    environments
      .filter(
        (v) => v.environment !== null && v.classification === 'passing' && v.lastStatus === 'pass',
      )
      .map((v) => v.lastObs.commitSha),
  );
  return environments.some(
    (v) =>
      v.environment !== null &&
      (v.classification === 'failing' || v.classification === 'new-failure') &&
      isFail(v.lastStatus) &&
      !!v.lastObs.commitSha &&
      passingShas.has(v.lastObs.commitSha),
  );
}

/**
 * Classify every test seen in `runs`. Implements PLAN §5 exactly — the
 * classification precedence, score arithmetic, confidence formulas and tags
 * are contractual; change them only with an update to docs/PLAN.md.
 */
export function classifyAll(
  runs: RunRecord[],
  cfg: ResolvedConfig,
  warn?: (message: string) => void,
  now = Date.now(),
): TestVerdict[] {
  if (runs.length === 0) return [];

  const groups = groupRuns(runs);
  const sorted = groups.flatMap((group) => group.records);
  const runOrder = groups
    .filter((group) => group.records.some((record) => record.results.length > 0))
    .map((group) => group.key);
  const recentRunIds = new Set(runOrder.slice(-GONE_AFTER_RUNS));
  const histories = collectHistories(sorted, warn);

  const verdicts: TestVerdict[] = histories.map((h) => {
    const byEnvironment = new Map<string | undefined, Execution[]>();
    for (const observation of h.observations) {
      const observations = byEnvironment.get(observation.environment) ?? [];
      observations.push(observation);
      byEnvironment.set(observation.environment, observations);
    }
    const environments = [...byEnvironment.values()].map((observations) =>
      scoreEnvironment(observations, cfg, recentRunIds, now),
    );
    const primary = environments.reduce((best, score) =>
      compareEnvironments(best, score) <= 0 ? best : score,
    );
    const collapsed =
      environments.length === 1 ? primary.collapsed : environments.flatMap((v) => v.collapsed);
    const lastObs = h.observations[h.observations.length - 1]!;
    const lastFail = [...primary.collapsed].reverse().find((o) => isFail(o.status));
    const { medianMs, p95Ms } = durationStats(collapsed);
    const passes = collapsed.filter((o) => !isFail(o.status)).length;
    const breakdown =
      byEnvironment.size === 1 && byEnvironment.has(undefined)
        ? undefined
        : environments.map(
            ({ environment, classification, flakeScore, runsObserved, lastStatus }) => ({
              environment,
              classification,
              flakeScore,
              runsObserved,
              lastStatus,
            }),
          );

    return {
      testId: h.testId,
      suite: h.suite,
      name: h.name,
      ...(h.file === undefined ? {} : { file: h.file }),
      ...(h.reportScope === undefined ? {} : { reportScope: h.reportScope }),
      classification: primary.classification,
      tags: primary.tags,
      flakeScore: primary.flakeScore,
      confidence: primary.confidence,
      // over executions (retry attempts included), so a rescued run reads 50%
      passRate: collapsed.length === 0 ? 0 : passes / collapsed.length,
      runsObserved: environments.reduce((total, v) => total + v.runsObserved, 0),
      lastStatus: lastObs.aggregateStatus ?? lastObs.status,
      lastSeen: lastObs.timestamp,
      lastMessage: lastFail?.message,
      medianDurationMs: medianMs,
      p95DurationMs: p95Ms,
      sameShaFlips: environments.reduce((total, v) => total + v.sameShaFlips, 0),
      retryRescues: environments.reduce((total, v) => total + v.retryRescues, 0),
      directionChanges: environments.reduce((total, v) => total + v.directionChanges, 0),
      ...(breakdown === undefined ? {} : { environments: breakdown }),
      ...(environments.length > 1 && hasEnvironmentSpecificFailure(environments)
        ? { environmentSpecificFailure: true as const }
        : {}),
    } satisfies TestVerdict;
  });

  // Slow tag needs suite-level context: median of per-test medians within each suite.
  const perSuite = new Map<string, number[]>();
  for (const v of verdicts) {
    if (v.medianDurationMs != null) {
      const list = perSuite.get(v.suite) ?? [];
      list.push(v.medianDurationMs);
      perSuite.set(v.suite, list);
    }
  }
  const suiteMedians = new Map<string, number>();
  for (const [suite, values] of perSuite) {
    const m = median(values);
    if (m != null) suiteMedians.set(suite, m);
  }
  for (const v of verdicts) {
    const suiteMedianMs = suiteMedians.get(v.suite);
    const slowAbsolute =
      v.medianDurationMs != null &&
      cfg.slowThresholdMs != null &&
      v.medianDurationMs > cfg.slowThresholdMs;
    const slowRelative =
      v.p95DurationMs != null &&
      suiteMedianMs != null &&
      v.p95DurationMs >= SLOW_RELATIVE_FLOOR_MS &&
      v.p95DurationMs > cfg.slowMultiplier * suiteMedianMs;
    if (slowAbsolute || slowRelative) v.tags.push('slow');
  }

  return verdicts;
}
