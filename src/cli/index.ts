import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import { CONFIG_FILE_NAME, detectRunner } from '../config.js';
import { runDoctor } from '../doctor.js';
import { classifyAll } from '../engine/classify.js';
import { summarizeRuns } from '../engine/runs.js';
import { renderDashboard } from '../report/html.js';
import { renderJson } from '../report/json.js';
import { renderMarkdown } from '../report/markdown.js';
import { renderTerminal } from '../report/terminal.js';
import { escapeControlChars } from '../report/text.js';
import type { FlakefinderConfig, ResolvedConfig, RunnerKind, TestVerdict } from '../types.js';
import { FLAKEFINDER_VERSION } from '../types.js';
import { shouldColor } from './color.js';
import { registerCi } from './commands/ci.js';
import { registerIngest } from './commands/ingest.js';
import { registerQuarantine } from './commands/quarantine.js';
import { registerRun } from './commands/run.js';
import { flagInt, type Globals, printStoreWarnings, resolveCfg, storeFor } from './context.js';
import { openInBrowser } from './open.js';

const PROBLEM_ALWAYS: string[] = ['flaky-confirmed', 'flaky-retry', 'failing', 'new-failure'];

/**
 * --cwd must name an existing directory: a typo used to make `report` print
 * "no history yet" (exit 0) and `init`/`ingest` die with a raw ENOENT.
 */
function checkCwd(dir: string): void {
  let isDir = false;
  try {
    isDir = statSync(dir).isDirectory();
  } catch {
    throw new Error(`--cwd ${dir} does not exist`);
  }
  if (!isDir) throw new Error(`--cwd ${dir} is not a directory`);
}

function filterVerdicts(
  verdicts: TestVerdict[],
  opts: { all?: boolean; threshold?: number },
  cfg: ResolvedConfig,
): TestVerdict[] {
  if (opts.all) return verdicts;
  const threshold = opts.threshold ?? cfg.flakeScoreThreshold;
  return verdicts.filter((v) => {
    if (PROBLEM_ALWAYS.includes(v.classification)) return true;
    if (v.classification === 'flaky-suspected') return v.flakeScore >= threshold;
    return false;
  });
}

function defaultReportsFor(runner: RunnerKind): string[] {
  switch (runner) {
    case 'pytest':
      return ['junit*.xml'];
    case 'jest':
      return ['junit.xml', 'test-results/junit*.xml'];
    case 'mocha':
      return ['test-results/report.json', 'mocha-report.json'];
    case 'go':
      return ['test-output.jsonl'];
    default:
      return [];
  }
}

function printSetupHints(runner: RunnerKind): void {
  const hint: Record<RunnerKind, string> = {
    auto: '  configure "reports" globs in flakefinder.config.json',
    pytest: `  pytest: ensure reports are written, e.g. in pytest.ini:\n    [pytest]\n    addopts = --junitxml=junit.xml`,
    jest: `  jest: add the jest-junit reporter (npm i -D jest-junit), jest.config:\n    reporters: ['default', ['jest-junit', { outputDirectory: '.', outputName: 'junit.xml' }]]`,
    mocha: `  mocha: emit JSON reports:\n    mocha --reporter json --reporter-options output=test-results/report.json`,
    go: `  go: write the JSON stream to the expected file:\n    go test -json ./... > test-output.jsonl`,
    generic: '  configure "reports" globs in flakefinder.config.json',
  };
  console.log(
    `\nnext step — make your runner emit machine-readable reports:\n${hint[runner] ?? hint.generic}`,
  );
}

/**
 * True unless argv holds nothing but the value-taking global options and
 * --no-color. Anything else (a command, -h/-V, an unknown flag) is left to
 * commander.
 */
function hasCommand(argv: string[]): boolean {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--config' || a === '--cwd') {
      if (i + 1 === argv.length) return true; // let commander report the missing value
      i++;
      continue;
    }
    if (a.startsWith('--config=') || a.startsWith('--cwd=') || a === '--no-color') continue;
    return true;
  }
  return false;
}

