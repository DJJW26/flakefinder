import path from 'node:path';
import { expandBareReportPattern } from '../util/glob.js';

/** Expand portable bare config includes without reinterpreting Toolkit syntax. */
export function configReportPatterns(patterns: string[]): string[] {
  return patterns.map((pattern) => {
    const bare = pattern.trim();
    if (!bare || /^[!#~]/.test(bare) || /[\\/:\r\n]/.test(bare) || bare === '.' || bare === '..') {
      return pattern;
    }
    return expandBareReportPattern(bare);
  });
}

/** Toolkit-specific syntax, including ordered exclusions and explicit input patterns. */
export async function expandActionGlobs(patterns: string[], cwd: string): Promise<string[]> {
  const globModule = await import('@actions/glob');
  const globber = await globModule.create(patterns.join('\n'), { matchDirectories: false });
  return (await globber.glob()).map((file) => path.resolve(cwd, file));
}
