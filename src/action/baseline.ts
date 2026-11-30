import { createHash } from 'node:crypto';
import type { GithubContext } from './github.js';

export { baselinePath, recordBaseline, resolveBaseline } from '../store/baseline-store.js';

export const CACHE_KEY_PREFIX = 'flakefinder-history-';

/** What distinguishes one history stream from another within a repository. */
export interface CacheScope {
  /** Working directory relative to the workspace (posix separators). */
  workingDirectory: string;
  /** The `history-key` input — e.g. `${{ matrix.node }}` for matrix legs. */
  historyKey: string;
}

/**
 * Short, stable id of one history stream: job + working directory +
 * history-key. Two flakefinder steps (monorepo packages) or matrix legs
 * with distinct history-keys get separate caches instead of overwriting or
 * inheriting each other's history.
 */
export function cacheLeg(job: string, scope: CacheScope): string {
  return createHash('sha256')
    .update(`${job}\0${scope.workingDirectory}\0${scope.historyKey}`)
    .digest('hex')
    .slice(0, 8);
}

/**
 * Cache keys for the history store.
 *
 * Saves are keyed per stream and run ATTEMPT: cache entries are immutable,
 * so a re-run that reused the first attempt's key could never save, and its
 * history was silently dropped. Restores go by prefix — this stream's most
 * recent entry on this branch (falling back to the base/default branch).
 * Prefer the run's own previous attempt even if another run finished later.
 */
export function cacheKeys(
  gh: Pick<GithubContext, 'sha' | 'runId' | 'runAttempt' | 'job'>,
  scope: CacheScope = { workingDirectory: '.', historyKey: '' },
): {
  leg: string;
  saveKey: string;
  restoreKeys: string[];
} {
  const leg = cacheLeg(gh.job, scope);
  const parts = [gh.sha, gh.runId, gh.runAttempt].filter((p) => p !== '');
  return {
    leg,
    saveKey: `${CACHE_KEY_PREFIX}${leg}-${parts.join('-')}`,
    restoreKeys: [
      ...(gh.runId && Number(gh.runAttempt) > 1
        ? [`${CACHE_KEY_PREFIX}${leg}-${gh.sha}-${gh.runId}-`]
        : []),
      `${CACHE_KEY_PREFIX}${leg}-`,
    ],
  };
}
