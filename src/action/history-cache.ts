import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  checkHistorySize,
  HistorySizeError,
  HistoryStore,
  readHistoryText,
  snapshotPath,
} from '../store/history-store.js';
import { renameOverSync } from '../util/atomic-rename.js';
import { redact } from '../util/redact.js';
import { baselinePath } from './baseline.js';

/**
 * History persistence via the Actions cache. The cache API is injected so
 * the behavior is testable without a cache service.
 */

export interface CacheApi {
  isFeatureAvailable(): boolean;
  restoreCache(
    paths: string[],
    primaryKey: string,
    restoreKeys?: string[],
  ): Promise<string | undefined>;
  saveCache(paths: string[], key: string): Promise<number>;
}

export interface Log {
  info(message: string): void;
  warning(message: string): void;
}

/**
 * Is the cache service reachable at all? Without it (GHES without cache,
 * act, local runs) each restore/save burns ~5 s of retries and warns twice
 * per run. One warning instead, and both calls are skipped.
 */
export function cacheUsable(api: CacheApi, log: Log): boolean {
  let ok = false;
  try {
    ok = api.isFeatureAvailable();
  } catch {
    ok = false;
  }
  if (!ok) {
    log.warning(
      'Actions cache service not available — flakefinder history will not persist between runs',
    );
  }
  return ok;
}

// @actions/cache accepts newline-delimited glob patterns. Pass only the
// owned files, even when the config places the store at the workspace root.
function historyFiles(storeDir: string): [string, string, string] {
  return [path.join(storeDir, 'history.jsonl'), snapshotPath(storeDir), baselinePath(storeDir)];
}

