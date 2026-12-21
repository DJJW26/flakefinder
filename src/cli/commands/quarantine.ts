import path from 'node:path';
import type { Command } from 'commander';
import { detectRunner } from '../../config.js';
import { classifyAll } from '../../engine/classify.js';
import {
  ambiguousQuarantineName,
  exclusionArgs,
  isQuarantineActive,
  QuarantineManager,
} from '../../quarantine/manager.js';
import { escapeControlChars } from '../../report/text.js';
import { runnerCatalog } from '../../runner/catalog.js';
import { parseIsoTimestamp } from '../../util/iso-timestamp.js';
import { type Globals, resolveCfg, storeFor } from '../context.js';

/** Untrusted text (test names, ids, reasons) made safe for a terminal line. */
const esc = escapeControlChars;

interface QuarantineOptions {
  reason: string;
  owner?: string;
  issue?: string;
  expires?: string;
}

function isIssueLink(value: string): boolean {
  if (!/^https?:\/\/[^\s/]/i.test(value) || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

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
    .option('--owner <text>', 'person or team responsible for the quarantined test')
    .option('--issue <url>', 'HTTP or HTTPS link to the tracking issue')
    .option('--expires <ISO>', 'stop excluding the test at this date and time with a timezone')
    .action((action: string, testId: string | undefined, opts: QuarantineOptions, cmd: Command) => {
      if (action !== 'list' && action !== 'add' && action !== 'remove' && action !== 'prune') {
        console.error(
          `flakefinder: unknown quarantine action "${esc(action)}" (list|add|remove|prune)`,
        );
        setExitCode(2);
        return;
      }
      if (action === 'add' && !testId) {
        console.error('flakefinder: quarantine add requires a testId (see flakefinder report)');
        setExitCode(2);
        return;
      }
      if (action === 'remove' && !testId) {
        console.error('flakefinder: quarantine remove requires a testId');
        setExitCode(2);
        return;
      }
      if ((action === 'list' || action === 'prune') && testId !== undefined) {
        console.error(`flakefinder: quarantine ${action} does not accept a testId`);
        setExitCode(2);
        return;
      }
      for (const key of ['reason', 'owner', 'issue', 'expires']) {
        if (action !== 'add' && cmd.getOptionValueSource(key) === 'cli') {
          console.error(`flakefinder: --${key} is only valid for quarantine add`);
          setExitCode(2);
          return;
        }
      }
      const owner = opts.owner?.trim();
      if (owner === '') {
        console.error('flakefinder: --owner must be non-empty');
        setExitCode(2);
        return;
      }
      if (opts.issue !== undefined && !isIssueLink(opts.issue)) {
        console.error('flakefinder: --issue must be an HTTP or HTTPS URL without credentials');
        setExitCode(2);
        return;
      }
      const deadline = opts.expires === undefined ? undefined : parseIsoTimestamp(opts.expires);
      if (opts.expires !== undefined && deadline === undefined) {
        console.error('flakefinder: --expires needs an ISO 8601 timestamp with a timezone');
        setExitCode(2);
        return;
      }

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
        const now = Date.now();
        const active = qm.active(now);
        const expired = entries.length - active.length;
        console.log(
          `${active.length} quarantined test(s)${expired ? `, ${expired} expired` : ''}:`,
        );
        for (const e of entries) {
          const details = [
            e.owner && `owner: ${esc(String(e.owner))}`,
            e.issue && `issue: ${esc(String(e.issue))}`,
            e.expiresAt && `${isQuarantineActive(e, now) ? 'expires' : 'expired'}: ${e.expiresAt}`,
          ].filter(Boolean);
          // hand-edited files and --reason may carry ESC/CR/LF — never echo raw
          console.log(
            [
              `  ${esc(e.testId)}  ${esc(e.suite)} :: ${esc(e.name)}  (score ${e.flakeScore}, ${esc(String(e.reason))})`,
              ...details,
            ].join('  '),
          );
        }
        if (active.length === 0) return;
        const runner = cfg.runner === 'auto' ? detectRunner(g.cwd) : cfg.runner;
        if (runnerCatalog[runner].quarantine === 'none') {
          console.log(
            `note: runner "${runner}" has no per-test exclusion — entries are informational only`,
          );
        } else if (runner === 'mocha') {
          console.log('next run will apply quarantine alongside your Mocha filters');
        } else {
          console.log(`next run will add: ${esc(exclusionArgs(runner, active, g.cwd).join(' '))}`);
        }
        return;
      }

      if (action === 'add') {
        const id = testId!; // Validated before opening the store.
        const history = storeFor(g, cfg).runs();
        const verdicts = classifyAll(history, cfg);
        const v = verdicts.find((x) => x.testId === id);
        if (!v) {
          // a lookup miss, not a usage error: exit 1 (documented)
          console.error(
            `flakefinder: testId ${esc(id)} not in history — run "flakefinder report --format json" to list testIds`,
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
          testId: id,
          suite: v.suite,
          name: v.name,
          reason: opts.reason,
          ...(owner !== undefined && { owner }),
          ...(opts.issue !== undefined && { issue: opts.issue }),
          ...(deadline !== undefined && { expiresAt: new Date(deadline).toISOString() }),
          quarantinedAt: new Date().toISOString(),
          flakeScore: v.flakeScore,
        });
        qm.save();
        const status = qm.active().some((entry) => entry.testId === id)
          ? 'quarantined'
          : 'recorded expired quarantine for';
        console.log(
          `${status} ${esc(v.suite)} :: ${esc(v.name)} (${v.classification}, score ${v.flakeScore})`,
        );
        console.log(`quarantine list: ${qPath}`);
        return;
      }

      if (action === 'remove') {
        const id = testId!; // Validated before opening the store.
        if (qm.remove(id)) {
          qm.save();
          console.log(`removed ${esc(id)} from quarantine`);
        } else {
          console.error(`flakefinder: ${esc(id)} is not quarantined`);
          setExitCode(1);
        }
        return;
      }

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
    });
}
