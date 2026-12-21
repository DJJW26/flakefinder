import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { isFlakyVerdict } from '../engine/classification.js';
import { SCORING_VERSION } from '../engine/scoring-version.js';
import type { BaselineVerdict, RunRecord, TestVerdict } from '../types.js';
import { renameOverSync } from '../util/atomic-rename.js';
import { HistoryStore, snapshotPath } from './history-store.js';

/** Where the action records which baseline a workflow run compared against. */
export function baselinePath(storeDir: string): string {
  return path.join(storeDir, 'action-baseline.json');
}

interface BaselineEntry {
  runId: string;
  scoringVersion?: number;
  previous: BaselineVerdict[] | null;
}

// Pre-versioning builds used v1. Keep this fixed when SCORING_VERSION first changes.
const LEGACY_SCORING_VERSION = 1;
type SnapshotRow = BaselineVerdict & { scoringVersion?: number };

type BaselineFile = BaselineEntry & { recent?: BaselineEntry[] };

function validBaselineEntry(value: unknown): value is BaselineEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<BaselineEntry>;
  return (
    typeof entry.runId === 'string' && (entry.previous === null || usableVerdicts(entry.previous))
  );
}

function writeJsonAtomically(file: string, value: unknown): void {
  const temporary = `${file}.tmp-${randomUUID()}`;
  try {
    writeFileSync(temporary, JSON.stringify(value), { encoding: 'utf8', flag: 'wx' });
    renameOverSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export interface Baseline {
  /** Verdicts to diff against for "new flakes" (null = first run). */
  previous: BaselineVerdict[] | null;
  /** Where `previous` came from — for logs. */
  source: 'snapshot' | 'earlier-attempt' | 'none';
  /** Retain the original version even when compacting removes every row. */
  incompatibleScoringVersion?: number;
  warnings: string[];
}

function scoringVersionOf({
  scoringVersion = LEGACY_SCORING_VERSION,
}: {
  scoringVersion?: number;
}): number {
  return scoringVersion;
}

function comparison(
  previous: SnapshotRow[] | null,
  source: Baseline['source'],
  warnings: string[],
  version = previous?.[0] ? scoringVersionOf(previous[0]) : SCORING_VERSION,
): Baseline {
  if (previous === null) return { previous, source, warnings };
  // Snapshots stay arrays for older readers. An empty snapshot has no scores
  // to invalidate. A compact retry entry can be empty even for a full snapshot.
  if (
    !Number.isSafeInteger(version) ||
    version < 1 ||
    (source !== 'earlier-attempt' && previous.some((row) => scoringVersionOf(row) !== version))
  ) {
    warnings.push('unreadable or mixed scoring versions — treating this as a first run');
    return { previous: null, source, warnings };
  }
  if (version === SCORING_VERSION) return { previous, source, warnings };
  warnings.push(
    `scoring version changed from ${version} to ${SCORING_VERSION} — establishing a fresh baseline; no flakes counted as new this run`,
  );
  return { previous, source, warnings, incompatibleScoringVersion: version };
}

function readJson(file: string): { ok: true; value: unknown } | { ok: false } | null {
  if (!existsSync(file)) return null;
  try {
    return { ok: true, value: JSON.parse(readFileSync(file, 'utf8')) as unknown };
  } catch {
    return { ok: false };
  }
}

// Only these three snapshot fields are consumed by the diff and PR comment.
function usableVerdicts(value: unknown): value is BaselineVerdict[] {
  return (
    Array.isArray(value) &&
    value.every(
      (v) =>
        v !== null &&
        typeof v === 'object' &&
        typeof v.testId === 'string' &&
        typeof v.classification === 'string' &&
        Number.isFinite(v.flakeScore),
    )
  );
}

function compactBaseline(previous: BaselineVerdict[] | null): BaselineVerdict[] | null {
  return (
    previous
      ?.filter(isFlakyVerdict)
      .map(({ testId, classification, flakeScore }) => ({ testId, classification, flakeScore })) ??
    null
  );
}

/**
 * Pick the "previous verdicts" baseline for this run (record it with recordBaseline).
 *
 * The restored cache normally holds the snapshot written by an EARLIER
 * workflow run (previous push on this branch, or the base branch) — that is
 * the baseline. But on a re-run (same GITHUB_RUN_ID, higher attempt), or for
 * a second job of the same run, the newest cache was saved by THIS run: its
 * snapshot already contains this run's flakes, so `fail-on-new-flakes`
 * would pass on a simple re-run. Each run therefore records the baseline it
 * used (with its run id) next to the snapshot; when the restored record
 * belongs to the current run, that recorded baseline is reused instead of
 * the snapshot.
 */
export function resolveBaseline(
  storeDir: string,
  runId: string,
  file = baselinePath(storeDir),
): Baseline {
  const warnings: string[] = [];
  let previous: BaselineVerdict[] | null = null;
  let source: Baseline['source'] = 'none';

  const recorded = readJson(file);
  const rec = recorded?.ok ? (recorded.value as Partial<BaselineFile> | null) : null;
  if (recorded && (!rec || typeof rec !== 'object' || typeof rec.runId !== 'string')) {
    // A damaged record might belong to the current attempt. Its snapshot
    // already includes the new flakes and cannot safely establish a baseline.
    warnings.push('recorded baseline unreadable; treating this as a first run');
  } else if (runId !== '' && rec?.runId === runId) {
    if (validBaselineEntry(rec)) {
      return comparison(rec.previous, 'earlier-attempt', warnings, scoringVersionOf(rec));
    } else {
      warnings.push('recorded baseline unreadable; treating this as a first run');
    }
  } else {
    const earlier =
      runId !== '' && Array.isArray(rec?.recent)
        ? rec.recent.find((entry) => validBaselineEntry(entry) && entry.runId === runId)
        : undefined;
    if (earlier)
      return comparison(earlier.previous, 'earlier-attempt', warnings, scoringVersionOf(earlier));
    const snap = readJson(snapshotPath(storeDir));
    if (snap?.ok && usableVerdicts(snap.value)) {
      previous = snap.value;
      source = 'snapshot';
    } else if (snap !== null) {
      warnings.push('previous verdict snapshot unreadable — treating this as a first run');
    }
  }
  return comparison(previous, source, warnings);
}

/**
 * Persist the baseline this run compared against, next to the snapshot, so
 * later attempts / jobs of the same run reuse it (see resolveBaseline). Call
 * when writing the fresh snapshot, before the cache is saved.
 */
export function recordBaseline(
  storeDir: string,
  runId: string,
  previous: BaselineVerdict[] | null,
  file = baselinePath(storeDir),
  keepRecent = 0,
  scoringVersion: number = SCORING_VERSION,
): void {
  if (runId === '') return;
  mkdirSync(path.dirname(file), { recursive: true });
  const record: BaselineFile = { runId, scoringVersion, previous: compactBaseline(previous) };
  if (keepRecent > 0) {
    const saved = readJson(file);
    if (saved?.ok && validBaselineEntry(saved.value)) {
      const prior = saved.value as BaselineFile;
      const recent = [
        prior,
        ...(Array.isArray(prior.recent) ? prior.recent.filter(validBaselineEntry) : []),
      ];
      record.recent = recent
        .filter((entry) => entry.runId !== runId)
        .slice(0, keepRecent)
        .map((entry) => ({
          runId: entry.runId,
          scoringVersion: scoringVersionOf(entry),
          previous: compactBaseline(entry.previous),
        }));
    }
  }
  writeJsonAtomically(file, record);
}

/**
 * The previous verdict snapshot for the new-flake diff, or null when there is
 * none. A corrupt or wrongly-shaped snapshot is ignored WITH a warning (QA
 * CLI-29): silently treating it as "no baseline" made every flake NEW, and a
 * non-array crashed the diff with a TypeError. Entries that are not
 * verdict-shaped are dropped.
 */
function readLegacySnapshot(file: string, warnings: string[]): BaselineVerdict[] | null {
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    warnings.push(
      `ignoring unreadable verdict snapshot ${file} (${(err as Error).message}) — no baseline this run, every current flake counts as new; it is rewritten below`,
    );
    return null;
  }
  if (!Array.isArray(parsed)) {
    warnings.push(
      `ignoring verdict snapshot ${file}: expected an array — no baseline this run, every current flake counts as new; it is rewritten below`,
    );
    return null;
  }
  return parsed.filter(
    (v): v is BaselineVerdict =>
      typeof v === 'object' &&
      v !== null &&
      typeof (v as TestVerdict).testId === 'string' &&
      typeof (v as BaselineVerdict).classification === 'string' &&
      Number.isFinite((v as BaselineVerdict).flakeScore),
  );
}

const GITLAB_BASELINE = /^gitlab-[a-f0-9]{64}$/;

function pruneWorkflowBaselines(dir: string, maxRuns: number, runId: string): void {
  const gitlab = GITLAB_BASELINE.test(runId);
  const baselines = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map(({ name }) => name.slice(0, -5))
    .filter((name) => (gitlab ? GITLAB_BASELINE.test(name) : /^\d+$/.test(name)));
  if (baselines.length <= maxRuns) return;

  let sorted: string[];
  if (gitlab) {
    const older = baselines
      .filter((name) => name !== runId)
      .map((name) => ({ name, modified: statSync(path.join(dir, `${name}.json`)).mtimeMs }));
    older.sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
    sorted = [runId, ...older.map(({ name }) => name)];
  } else {
    sorted = baselines.sort((a, b) => b.length - a.length || b.localeCompare(a));
  }
  for (const name of sorted.slice(maxRuns)) rmSync(path.join(dir, `${name}.json`), { force: true });
}

/** Read the comparison, classify fresh history, and advance the snapshot under one lock. */
export function updateVerdictState(
  options: { storeDir: string; runId: string; source: 'action' | 'cli'; maxRuns: number },
  records: readonly RunRecord[],
  classify: (records: RunRecord[]) => TestVerdict[],
): { baseline: Baseline; verdicts: TestVerdict[]; history: RunRecord[]; warnings: string[] } {
  const { storeDir, runId, source, maxRuns } = options;
  const store = new HistoryStore(storeDir);
  const snapshot = snapshotPath(storeDir);
  const gitlab = GITLAB_BASELINE.test(runId);
  const cliDirectory = path.join(storeDir, 'ci-baselines', gitlab ? 'gitlab' : '');
  return store.commitVerdicts(
    records,
    maxRuns,
    () => {
      const recordedFile =
        source === 'action'
          ? baselinePath(storeDir)
          : gitlab || /^\d+$/.test(runId)
            ? path.join(cliDirectory, `${runId}.json`)
            : undefined;
      const warnings: string[] = [];
      const baseline: Baseline = recordedFile
        ? resolveBaseline(storeDir, runId, recordedFile)
        : comparison(readLegacySnapshot(snapshot, warnings), 'none', warnings);
      // A failing baseline write must leave this batch invisible to other runs.
      if (recordedFile && baseline.source !== 'earlier-attempt') {
        recordBaseline(
          storeDir,
          runId,
          baseline.previous,
          recordedFile,
          source === 'action' ? maxRuns - 1 : 0,
          baseline.incompatibleScoringVersion,
        );
        if (source === 'cli') pruneWorkflowBaselines(cliDirectory, maxRuns, runId);
      }
      return baseline;
    },
    (baseline, history, warnings) => {
      const verdicts = classify(history);
      return {
        snapshot: JSON.stringify(verdicts.map((v) => ({ ...v, scoringVersion: SCORING_VERSION }))),
        result: {
          // Both the gate and PR/MR comments must use the same fresh comparison.
          baseline: baseline.incompatibleScoringVersion
            ? { ...baseline, previous: verdicts }
            : baseline,
          verdicts,
          history,
          warnings,
        },
      };
    },
  );
}
