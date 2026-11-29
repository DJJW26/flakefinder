import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  deselectedNodeIds,
  PYTEST_EXACT_PLUGIN_MODULE,
  PYTEST_EXACT_PLUGIN_SOURCE,
  pytestExactDeselectEnv,
} from '../quarantine/manager.js';
import { readTextFile } from '../util/read-text.js';

/**
 * pytest `--deselect` is a node-id prefix match: write the exact-deselect
 * plugin to a temp dir and return the env that loads it (see
 * PYTEST_EXACT_PLUGIN_SOURCE). Null — plain prefix `--deselect` — when the
 * temp dir cannot be written.
 */
export function setUpExactDeselect(
  flags: string[],
): { env: NodeJS.ProcessEnv; dir: string } | null {
  const ids = deselectedNodeIds(flags);
  if (ids.length === 0) return null;
  try {
    const dir = mkdtempSync(path.join(tmpdir(), 'flakefinder-pytest-'));
    writeFileSync(path.join(dir, `${PYTEST_EXACT_PLUGIN_MODULE}.py`), PYTEST_EXACT_PLUGIN_SOURCE);
    return { env: pytestExactDeselectEnv(ids, dir), dir };
  } catch {
    return null;
  }
}

/** `-p no:cacheprovider` in an argv / addopts token list. */
function argvDisablesCache(tokens: string[]): boolean {
  return tokens.some(
    (t, i) =>
      t === '-pno:cacheprovider' ||
      t === '-p=no:cacheprovider' ||
      (t === 'no:cacheprovider' && tokens[i - 1] === '-p'),
  );
}

/** pytest config files in pytest's precedence order, with their section headers. */
const PYTEST_CONFIGS: Array<{ file: string; section: RegExp }> = [
  { file: 'pytest.ini', section: /^\[pytest\]\s*$/ },
  { file: '.pytest.ini', section: /^\[pytest\]\s*$/ },
  { file: 'pyproject.toml', section: /^\[tool\.pytest(?:\.ini_options)?\]\s*$/ },
  { file: 'tox.ini', section: /^\[pytest\]\s*$/ },
  { file: 'setup.cfg', section: /^\[tool:pytest\]\s*$/ },
];

/** The text of the pytest section of a config file, or null when it has none. */
function pytestSection(text: string, header: RegExp): string | null {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => header.test(l.trim()));
  if (start < 0) return null;
  const body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\[[^\]]+\]\s*$/.test(l)) break; // next section header (column 0)
    if (/^\s*[#;]/.test(l)) continue; // comment line
    body.push(l);
  }
  return body.join('\n');
}

function readIfFile(file: string): string | null {
  try {
    return statSync(file).isFile() ? readTextFile(file) : null;
  } catch {
    return null;
  }
}

/** Does the pytest config `text` (section body) put `-p no:cacheprovider` in its addopts? */
function sectionDisablesCache(section: string): boolean {
  return /-p\s*["',\s]*=?\s*["']?no:cacheprovider/.test(section);
}

/**
 * `-p no:cacheprovider` disables pytest's cache, and with it --lf. Checked in
 * the command, in PYTEST_ADDOPTS, and in the addopts of the pytest config
 * file pytest would use: `-c`/`--config-file`, else the first of
 * pytest.ini / pyproject.toml / tox.ini / setup.cfg with a pytest section,
 * from `cwd` upward (stopping at the repository root).
 */
export function pytestCacheDisabled(
  command: string[],
  cwd?: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (argvDisablesCache(command)) return true;
  if (argvDisablesCache((env.PYTEST_ADDOPTS ?? '').split(/\s+/).filter(Boolean))) return true;
  if (cwd === undefined) return false;
  let explicit: string | undefined;
  command.forEach((t, i) => {
    if ((t === '-c' || t === '--config-file') && command[i + 1]) explicit = command[i + 1];
    else if (t.startsWith('--config-file=')) explicit = t.slice('--config-file='.length);
  });
  if (explicit !== undefined) {
    const text = readIfFile(path.resolve(cwd, explicit));
    if (text === null) return false;
    const header = PYTEST_CONFIGS.find((c) => explicit!.endsWith(c.file))?.section;
    const section = header ? pytestSection(text, header) : null;
    return sectionDisablesCache(section ?? text);
  }
  let dir = path.resolve(cwd);
  for (;;) {
    for (const { file, section: header } of PYTEST_CONFIGS) {
      const text = readIfFile(path.join(dir, file));
      if (text === null) continue;
      const section = pytestSection(text, header);
      // pytest.ini is THE config even without a [pytest] section
      if (section !== null) return sectionDisablesCache(section);
      if (file === 'pytest.ini' || file === '.pytest.ini') return false;
    }
    const parent = path.dirname(dir);
    if (parent === dir || existsSync(path.join(dir, '.git'))) return false;
    dir = parent;
  }
}
