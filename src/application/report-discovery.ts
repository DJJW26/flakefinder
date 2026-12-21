import { realpathSync } from 'node:fs';
import path from 'node:path';
import { firstReportPrefixIssue, matchGlobs } from '../util/glob.js';

/** Give context for a failed search without inferring why the runner wrote no matches. */
export function reportDiscoveryHint(cwd: string, patterns: string[]): string {
  const base = `Report globs are relative to ${JSON.stringify(path.resolve(cwd))}.`;
  if (!patterns.length) return `${base} No report globs are configured.`;
  const sample = patterns
    .slice(0, 3)
    .map((pattern) => JSON.stringify(pattern))
    .join(', ');
  const issue = firstReportPrefixIssue(cwd, patterns);
  return [
    base,
    `Patterns: ${sample}${patterns.length > 3 ? ', …' : ''}.`,
    issue,
    'Check the test runner’s report output path.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Explicit reports retain caller order and aliases are read only once. */
export function discoverReportFiles(
  cwd: string,
  patterns: string[],
  explicit: string[] = [],
): string[] {
  if (explicit.length === 0) return matchGlobs(cwd, patterns);
  const seen = new Set<string>();
  const files: string[] = [];
  for (const file of explicit) {
    const resolved = path.resolve(cwd, file);
    let identity = resolved;
    try {
      identity = realpathSync.native(resolved);
    } catch {
      // Keep missing or inaccessible paths so ingestion can report them.
    }
    if (seen.has(identity)) continue;
    seen.add(identity);
    files.push(resolved);
  }
  return files;
}
