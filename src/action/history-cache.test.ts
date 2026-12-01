import { constants as bufferConstants } from 'node:buffer';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type CacheApi, cacheUsable, restoreHistory, saveHistory } from './history-cache.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, statSync: vi.fn(fs.statSync) };
});

const dirs: string[] = [];
function workspace(sub?: string): string {
  const parent = mkdtempSync(path.join(tmpdir(), 'ff-action-cache-'));
  dirs.push(parent);
  if (!sub) return parent;
  const dir = path.join(parent, sub);
  mkdirSync(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeCache(available: boolean, saveResult = 1): CacheApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    isFeatureAvailable: () => available,
    restoreCache: async (_p, key) => {
      calls.push(`restore:${key}`);
      return 'flakefinder-history-old';
    },
    saveCache: async (_p, key) => {
      calls.push(`save:${key}`);
      return saveResult;
    },
  };
}

function log() {
  const info: string[] = [];
  const warning: string[] = [];
  return {
    info,
    warning,
    sink: { info: (m: string) => info.push(m), warning: (m: string) => warning.push(m) },
  };
}

describe('history cache without a cache service (QA ACT-12)', () => {
  it('unavailable service: one warning, no restore/save attempted', () => {
    const api = fakeCache(false);
    const l = log();
    expect(cacheUsable(api, l.sink)).toBe(false);
    expect(l.warning).toHaveLength(1);
    expect(l.warning[0]).toContain('not available');
    expect(api.calls).toEqual([]);
  });

  it('isFeatureAvailable throwing counts as unavailable', () => {
    const api = {
      ...fakeCache(true),
      isFeatureAvailable: () => {
        throw new Error('x');
      },
    };
    expect(cacheUsable(api, log().sink)).toBe(false);
  });

  it('restores and saves only the owned files in a custom store, treating brackets literally', async () => {
    const dir = workspace('example [workspace]');
    const requested: string[][] = [];
    const cache: CacheApi = {
      isFeatureAvailable: () => true,
      restoreCache: async (paths) => {
        requested.push(paths);
        return undefined;
      },
      saveCache: async (paths) => {
        requested.push(paths);
        return 1;
      },
    };
    await restoreHistory(cache, log().sink, dir, 'k', []);
    await saveHistory(cache, log().sink, dir, 'k');
    const expected = ['history.jsonl', 'verdicts-snapshot.json', 'action-baseline.json'].map(
      (name) => path.join(dir.replace('[workspace]', '[[]workspace]'), name),
    );
    const mirror = expected.map((file) =>
      path.join(path.dirname(file), '.flakefinder-cache-v2', path.basename(file)),
    );
    expect(requested).toEqual([mirror, expected, mirror]);
  });

  it('migrates legacy payloads and restores with the exact sanitized save paths', async () => {
    const dir = workspace();
    const local = path.join(dir, 'history.jsonl');
    const secret = `ghp_${'X'.repeat(36)}`;
    const legacy = `${JSON.stringify({ version: 1 })}\n${JSON.stringify({
      runId: 'run-one',
      results: [{ testId: 'unchanged-id', message: `line 1\n${secret}`, stack: secret }],
    })}\n`;
    const archive = new Map<string, string>();
    let layout: string[] | undefined;
    const api: CacheApi = {
      isFeatureAvailable: () => true,
      async restoreCache(paths) {
        if (layout && JSON.stringify(layout) === JSON.stringify(paths)) {
          for (const [file, content] of archive) writeFileSync(file, content);
          return 'new-cache';
        }
        if (paths[0] === local) {
          writeFileSync(local, legacy);
          writeFileSync(
            paths[1]!,
            JSON.stringify([{ testId: 'unchanged-id', lastMessage: secret }]),
          );
          writeFileSync(paths[2]!, JSON.stringify({ previous: [{ lastMessage: secret }] }));
          return 'legacy-cache';
        }
        return undefined;
      },
      async saveCache(paths) {
        layout = paths;
        for (const file of paths) archive.set(file, readFileSync(file, 'utf8'));
        writeFileSync(local, `${legacy}{"runId":"new-local-run"}\n`);
        return 1;
      },
    };
    const l = log();
    await restoreHistory(api, l.sink, dir, 'next', ['prior']);
    expect(l.info).toContain('history cache restored from legacy-cache');
    await saveHistory(api, l.sink, dir, 'next');
    expect(l.warning).toEqual([]);
    expect(archive.size).toBe(3);
    for (const data of archive.values()) {
      expect(data).not.toContain(secret);
      expect(data).toContain('[REDACTED]');
    }
    expect(readFileSync(local, 'utf8')).toContain('new-local-run');
    const safeHistory = archive.get(layout![0]!)!;
    expect(JSON.parse(safeHistory.trim().split('\n')[1]!)).toMatchObject({
      results: [{ testId: 'unchanged-id', message: 'line 1\nghp_[REDACTED]' }],
    });
    await restoreHistory(api, l.sink, dir, 'later', ['next']);
    expect(l.info).toContain('history cache restored from new-cache');
    expect(readFileSync(local, 'utf8')).toBe(safeHistory);
  });

  it('fails before any cache restore can overwrite oversized local history', async () => {
    const dir = workspace();
    const local = path.join(dir, 'history.jsonl');
    writeFileSync(local, 'original history');
    const stat = statSync(local);
    stat.size = bufferConstants.MAX_STRING_LENGTH;
    vi.mocked(statSync).mockReturnValueOnce(stat);
    const api = fakeCache(true);
    const l = log();

    await expect(restoreHistory(api, l.sink, dir, 'next', ['prior'])).rejects.toThrow(
      /history store too large/,
    );
    expect(api.calls).toEqual([]);
    expect(l.warning).toEqual([]);
    expect(readFileSync(local, 'utf8')).toBe('original history');
  });

  it('skips malformed history without uploading or repeating its contents', async () => {
    const dir = workspace();
    const raw = 'unparsed-private-data';
    writeFileSync(path.join(dir, 'history.jsonl'), raw);
    const api = fakeCache(true);
    const l = log();
    await saveHistory(api, l.sink, dir, 'next');
    expect(api.calls).toEqual([]);
    expect(l.warning[0]).toContain('cannot be safely redacted');
    expect(l.warning[0]).not.toContain(raw);
    expect(readFileSync(path.join(dir, 'history.jsonl'), 'utf8')).toBe(raw);
  });

  it('refuses to use an unrelated staging directory', async () => {
    const dir = workspace();
    const untouched = path.join(dir, '.flakefinder-cache-v2');
    mkdirSync(untouched);
    const file = path.join(untouched, 'history.jsonl');
    writeFileSync(file, 'unrelated');
    const api = fakeCache(true);
    const l = log();
    await saveHistory(api, l.sink, dir, 'next');
    expect(api.calls).toEqual([]);
    expect(l.warning[0]).toContain('not a Flakefinder directory');
    expect(readFileSync(file, 'utf8')).toBe('unrelated');
  });

  it('available service: restore + save run; a -1 save is a warning', async () => {
    const api = fakeCache(true, -1);
    const l = log();
    expect(cacheUsable(api, l.sink)).toBe(true);
    const dir = workspace();
    await restoreHistory(api, l.sink, dir, 'k1', ['p-']);
    await saveHistory(api, l.sink, dir, 'k1');
    expect(api.calls).toEqual(['restore:k1', 'restore:k1', 'save:k1']);
    expect(l.info[0]).toContain('restored from flakefinder-history-old');
    expect(l.warning[0]).toContain('was not saved under k1');
  });
});