export async function main(argv: string[]): Promise<number> {
  let exitCode = 0;
  const setExitCode = (code: number): void => {
    exitCode = code;
  };
  const program = new Command();

  program
    .name('flakefinder')
    .description('Detect, track, and quarantine flaky tests — locally and in CI.')
    .version(FLAKEFINDER_VERSION)
    .option('--config <path>', 'explicit path to flakefinder.config.json')
    .option('--cwd <dir>', 'working directory (where config/reports live; default: .)')
    .option(
      '--no-color',
      'disable ANSI colors (also off with NO_COLOR or when output is not a terminal)',
    )
    .exitOverride()
    // every command resolves paths against --cwd: validate it once, up front
    .hook('preAction', () => {
      checkCwd(globals().cwd);
    });

  const globals = (): Globals => {
    const o = program.opts<{ config?: string; cwd?: string; color?: boolean }>();
    return { config: o.config, cwd: path.resolve(o.cwd ?? '.'), color: o.color !== false };
  };

  program
    .command('init')
    .description('detect your test runner and create flakefinder.config.json')
    .option('--force', 'overwrite an existing config')
    .option(
      '--runner <runner>',
      'explicit runner: pytest|jest|mocha|go|generic (auto = detect, the default)',
    )
    .action((opts: { force?: boolean; runner?: RunnerKind }) => {
      const g = globals();
      const RUNNERS: readonly string[] = ['auto', 'pytest', 'jest', 'mocha', 'go', 'generic'];
      if (opts.runner != null && !RUNNERS.includes(opts.runner)) {
        console.error(
          `flakefinder: --runner must be one of ${RUNNERS.join('|')} (got "${opts.runner}")`,
        );
        exitCode = 2;
        return;
      }
      // `--runner auto` means "detect", exactly like omitting the flag — it
      // used to write runner "auto" with an empty reports list (QA CLI-28)
      const explicit = opts.runner === 'auto' ? undefined : opts.runner;
      const runner: RunnerKind = explicit ?? detectRunner(g.cwd);
      if (runner === 'generic' && !explicit) {
        console.error(
          'flakefinder: could not detect a test runner — re-run with --runner <pytest|jest|mocha|go|generic>',
        );
        exitCode = 2;
        return;
      }
      const configPath = path.join(g.cwd, CONFIG_FILE_NAME);
      if (existsSync(configPath) && !opts.force) {
        console.error(`flakefinder: ${configPath} already exists (use --force to overwrite)`);
        exitCode = 2;
        return;
      }
      const cfg: FlakefinderConfig = { reports: defaultReportsFor(runner), runner };
      writeFileSync(configPath, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
      console.log(`created ${configPath} (runner: ${runner})`);
      printSetupHints(runner);
    });

  registerRun(program, globals, setExitCode);

  registerIngest(program, globals, setExitCode);

  program
    .command('report')
    .description('show flake verdicts from accumulated history')
    .option('--format <fmt>', 'table | json | md', 'table')
    .option('--flakes-only', 'problem classes only')
    .option('--all', 'include passing/skipped/gone entries')
    .option('--threshold <n>', 'minimum score for suspected flakes', undefined)
    .action((opts: { format: string; flakesOnly?: boolean; all?: boolean; threshold?: string }) => {
      const g = globals();
      let threshold: number | undefined;
      if (opts.threshold != null) {
        const n = flagInt('report --threshold', opts.threshold, 0, 100);
        if (n === null) {
          exitCode = 2;
          return;
        }
        threshold = n;
      }
      const cfg = resolveCfg(g);
      const store = storeFor(g, cfg);
      const verdicts = classifyAll(store.runs(), cfg, (message) =>
        console.warn(`flakefinder: ${message}`),
      );
      printStoreWarnings(store);
      if (opts.format === 'json') {
        console.log(renderJson(verdicts, cfg));
        return;
      }
      if (opts.format === 'md') {
        console.log(
          renderMarkdown(filterVerdicts(verdicts, { all: opts.all, threshold }, cfg), {
            flakesOnly: !opts.all,
            allRows: opts.all === true,
          }),
        );
        return;
      }
      if (opts.format !== 'table') {
        console.error(`flakefinder: unknown format "${opts.format}" (table|json|md)`);
        exitCode = 2;
        return;
      }
      console.log(
        renderTerminal(verdicts, {
          color: shouldColor(g.color, process.stdout),
          flakesOnly: opts.flakesOnly === true,
          allRows: opts.all === true,
          // table and md now agree: threshold gates suspected flakes; --all shows everything
          threshold: opts.all === true ? undefined : (threshold ?? cfg.flakeScoreThreshold),
        }),
      );
    });

  program
    .command('html')
    .description('generate the self-contained HTML dashboard')
    .option('-o, --out <file>', 'output file', 'flakefinder-report.html')
    .option('--open', 'open the dashboard in your browser')
    .action((opts: { out: string; open?: boolean }) => {
      const g = globals();
      if (opts.out.trim() === '') {
        console.error('flakefinder: html -o/--out needs a file path (got an empty string)');
        exitCode = 2;
        return;
      }
      const cfg = resolveCfg(g);
      const store = storeFor(g, cfg);
      const verdicts = classifyAll(store.runs(), cfg, (message) =>
        console.warn(`flakefinder: ${message}`),
      );
      printStoreWarnings(store);
      const runs = summarizeRuns(store.runs(), 50);
      const html = renderDashboard({
        generatedAt: new Date().toISOString(),
        flakefinderVersion: FLAKEFINDER_VERSION,
        verdicts,
        runs,
      });
      const out = path.resolve(g.cwd, opts.out);
      try {
        mkdirSync(path.dirname(out), { recursive: true }); // -o into a fresh directory just works
        writeFileSync(out, html, 'utf8');
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        console.error(
          `flakefinder: cannot write the dashboard to ${out}${e.code === 'EISDIR' ? ' — it is a directory' : ` (${e.code ?? e.message})`}`,
        );
        exitCode = 2;
        return;
      }
      console.log(
        `dashboard written → ${out} (${verdicts.length} tests, ${runs.length} ${runs.length === 1 ? 'run' : 'runs'})`,
      );
      if (opts.open) openInBrowser(out);
    });

  registerQuarantine(program, globals, setExitCode);

  registerCi(program, globals, setExitCode);

  program
    .command('doctor')
    .description('check the setup: config, runner, reports, history, git, quarantine')
    .action(() => {
      const g = globals();
      const { lines, ok } = runDoctor(g.cwd, { configPath: g.config });
      const tag = { ok: '[ok]  ', warn: '[warn]', fail: '[FAIL]', info: '[info]' };
      const color = shouldColor(g.color, process.stdout);
      for (const line of lines) {
        const code = line.status === 'fail' ? '31' : line.status === 'warn' ? '33' : null;
        const paint = (s: string): string => (color && code ? `\x1b[${code}m${s}\x1b[0m` : s);
        console.log(`${paint(tag[line.status])} ${line.message}`);
        if (line.hint) console.log(`        ${paint('→')} ${line.hint}`);
      }
      console.log(ok ? '' : 'doctor: problems found (see FAIL lines above)');
      exitCode = ok ? 0 : 1;
    });

  // explicit help command: commander's built-in one printed the general help
  // and exited 0 for `help nosuch`, hiding the typo (QA CLI-20)
  program.helpCommand(false);
  program
    .command('help')
    .description('display help for a command (or for flakefinder)')
    .argument('[command]', 'the command to describe')
    .action((name?: string) => {
      if (name == null) {
        program.outputHelp();
        return;
      }
      const sub = program.commands.find((c) => c.name() === name || c.aliases().includes(name));
      if (!sub) {
        console.error(
          `flakefinder: unknown command "${escapeControlChars(name)}" — run "flakefinder help" for the list`,
        );
        exitCode = 2;
        return;
      }
      sub.outputHelp();
    });

  program
    .command('version')
    .description('print the flakefinder version')
    .action(() => {
      console.log(FLAKEFINDER_VERSION);
    });

  // bare `flakefinder` (only global options): help on stdout, exit 0 — it is a
  // request for help, not a usage error (commander would print to stderr)
  if (!hasCommand(argv)) {
    program.outputHelp();
    return 0;
  }

  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (
      e.code === 'commander.help' ||
      e.code === 'commander.version' ||
      e.code === 'commander.helpDisplayed'
    ) {
      return 0;
    }
    // commander already printed its own `error: …` line for usage errors
    // (unknown command/option, missing argument) — printing again doubled it
    if (e.code?.startsWith('commander.')) return 2;
    console.error(`flakefinder: ${e.message ?? 'unknown error'}`);
    return 2;
  }
  return exitCode;
}
