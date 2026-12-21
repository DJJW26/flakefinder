import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { shellArgvFor } from './wrap.js';

it('round-trips generated benign arguments through the platform shell', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'ff-shell-argv-'));
  try {
    writeFileSync(
      path.join(cwd, 'print-argv.cjs'),
      'process.stdout.write(JSON.stringify(process.argv.slice(2)))',
    );
    const labels = ['unit', 'two words', 'café', '日本語', 'item-2.0', ''];
    const adornments = [
      (label: string) => label,
      (label: string) => ` ${label} `,
      (label: string) => `"${label}"`,
      (label: string) => `'${label}'`,
      (label: string) => `group ${label}\\`,
    ];
    const expected = adornments.flatMap((decorate) => labels.map(decorate));
    const [command, ...args] = shellArgvFor(['node', 'print-argv.cjs', ...expected], cwd);
    const result = spawnSync(command!, args, {
      cwd,
      shell: true,
      encoding: 'utf8',
      timeout: 10_000,
    });

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(expected);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
