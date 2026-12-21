import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { matchesReportGlob, matchGlobs } from './glob.js';

let dirs: string[] = [];
function makeTree(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'ff-glob-'));
  dirs.push(root);
  const files: Array<string[]> = [
    ['junit.xml'],
    ['a', 'junit1.xml'],
    ['a', 'b', 'junit2.xml'],
    ['a', 'out.json'],
    ['node_modules', 'pkg', 'junit-nm.xml'],
    ['dist', 'junit-dist.xml'],
    ['test-results', 'report.json'],
  ];
  for (const parts of files) {
    const dir = path.join(root, ...parts.slice(0, -1));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(root, ...parts), 'x', 'utf8');
  }
  mkdirSync(path.join(root, '.git'), { recursive: true });
  writeFileSync(path.join(root, '.git', 'junit-git.xml'), 'x', 'utf8');
  return root;
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const rel = (root: string, p: string): string => p.slice(root.length + 1).replace(/\\/g, '/');

describe('matchGlobs', () => {
  it('expands alternatives before walking and deduplicates overlaps', () => {
    const root = makeTree();
    const matches = matchGlobs(root, ['{a,dist}\\{junit*,out}.{xml,json}', 'a/*.xml']);
    expect(matches.map((p) => rel(root, p))).toEqual([
      'a/junit1.xml',
      'a/out.json',
      'dist/junit-dist.xml',
    ]);
    expect(matchGlobs(root, ['{junit,report}.{json,xml}']).map((p) => rel(root, p))).toEqual([
      'junit.xml',
      'test-results/report.json',
    ]);
    expect(matchesReportGlob('test-results/report.json', '{junit,report}.{json,xml}')).toBe(true);
    expect(matchesReportGlob('test-results/other.json', '{junit,report}.{json,xml}')).toBe(false);
  });

  it.each(['{a,}', '{a}', '{a,b', '{a,{b,c}}', '{1..3}', '{a,b}}'])(
    'preserves literal %s',
    (name) => {
      const root = makeTree();
      const file = path.join(root, `${name}.xml`);
      writeFileSync(file, 'x');
      expect(matchGlobs(root, [`${name}.xml`])).toEqual([file]);
    },
  );

  it('caps the product at 64 alternatives without partially expanding', () => {
    const group = '{x,y}';
    expect(matchesReportGlob('yyyyyy.xml', `${group.repeat(6)}.xml`)).toBe(true);
    const pattern = `${group.repeat(7)}.xml`;
    expect(matchesReportGlob('xxxxxxx.xml', pattern)).toBe(false);
    expect(matchesReportGlob(pattern, pattern)).toBe(true);
  });

  it('bare pattern matches at any depth', () => {
    const root = makeTree();
    const matches = matchGlobs(root, ['junit*.xml']).map((p) => rel(root, p));
    expect(matches).toEqual(['a/b/junit2.xml', 'a/junit1.xml', 'junit.xml']);
  });

  it('single-star stays within one directory level', () => {
    const root = makeTree();
    const matches = matchGlobs(root, ['a/*.xml']).map((p) => rel(root, p));
    expect(matches).toEqual(['a/junit1.xml']);
  });

  it('explicit ** crosses directories', () => {
    const root = makeTree();
    const matches = matchGlobs(root, ['**/*.json']).map((p) => rel(root, p));
    expect(matches).toEqual(['a/out.json', 'test-results/report.json']);
  });

  it('? matches a single character', () => {
    const root = makeTree();
    const matches = matchGlobs(root, ['a/junit?.xml']).map((p) => rel(root, p));
    expect(matches).toEqual(['a/junit1.xml']);
  });

  it('skips node_modules, dist and hidden directories', () => {
    const root = makeTree();
    const matches = matchGlobs(root, ['**/*.xml']).map((p) => rel(root, p));
    expect(matches.some((m) => m.includes('node_modules'))).toBe(false);
    expect(matches.some((m) => m.startsWith('dist/'))).toBe(false);
    expect(matches.some((m) => m.startsWith('.git/'))).toBe(false);
    expect(matches).toEqual(['a/b/junit2.xml', 'a/junit1.xml', 'junit.xml']);
  });

  it('skips dependency dirs case-insensitively on Windows', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ff-glob-'));
    dirs.push(root);
    mkdirSync(path.join(root, 'NODE_MODULES', 'pkg'), { recursive: true });
    writeFileSync(path.join(root, 'NODE_MODULES', 'pkg', 'junit.xml'), 'x', 'utf8');
    const matches = matchGlobs(root, ['**/*.xml']).map((p) => rel(root, p));
    expect(matches).toEqual(process.platform === 'win32' ? [] : ['NODE_MODULES/pkg/junit.xml']);
  });

  it('dedupes overlapping patterns and returns sorted absolute paths', () => {
    const root = makeTree();
    const matches = matchGlobs(root, ['junit.xml', '**/junit*.xml', 'a/*.xml']);
    expect(matches[0]).toBe(path.join(root, 'a', 'b', 'junit2.xml'));
    expect(new Set(matches).size).toBe(matches.length);
  });

  it('accepts backslash separators in patterns', () => {
    const root = makeTree();
    const matches = matchGlobs(root, ['a\\*.xml']).map((p) => rel(root, p));
    expect(matches).toEqual(['a/junit1.xml']);
  });

  it('empty patterns → empty result', () => {
    const root = makeTree();
    expect(matchGlobs(root, [])).toEqual([]);
  });

  it('no matches → empty result', () => {
    const root = makeTree();
    expect(matchGlobs(root, ['nothing*.xml'])).toEqual([]);
  });

  it('enters skipped directories when they are named literally', () => {
    const root = makeTree();
    mkdirSync(path.join(root, 'coverage', 'nested'), { recursive: true });
    writeFileSync(path.join(root, 'coverage', 'junit.xml'), 'x', 'utf8');
    writeFileSync(path.join(root, 'coverage', 'nested', 'deep.xml'), 'x', 'utf8');

    expect(matchGlobs(root, ['coverage/junit.xml']).map((p) => rel(root, p))).toEqual([
      'coverage/junit.xml',
    ]);
    expect(matchGlobs(root, ['**/*.xml']).map((p) => rel(root, p))).not.toContain(
      'coverage/junit.xml',
    );
  });

  it('allows a literal hidden directory but still prunes broad scans', () => {
    const root = makeTree();
    mkdirSync(path.join(root, '.test-results'), { recursive: true });
    writeFileSync(path.join(root, '.test-results', 'junit.xml'), 'x', 'utf8');

    expect(matchGlobs(root, ['.test-results/junit.xml']).map((p) => rel(root, p))).toEqual([
      '.test-results/junit.xml',
    ]);
    expect(matchGlobs(root, ['junit.xml']).map((p) => rel(root, p))).not.toContain(
      '.test-results/junit.xml',
    );
  });

  it('does not traverse outside cwd or scan ignored children under a literal prefix', () => {
    const root = makeTree();
    mkdirSync(path.join(root, 'reports', 'coverage'), { recursive: true });
    writeFileSync(path.join(root, 'reports', 'coverage', 'hidden.xml'), 'x', 'utf8');
    expect(matchGlobs(root, ['reports/**/*.xml']).map((p) => rel(root, p))).toEqual([]);
    expect(matchGlobs(root, ['../junit.xml'])).toEqual([]);
  });

  it('does not follow symlinked literal ancestors', () => {
    const root = makeTree();
    const outside = mkdtempSync(path.join(tmpdir(), 'ff-glob-outside-'));
    dirs.push(outside);
    mkdirSync(path.join(outside, 'nested'), { recursive: true });
    writeFileSync(path.join(outside, 'nested', 'junit.xml'), 'x', 'utf8');
    try {
      // Junctions are available on Windows without elevated privileges.
      symlinkSync(outside, path.join(root, 'linked'), 'junction');
    } catch {
      return;
    }
    expect(matchGlobs(root, ['linked/**/*.xml'])).toEqual([]);
  });
});
