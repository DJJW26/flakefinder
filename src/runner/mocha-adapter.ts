import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Compose Flakefinder's selection with Mocha's resolved filter in its process. */
export function createMochaFilter() {
  let file: string | undefined;
  return {
    prepare(args: string[]): string[] {
      if (args[0] !== '--grep' || args[1] === undefined) return args;
      file ??= path.join(mkdtempSync(path.join(tmpdir(), 'ff-mocha-')), 'filter.cjs');
      writeFileSync(
        file,
        `const allowed = new RegExp(${JSON.stringify(args[1])});\n` +
          'const { createRequire } = require("node:module");\n' +
          'const { resolve } = require("node:path");\n' +
          'const { Runner } = createRequire(resolve(process.argv[1] || "mocha.cjs"))("mocha");\n' +
          'const grep = Runner.prototype.grep;\n' +
          'Runner.prototype.grep = function (pattern, invert) {\n' +
          '  const combined = /(?:)/;\n' +
          '  combined.test = title => Boolean(pattern.test(title)) !== Boolean(invert) && allowed.test(title);\n' +
          '  return grep.call(this, combined, false);\n' +
          '};\n',
        'utf8',
      );
      return ['--require', file];
    },
    cleanup(): void {
      if (!file) return;
      rmSync(file, { force: true });
      rmdirSync(path.dirname(file));
    },
  };
}
