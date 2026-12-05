import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { loadConfig, readConfigFile, resolveConfig } from '../config.js';
import { HistoryStore } from '../store/history-store.js';
import type { FlakefinderConfig, ResolvedConfig } from '../types.js';
import { parseStrictInt } from '../util/strict-int.js';

export interface Globals {
  config?: string;
  cwd: string;
  color: boolean;
}

export function resolveCfg(g: Globals, overrides: Partial<FlakefinderConfig> = {}): ResolvedConfig {
  if (g.config) {
    // --config is relative to --cwd, like every other path argument (CLI-25)
    return resolveConfig(readConfigFile(path.resolve(g.cwd, g.config)), overrides);
  }
  const { config } = loadConfig(g.cwd);
  return resolveConfig(config, overrides);
}

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/**
 * Commit SHA for existing reports: the CI system's own variable wins —
 * GitHub's GITHUB_SHA, GitLab's CI_COMMIT_SHA — because a CI checkout may be
 * shallow, detached, or have no git at all, and HEAD can differ from the sha
 * the pipeline is reporting on. Falls back to `git rev-parse HEAD`.
 */
export function ciCommitSha(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  for (const key of ['GITHUB_SHA', 'CI_COMMIT_SHA']) {
    const v = env[key]?.trim();
    if (v && SHA_RE.test(v)) return v.toLowerCase();
  }
  const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  return git.status === 0 ? git.stdout.trim() : undefined;
}

export function storeFor(g: Globals, cfg: ResolvedConfig): HistoryStore {
  return new HistoryStore(path.resolve(g.cwd, cfg.storeDir));
}

/**
 * Store problems (unreadable file, corrupt lines, newer format) go to stderr:
 * otherwise a broken store reads as "no history yet". Call after a read.
 */
export function printStoreWarnings(store: HistoryStore): void {
  for (const w of store.warnings) console.warn(`flakefinder: ${w}`);
}

/**
 * Validates an integer flag (QA A7/A8). On failure prints an error naming the
 * flag and the accepted range and returns null — the caller sets exit 2. Runs
 * BEFORE resolveConfig so a bad override is blamed on the flag, not the config.
 */
export function flagInt(
  flag: string,
  value: string,
  min: number,
  max: number,
  unit = '',
): number | null {
  const n = parseStrictInt(value, min, max);
  if (n === null) {
    console.error(`flakefinder: ${flag} must be an integer ${min}–${max}${unit} (got ${value})`);
  }
  return n;
}