function literalPatterns(files: string[]): string[] {
  return files.map((file) => {
    if (/[\r\n]/.test(file)) throw new Error('cache paths cannot contain line breaks');
    const pattern = process.platform === 'win32' ? file : file.replaceAll('\\', '\\\\');
    return pattern.replace(/[[?*]/g, (c) => `[${c}]`);
  });
}

const MIRROR_DIR = '.flakefinder-cache-v2';
const OWNER_MARKER = 'flakefinder-redacted-cache-v2';
const REDACTED_FIELDS = new Set(['message', 'stack', 'lastMessage', 'environment']);

function mirrorDirectory(storeDir: string): string {
  const mirror = path.join(storeDir, MIRROR_DIR);
  if (!lstatSync(mirror, { throwIfNoEntry: false })) {
    mkdirSync(storeDir, { recursive: true });
    const temporary = mkdtempSync(`${mirror}-`);
    const owner = path.join(temporary, 'owner');
    try {
      writeFileSync(owner, OWNER_MARKER, { flag: 'wx' });
      try {
        renameOverSync(temporary, mirror);
      } catch (err) {
        // A competing initializer can win while we prepare the marker.
        if (!lstatSync(mirror, { throwIfNoEntry: false })) throw err;
      }
    } finally {
      if (lstatSync(temporary, { throwIfNoEntry: false })) {
        rmSync(owner, { force: true });
        rmdirSync(temporary);
      }
    }
  }
  const owner = path.join(mirror, 'owner');
  if (
    !lstatSync(mirror, { throwIfNoEntry: false })?.isDirectory() ||
    !lstatSync(owner, { throwIfNoEntry: false })?.isFile() ||
    readFileSync(owner, 'utf8') !== OWNER_MARKER
  ) {
    throw new Error(`cache staging path is not a Flakefinder directory: ${mirror}`);
  }
  return mirror;
}

async function withMirror<T>(storeDir: string, use: (files: string[]) => Promise<T>): Promise<T> {
  const mirror = mirrorDirectory(storeDir);
  const files = historyFiles(mirror);
  const clear = () => {
    for (const file of files) rmSync(file, { force: true });
  };
  return new HistoryStore(mirror).withExclusiveAccess(async () => {
    clear();
    try {
      return await use(files);
    } finally {
      clear();
    }
  });
}

function isCacheFile(file: string): boolean {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error(`expected a regular history file at ${file}`);
  return stat !== undefined;
}

function sanitizeJson(text: string): string {
  try {
    const record: unknown = JSON.parse(text, (key, value: unknown) =>
      typeof value === 'string' && REDACTED_FIELDS.has(key) ? redact(value) : value,
    );
    return JSON.stringify(record);
  } catch {
    // JSON parse diagnostics can quote unredacted input.
    throw new Error('history cache contains malformed JSON and cannot be safely redacted');
  }
}

function writeSafeHistory(file: string, target: string): void {
  const raw = readHistoryText(file);
  const fd = openSync(target, 'wx');
  try {
    let start = 0;
    while (start < raw.length) {
      let end = raw.indexOf('\n', start);
      if (end === -1) end = raw.length;
      const line = raw.slice(start, end).trim();
      if (line) writeFileSync(fd, `${sanitizeJson(line)}\n`, 'utf8');
      start = end + 1;
    }
  } finally {
    closeSync(fd);
  }
}

export async function restoreHistory(
  api: CacheApi,
  log: Log,
  storeDir: string,
  saveKey: string,
  restoreKeys: string[],
): Promise<void> {
  try {
    const targets = historyFiles(storeDir);
    checkHistorySize(targets[0]);
    await withMirror(storeDir, async (files) => {
      // The cache service hashes the ordered paths as part of its version.
      // For a rerun, try its own prefix in both layouts before generic caches.
      const groups =
        restoreKeys.length > 1 ? [[restoreKeys[0]!], restoreKeys.slice(1)] : [restoreKeys];
      for (const keys of groups) {
        const hit = await api.restoreCache(literalPatterns(files), saveKey, keys);
        if (hit) {
          const restored = files.map(isCacheFile);
          if (restored.some(Boolean)) {
            await new HistoryStore(storeDir).withExclusiveAccess(async (recovered) => {
              if (recovered) return;
              checkHistorySize(targets[0]);
              if (restored[0]) checkHistorySize(files[0]!);
              for (const [index, target] of targets.entries()) {
                if (restored[index]) renameOverSync(files[index]!, target);
              }
              log.info(`history cache restored from ${hit}`);
            });
            return;
          }
        }

        checkHistorySize(targets[0]);
        const legacy = await api.restoreCache(literalPatterns(targets), saveKey, keys);
        if (legacy) {
          checkHistorySize(targets[0]);
          log.info(`history cache restored from ${legacy}`);
          return;
        }
      }
    });
  } catch (err) {
    // An oversized cache cannot be treated as a cache miss by the flake gate.
    if (err instanceof HistorySizeError) throw err;
    log.warning(`history cache restore failed (continuing): ${redact((err as Error).message)}`);
  }
}

/** @actions/cache reports most save failures by returning -1, not by throwing. */
export async function saveHistory(
  api: CacheApi,
  log: Log,
  storeDir: string,
  saveKey: string,
): Promise<void> {
  try {
    await withMirror(storeDir, async (files) => {
      await new HistoryStore(storeDir).withExclusiveAccess(async () => {
        const [history, ...jsonFiles] = historyFiles(storeDir);
        if (isCacheFile(history)) writeSafeHistory(history, files[0]!);
        for (const [index, file] of jsonFiles.entries()) {
          if (!isCacheFile(file)) continue;
          writeFileSync(files[index + 1]!, sanitizeJson(readFileSync(file, 'utf8')), {
            encoding: 'utf8',
            flag: 'wx',
          });
        }
      });
      const id = await api.saveCache(literalPatterns(files), saveKey);
      if (id === -1) {
        log.warning(
          `history cache was not saved under ${saveKey} (key taken — e.g. matrix legs of one job — or cache unavailable); this run's history will not carry over`,
        );
      }
    });
  } catch (err) {
    log.warning(`history cache save failed: ${redact((err as Error).message)}`);
  }
}
