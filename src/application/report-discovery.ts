import { realpathSync } from 'node:fs';
import path from 'node:path';
import { matchGlobs } from '../util/glob.js';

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
