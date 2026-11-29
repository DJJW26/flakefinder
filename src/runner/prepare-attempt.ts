import { rmSync } from 'node:fs';
import type { RetryMode, RunnerKind } from '../types.js';
import { failedOnlyArgs } from './adapters.js';
import { createMochaFilter } from './mocha-adapter.js';
import { pytestCacheDisabled, setUpExactDeselect } from './pytest-adapter.js';

/** Leave room for wrappers and quoting on supported command lines. */
export const SELECTOR_BUDGET_CHARS = process.platform === 'win32' ? 6000 : 32_768;

/** Prepare runner flags, environment and plugin resources for one live invocation. */
export function createAttemptAdapter(
  runner: Exclude<RunnerKind, 'auto'>,
  command: string[],
  cwd: string,
  quarantineFlags: string[],
) {
  const exact = runner === 'pytest' ? setUpExactDeselect(quarantineFlags) : null;
  const mocha = runner === 'mocha' ? createMochaFilter() : undefined;

  return {
    prepare(failed: string[] | undefined, quarantined: string[], mode: RetryMode) {
      let args = quarantineFlags;
      let note = '';
      let warning: string | undefined;
      if (failed !== undefined && mode !== 'full') {
        const cacheDisabled =
          runner === 'pytest' && failed.length > 0 && pytestCacheDisabled(command, cwd);
        let targeted = cacheDisabled ? null : failedOnlyArgs(runner, failed, quarantined);
        if (runner === 'pytest' && targeted) targeted = [...quarantineFlags, ...targeted];
        const chars = targeted?.reduce((n, arg) => n + arg.length + 1, 0) ?? 0;
        if (targeted && chars > SELECTOR_BUDGET_CHARS) {
          note = `full re-run (${failed.length} failures: selector would be ${chars} chars, over the ${SELECTOR_BUDGET_CHARS}-char budget)`;
        } else if (targeted) {
          args = targeted;
          note = `targeted: re-running ${failed.length} failed test(s)`;
        } else if (failed.length === 0) {
          note = 'full re-run (no failures recorded)';
        } else if (cacheDisabled) {
          note = 'full re-run (-p no:cacheprovider disables pytest --lf)';
        } else {
          if (mode === 'failed') {
            warning = `flakefinder: no targeted-rerun adapter for runner "${runner}" — falling back to a full re-run`;
          }
          note = 'full re-run (no targeted adapter)';
        }
      }
      return { args: mocha?.prepare(args) ?? args, env: exact?.env, note, warning };
    },
    cleanup(): void {
      if (exact) rmSync(exact.dir, { recursive: true, force: true });
      mocha?.cleanup();
    },
  };
}
