import { type Dirent, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);

/**
 * Minimal glob matcher supporting `**` (crosses directories), `*` (within a
 * segment) and `?` (single char). Patterns without a separator match at any
 * depth. Brace alternatives are expanded before compilation.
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

const MAX_ALTERNATIVES = 64;

/** Expand flat, segment-local comma lists. Keep the entire pattern literal
 * with respect to braces if syntax is malformed or expansion exceeds the cap. */
function normalizeGlob(pattern: string): string[] {
  const glob = expandBareReportPattern(pattern.replace(/\\/g, '/').replace(/^\.\//, ''));
  let prefixes = [''];
  let offset = 0;
  // Match a whole group or a stray brace. The latter invalidates expansion.
  for (const match of glob.matchAll(/\{([^{}/]+)\}|[{}]/g)) {
    const group = match[1];
    if (!group) return [glob];
    const choices = group.split(',', MAX_ALTERNATIVES + 1);
    if (
      choices.length < 2 ||
      choices.includes('') ||
      prefixes.length * choices.length > MAX_ALTERNATIVES
    ) {
      return [glob];
    }
    const literal = glob.slice(offset, match.index);
    prefixes = prefixes.flatMap((prefix) => choices.map((choice) => prefix + literal + choice));
    offset = match.index + match[0].length;
  }
  return offset === 0 ? [glob] : prefixes.map((prefix) => prefix + glob.slice(offset));
}

export function matchesReportGlob(relativePath: string, pattern: string): boolean {
  const file = relativePath.replace(/\\/g, '/');
  return normalizeGlob(pattern).some((glob) =>
    globToRegExp(glob, process.platform === 'win32').test(file),
  );
}

function literalPrefix(pattern: string) {
  const parts = pattern.split('/').filter(Boolean);
  const wildcard = parts.findIndex((part) => /[*?]/.test(part));
  const prefixParts = parts.slice(0, wildcard < 0 ? -1 : wildcard);
  return { parts, wildcard, prefixParts };
}

/** Check each component separately so discovery and hints never follow links. */
function prefixIssue(cwd: string, parts: string[]): string | undefined {
  let ancestor = cwd;
  for (const part of parts) {
    ancestor = path.join(ancestor, part);
    try {
      const stat = lstatSync(ancestor);
      if (stat.isSymbolicLink())
        return `Discovery skips symbolic link ${JSON.stringify(ancestor)}.`;
      if (!stat.isDirectory()) return `${JSON.stringify(ancestor)} is not a directory.`;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT'
        ? `Directory ${JSON.stringify(ancestor)} is missing.`
        : `Could not inspect directory ${JSON.stringify(ancestor)}.`;
    }
  }
}

export function firstReportPrefixIssue(cwd: string, patterns: string[]): string | undefined {
  for (const pattern of patterns) {
    for (const glob of normalizeGlob(pattern)) {
      const { parts, prefixParts } = literalPrefix(glob);
      if (parts.includes('..')) return 'Report globs skip paths containing "..".';
      const issue = prefixIssue(cwd, prefixParts);
      if (issue) return issue;
    }
  }
}

/** Pattern matches under cwd. Wildcard walks skip ignored directories, while a
 * literal leading path can enter them. Results are absolute, sorted and unique. */
export function matchGlobs(cwd: string, patterns: string[]): string[] {
  if (patterns.length === 0) return [];
  const caseInsensitive = process.platform === 'win32';
  const normalized = patterns.flatMap(normalizeGlob);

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
    const { parts, wildcard, prefixParts } = literalPrefix(pattern);
    if (parts.includes('..') || prefixIssue(cwd, prefixParts)) continue;
    const prefix = prefixParts.join('/');
    const start = path.join(cwd, ...prefixParts);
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
