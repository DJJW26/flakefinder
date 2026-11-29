import path from 'node:path';
import type { Command } from 'commander';
import { detectRunner } from '../../config.js';
import { classifyAll } from '../../engine/classify.js';
import {
  ambiguousQuarantineName,
  exclusionArgs,
  QuarantineManager,
} from '../../quarantine/manager.js';
import { escapeControlChars } from '../../report/text.js';
import { runnerCatalog } from '../../runner/catalog.js';
import { type Globals, resolveCfg, storeFor } from '../context.js';

/** Untrusted text (test names, ids, reasons) made safe for a terminal line. */
const esc = escapeControlChars;

export function registerQuarantine(
  program: Command,
  globals: () => Globals,
  setExitCode: (code: number) => void,
): void {
  program
    .command('quarantine')
    .description('manage the quarantine list (tests excluded from runs)')
    .argument('<action>', 'list | add | remove | prune')
    .argument('[testId]', 'testId for add/remove')
    .option('--reason <text>', 'reason recorded with the entry', 'flaky')
    .action((action: string, testId: string | undefined, opts: { reason: string }) => {
      const g = globals();
      const cfg = resolveCfg(g);
      const qPath = path.resolve(g.cwd, cfg.quarantineFile);
      const qm = new QuarantineManager(qPath);

      if (action === 'list') {
        const entries = qm.list();
        if (entries.length === 0) {
          console.log('quarantine is empty');
          return;
        }
        console.log(`${entries.length} quarantined test(s):`);
        for (const e of entries) {
          // hand-edited files and --reason may carry ESC/CR/LF — never echo raw
          console.log(
            `  ${esc(e.testId)}  ${esc(e.suite)} :: ${esc(e.name)}  (score ${e.flakeScore}, ${esc(String(e.reason))})`,
          );
        }
        const runner = cfg.runner === 'auto' ? detectRunner(g.cwd) : cfg.runner;
        if (runnerCatalog[runner].quarantine === 'none') {
          console.log(
            `note: runner "${runner}" has no per-test exclusion — entries are informational only`,
          );
        } else if (runner === 'mocha') {
          console.log('next run will apply quarantine alongside your Mocha filters');
        } else {
          console.log(`next run will add: ${esc(exclusionArgs(runner, entries, g.cwd).join(' '))}`);
        }
        return;
      }

      if (action === 'add') {
        if (!testId) {
          console.error('flakefinder: quarantine add requires a testId (see flakefinder report)');
          setExitCode(2);
          return;
        }
        const history = storeFor(g, cfg).runs();
        const verdicts = classifyAll(history, cfg);
        const v = verdicts.find((x) => x.testId === testId);
        if (!v) {
          // a lookup miss, not a usage error: exit 1 (documented)
          console.error(
            `flakefinder: testId ${esc(testId)} not in history — run "flakefinder report --format json" to list testIds`,
          );
          setExitCode(1);
          return;
        }
        const runner = cfg.runner === 'auto' ? detectRunner(g.cwd) : cfg.runner;
        if (
          runnerCatalog[runner].quarantine === 'names' &&
          ambiguousQuarantineName([v.name], history)
        ) {
          console.error(
            `flakefinder: quarantine cannot exclude ${JSON.stringify(v.name)} in only one file or report scope with ${runner}`,
          );
          setExitCode(2);
          return;
        }
        qm.add({
          testId,
          suite: v.suite,
          name: v.name,
          reason: opts.reason,
          quarantinedAt: new Date().toISOString(),
          flakeScore: v.flakeScore,
        });
        qm.save();
        console.log(
          `quarantined ${esc(v.suite)} :: ${esc(v.name)} (${v.classification}, score ${v.flakeScore})`,
        );
        console.log(`quarantine list: ${qPath}`);
        return;
      }

      if (action === 'remove') {
        if (!testId) {
          console.error('flakefinder: quarantine remove requires a testId');
          setExitCode(2);
          return;
        }
        if (qm.remove(testId)) {
          qm.save();
          console.log(`removed ${esc(testId)} from quarantine`);
        } else {
          console.error(`flakefinder: ${esc(testId)} is not quarantined`);
          setExitCode(1);
        }
        return;
      }

      if (action === 'prune') {
        const runs = storeFor(g, cfg).runs();
        const removed = qm.prune(classifyAll(runs, cfg), runs);
        if (removed.length === 0) {
          // no write: an empty history must not create the quarantine file
          console.log('nothing to prune');
          return;
        }
        qm.save();
        console.log(`pruned ${removed.length} entr${removed.length === 1 ? 'y' : 'ies'}:`);
        for (const e of removed) console.log(`  ${esc(e.suite)} :: ${esc(e.name)}`);
        return;
      }

      console.error(
        `flakefinder: unknown quarantine action "${esc(action)}" (list|add|remove|prune)`,
      );
      setExitCode(2);
    });
}
