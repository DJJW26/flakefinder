import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { RunnerKind } from '../types.js';

const generalHint = '  configure "reports" globs in flakefinder.config.json';

export const runnerCatalog = {
  auto: { reports: [], hint: generalHint, quarantine: 'none' },
  pytest: {
    reports: ['junit*.xml'],
    hint: '  pytest: ensure reports are written, e.g. in pytest.ini:\n    [pytest]\n    addopts = --junitxml=junit.xml',
    quarantine: 'node-ids',
  },
  jest: {
    reports: ['junit.xml', 'test-results/junit*.xml'],
    hint: "  jest: add the jest-junit reporter (npm i -D jest-junit), jest.config:\n    reporters: ['default', ['jest-junit', { outputDirectory: '.', outputName: 'junit.xml' }]]",
    quarantine: 'names',
  },
  mocha: {
    reports: ['test-results/report.json', 'mocha-report.json'],
    hint: '  mocha: emit JSON reports:\n    mocha --reporter json --reporter-options output=test-results/report.json',
    quarantine: 'names',
  },
  go: {
    reports: ['test-output.jsonl'],
    hint: '  go: write the JSON stream to the expected file:\n    go test -json ./... > test-output.jsonl',
    quarantine: 'none',
  },
  generic: { reports: [], hint: generalHint, quarantine: 'none' },
} satisfies Record<
  RunnerKind,
  { reports: string[]; hint: string; quarantine: 'names' | 'node-ids' | 'none' }
>;

export const RUNNER_NAMES = Object.keys(runnerCatalog) as RunnerKind[];

/**
 * Best-effort test-runner detection from project files. vitest is mapped to
 * `jest` (its --reporter=json output is Jest-shaped).
 */
export function detectRunner(cwd: string): Exclude<RunnerKind, 'auto'> {
  const has = (f: string): boolean => {
    try {
      statSync(path.join(cwd, f));
      return true;
    } catch {
      return false;
    }
  };

  if (has('package.json')) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8')) as Record<
        string,
        any
      >;
      const deps: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies };
      const scripts = JSON.stringify(pkg.scripts ?? {});
      if (deps.jest || deps.vitest || /\b(jest|vitest)\b/.test(scripts)) return 'jest';
      if (deps.mocha || /\bmocha\b/.test(scripts)) return 'mocha';
    } catch {
      // fall through to file markers
    }
  }
  if (has('pyproject.toml') || has('pytest.ini') || has('setup.py') || has('setup.cfg'))
    return 'pytest';
  if (has('.mocharc.yml') || has('.mocharc.json') || has('.mocharc.js') || has('.mocharc.cjs'))
    return 'mocha';
  if (has('go.mod')) return 'go';
  return 'generic';
}
