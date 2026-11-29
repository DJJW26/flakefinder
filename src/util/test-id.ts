import { createHash } from 'node:crypto';
import path from 'node:path';

/** Use workspace-relative paths when the report identifies a file in the workspace. */
export function testFileScope(file: string, cwd?: string): string {
  const normalized = file.replace(/\\/g, '/');
  const windows = /^(?:[a-z]:\/|\/\/)/i.test(normalized);
  const paths = windows ? path.win32 : path.posix;
  const root = cwd?.replace(/\\/g, '/');
  if (root && windows === /^(?:[a-z]:\/|\/\/)/i.test(root) && paths.isAbsolute(normalized)) {
    const relative = paths.relative(root, normalized).replace(/\\/g, '/');
    if (
      relative &&
      relative !== '..' &&
      !relative.startsWith('../') &&
      !paths.isAbsolute(relative)
    ) {
      return relative;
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
