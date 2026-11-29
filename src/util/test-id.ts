import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';

/** Use workspace-relative paths when the report identifies a file in the workspace. */
export function testFileScope(file: string, cwd?: string): string {
  const normalized = file.replace(/\\/g, '/');
  const windows = /^(?:[a-z]:\/|\/\/)/i.test(normalized);
  const paths = windows ? path.win32 : path.posix;
  const root = cwd?.replace(/\\/g, '/');
  const withinWorkspace = (relative: string): boolean =>
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith('../') &&
    !paths.isAbsolute(relative);
  if (root && windows === /^(?:[a-z]:\/|\/\/)/i.test(root) && paths.isAbsolute(normalized)) {
    const relative = paths.relative(root, normalized).replace(/\\/g, '/');
    if (withinWorkspace(relative)) return relative;

    // A reporter can use a directory alias while the process sees its physical cwd.
    // Resolve the parent so the test file itself can be absent.
    if (paths === path) {
      try {
        const parent = realpathSync.native(paths.dirname(normalized));
        const physical = paths.join(parent, paths.basename(normalized));
        const scoped = paths.relative(realpathSync.native(root), physical).replace(/\\/g, '/');
        if (withinWorkspace(scoped)) return scoped;
      } catch {
        // Reported paths may belong to another machine.
      }
    }
  }
  return paths.normalize(normalized).replace(/\\/g, '/');
}

/**
 * Stable 16-hex-character identity. File-scoped IDs use a separate hash input
 * from the legacy suite and name IDs. Name normalization remains compatible.
 */
export function makeTestId(suite: string, name: string, file?: string): string {
  const norm = (s: string): string => s.trim().replace(/\s+/g, ' ');
  const legacy = `${norm(suite)}\u0000${norm(name)}`;
  return createHash('sha256')
    .update(file === undefined ? legacy : JSON.stringify(['file', file, norm(suite), norm(name)]))
    .digest('hex')
    .slice(0, 16);
}
