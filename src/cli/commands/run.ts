import type { Command } from 'commander';
import { TIMEOUT_MAX_SECONDS } from '../../config.js';
import { renderTerminal } from '../../report/terminal.js';
import { runLive } from '../../runner/wrap.js';
import type { FlakefinderConfig } from '../../types.js';
import { shouldColor } from '../color.js';
import { flagInt, type Globals, resolveCfg } from '../context.js';

/** Engine/config bounds the flags share (config.ts validates the same ranges). */
const RETRIES_MAX = 10;

export function registerRun(
  program: Command,
  globals: () => Globals,
  setExitCode: (code: number) => void,
): void {
  program
    .command('run')
    .description('run a test command with automatic retry-based flake detection')
    .allowUnknownOption()
    .option('-R, --retries <n>', 'extra attempts after the first (default: config.liveRetries)')
    .option('--fail-on-flake', 'exit non-zero when flakes (not just failures) are detected')
    .option('--no-quarantine', 'run everything, ignoring the quarantine list')
    .option(
      '--retry-mode <mode>',
      'auto (targeted re-runs when possible) | failed (force targeted) | full (always re-run everything)',
    )
    .option(
      '--timeout <seconds>',
      'kill the attempt after N seconds (default: config timeoutSeconds, itself unlimited)',
    )
    .argument('<command...>', 'the test command, placed after --')
    .action(
      async (
        command: string[],
        opts: {
          retries?: string;
          failOnFlake?: boolean;
          quarantine?: boolean;
          retryMode?: string;
          timeout?: string;
        },
      ) => {
        const g = globals();
        let retries: number | undefined;
        if (opts.retries != null) {
          const n = flagInt('run -R/--retries', opts.retries, 0, RETRIES_MAX);
          if (n === null) {
            setExitCode(2);
            return;
          }
          retries = n;
        }
        if (opts.retryMode != null && !['auto', 'failed', 'full'].includes(opts.retryMode)) {
          console.error(
            `flakefinder: --retry-mode must be auto|failed|full (got "${opts.retryMode}")`,
          );
          setExitCode(2);
          return;
        }
        const overrides: Partial<FlakefinderConfig> = {};
        if (opts.failOnFlake) overrides.failOnFlakes = true;
        if (retries != null) overrides.liveRetries = retries;
        if (opts.retryMode != null) {
          overrides.retryMode = opts.retryMode as FlakefinderConfig['retryMode'];
        }
        if (opts.timeout != null) {
          const seconds = flagInt(
            'run --timeout',
            opts.timeout,
            1,
            TIMEOUT_MAX_SECONDS,
            ' (seconds)',
          );
          if (seconds === null) {
            setExitCode(2);
            return;
          }
          overrides.timeoutSeconds = seconds;
        }
        const cfg = resolveCfg(g, overrides);
        // runLive keeps its HistoryStore private: collect what it warns about
        // (corrupt lines, busy prune skipped, …) and show it after the report
        const storeWarnings: string[] = [];
        const color = shouldColor(g.color, process.stdout);
        const result = await runLive(command, cfg, {
          retries: retries ?? cfg.liveRetries,
          cwd: g.cwd,
          applyQuarantine: opts.quarantine !== false,
          color,
          onStoreWarning: (warning) => storeWarnings.push(warning),
        });
        const printRunStoreWarnings = (): void => {
          for (const w of new Set(storeWarnings)) console.warn(`flakefinder: ${w}`);
        };
        if (result.finalExitCode === 2 && result.attempts.length === 0) {
          // the command could not be started — runLive already said why; a
          // "no test history yet" report here would only mislead
          printRunStoreWarnings();
          setExitCode(2);
          return;
        }
        console.log(
          renderTerminal(result.verdicts, {
            color,
            flakesOnly: false,
          }),
        );
        printRunStoreWarnings();
        setExitCode(result.finalExitCode);
      },
    );
}
