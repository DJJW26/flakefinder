import { SCORING_VERSION } from '../engine/scoring-version.js';
import type { ResolvedConfig, TestVerdict } from '../types.js';
import { FLAKEFINDER_VERSION } from '../types.js';
import { redact } from '../util/redact.js';

/**
 * Version of the JSON report's shape. Bumped only on a breaking change
 * (a field removed, renamed or retyped); new fields are added without a bump,
 * so consumers should ignore keys they do not know.
 */
export const JSON_SCHEMA_VERSION = 1;

export interface JsonResult {
  schemaVersion: typeof JSON_SCHEMA_VERSION;
  scoringVersion: typeof SCORING_VERSION;
  generatedAt: string;
  evaluatedAt?: string;
  flakefinderVersion: string;
  config: ResolvedConfig;
  verdicts: TestVerdict[];
}

function redactScopes(scopes: Record<string, string>): Record<string, string> {
  const entries = Object.entries(scopes).map(([glob, scope]) => ({
    glob,
    safeGlob: redact(glob),
    safeScope: redact(scope),
  }));
  // Keep unchanged keys even if a redacted glob would otherwise take their place.
  const used = new Set(
    entries.filter(({ glob, safeGlob }) => glob === safeGlob).map(({ glob }) => glob),
  );
  return Object.fromEntries(
    entries.map(({ glob, safeGlob, safeScope }) => {
      if (glob === safeGlob) return [glob, safeScope];

      let key = safeGlob;
      let suffix = 2;
      while (used.has(key)) key = `${safeGlob}#${suffix++}`;
      used.add(key);
      return [key, safeScope];
    }),
  );
}

function exportConfig(cfg: ResolvedConfig): ResolvedConfig {
  return {
    reports: cfg.reports.map(redact),
    storeDir: redact(cfg.storeDir),
    maxRuns: cfg.maxRuns,
    minRuns: cfg.minRuns,
    liveRetries: cfg.liveRetries,
    flakeScoreThreshold: cfg.flakeScoreThreshold,
    slowThresholdMs: cfg.slowThresholdMs,
    slowMultiplier: cfg.slowMultiplier,
    quarantineFile: redact(cfg.quarantineFile),
    runner: cfg.runner,
    failOnFlakes: cfg.failOnFlakes,
    retryMode: cfg.retryMode,
    timeoutSeconds: cfg.timeoutSeconds,
    ...(cfg.reportScopes === undefined ? {} : { reportScopes: redactScopes(cfg.reportScopes) }),
  };
}

/**
 * Machine format (`report --format json`, `ci`'s flakefinder-report.json,
 * the Action's `report-json` output). Free-text fields are redacted — this
 * file routinely leaves the machine as a CI artifact.
 */
export function renderJson(
  verdicts: TestVerdict[],
  cfg: ResolvedConfig,
  evaluatedAt?: number,
): string {
  const payload: JsonResult = {
    schemaVersion: JSON_SCHEMA_VERSION,
    scoringVersion: SCORING_VERSION,
    generatedAt: new Date().toISOString(),
    ...(evaluatedAt === undefined ? {} : { evaluatedAt: new Date(evaluatedAt).toISOString() }),
    flakefinderVersion: FLAKEFINDER_VERSION,
    config: exportConfig(cfg),
    verdicts: verdicts.map((v) => {
      const name = redact(v.name);
      const suite = redact(v.suite);
      const file = v.file === undefined ? undefined : redact(v.file);
      const reportScope = v.reportScope === undefined ? undefined : redact(v.reportScope);
      const lastMessage = v.lastMessage ? redact(v.lastMessage) : v.lastMessage;
      const environments = v.environments?.map((entry) => ({
        ...entry,
        environment: entry.environment === null ? null : redact(entry.environment),
      }));
      if (
        name === v.name &&
        suite === v.suite &&
        file === v.file &&
        reportScope === v.reportScope &&
        lastMessage === v.lastMessage &&
        environments === undefined
      )
        return v;
      return {
        ...v,
        name,
        suite,
        file,
        reportScope,
        lastMessage,
        ...(environments === undefined ? {} : { environments }),
      };
    }),
  };
  return JSON.stringify(payload, null, 2);
}
