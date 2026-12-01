import { type Dirent, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);

/**
 * Minimal glob matcher supporting `**` (crosses directories), `*` (within a
 * segment) and `?` (single char). Patterns without a separator match at any
 * depth. Deliberately dependency-free; brace expansion is out of scope.
 */
function globToRegExp(pattern: string, caseInsensitive: boolean): RegExp {
  const parts = pattern.split('/').filter((p) => p.length > 0);
  let re = '^';
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === '**') {
      re += '(?:[^/]+/)*';
      if (i === parts.length - 1) re += '[^/]*';
      continue;
    }
    let seg = '';
    for (const ch of part) {
      if (ch === '*') seg += '[^/]*';
      else if (ch === '?') seg += '[^/]';
      else seg += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    re += seg;
    if (i < parts.length - 1) re += '/';
  }
  if (!re.endsWith('$')) re += '$';
  return new RegExp(re, caseInsensitive ? 'i' : undefined);
}

export function expandBareReportPattern(pattern: string): string {
  return pattern.includes('/') ? pattern : `**/${pattern}`;
}

function normalizeGlob(pattern: string): string {
  return expandBareReportPattern(pattern.replace(/\\/g, '/').replace(/^\.\//, ''));
}

export function matchesReportGlob(relativePath: string, pattern: string): boolean {
  return globToRegExp(normalizeGlob(pattern), process.platform === 'win32').test(
    relativePath.replace(/\\/g, '/'),
  );
}

/** Pattern matches under cwd. Wildcard walks skip ignored directories, while a
 * literal leading path can enter them. Results are absolute, sorted and unique. */
export function matchGlobs(cwd: string, patterns: string[]): string[] {
  if (patterns.length === 0) return [];
  const caseInsensitive = process.platform === 'win32';
  const normalized = patterns.map(normalizeGlob);

  const matches = new Map<string, string>();
  const searches = new Map<string, { dir: string; prefix: string; regexps: RegExp[] }>();
  const remember = (file: string): void => {
    const key = caseInsensitive ? file.toLowerCase() : file;
    if (!matches.has(key)) matches.set(key, file);
  };
  const walk = (dir: string, rel: string, regexps: RegExp[]): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const name = caseInsensitive ? entry.name.toLowerCase() : entry.name;
        if (entry.name.startsWith('.') || SKIP_DIRS.has(name)) continue;
        walk(path.join(dir, entry.name), relPath, regexps);
      } else if (entry.isFile() && regexps.some((regexp) => regexp.test(relPath))) {
        remember(path.join(dir, entry.name));
      }
    }
  };

  for (const pattern of normalized) {
    const regexp = globToRegExp(pattern, caseInsensitive);
    const parts = pattern.split('/').filter(Boolean);
    if (parts.some((part) => part === '..')) continue;
    const wildcard = parts.findIndex((part) => /[*?]/.test(part));
    const prefixParts = wildcard < 0 ? parts.slice(0, -1) : parts.slice(0, wildcard);
    const prefix = prefixParts.join('/');
    const start = path.join(cwd, ...prefixParts);
    let safePrefix = true;
    let ancestor = cwd;
    for (const part of prefixParts) {
      ancestor = path.join(ancestor, part);
      try {
        if (!lstatSync(ancestor).isDirectory()) {
          safePrefix = false;
          break;
        }
      } catch {
        safePrefix = false;
        break;
      }
    }
    if (!safePrefix) continue;
    if (wildcard < 0) {
      const candidate = path.join(cwd, ...parts);
      try {
        if (lstatSync(candidate).isFile() && regexp.test(parts.join('/'))) remember(candidate);
      } catch {
        // Missing or inaccessible literal paths simply do not match.
      }
      continue;
    }
    const key = caseInsensitive ? prefix.toLowerCase() : prefix;
    const search = searches.get(key);
    if (search) search.regexps.push(regexp);
    else searches.set(key, { dir: start, prefix, regexps: [regexp] });
  }
  for (const { dir, prefix, regexps } of searches.values()) walk(dir, prefix, regexps);
  return [...matches.values()].sort();
}
