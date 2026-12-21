import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reportDiscoveryHint } from './report-discovery.js';

describe('reportDiscoveryHint', () => {
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(path.join(tmpdir(), 'ff-hint-'));
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it('reports a missing literal component, even in a brace alternative', () => {
    mkdirSync(path.join(cwd, 'actual'));
    const hint = reportDiscoveryHint(cwd, ['{actual,missing}\\*.xml']);
    expect(hint).toContain(JSON.stringify(cwd));
    expect(hint).toContain(JSON.stringify(path.join(cwd, 'missing')));
    expect(hint).toContain('is missing');
  });

  it('distinguishes a file in the prefix from a missing directory', () => {
    writeFileSync(path.join(cwd, 'output'), 'x');
    expect(reportDiscoveryHint(cwd, ['output/*.xml'])).toContain('is not a directory');
  });

  it('avoids diagnosing wildcard components or implying a missing runner output', () => {
    const hint = reportDiscoveryHint(cwd, ['**/absent/*.xml', 'b', 'c', 'fourth']);
    expect(hint).toContain('**/absent/*.xml');
    expect(hint).not.toContain('is missing');
    expect(hint).not.toContain('fourth');
    expect(reportDiscoveryHint(cwd, [])).toContain('No report globs');
    expect(reportDiscoveryHint(cwd, ['../report.xml'])).toContain('skip paths');
  });
});
