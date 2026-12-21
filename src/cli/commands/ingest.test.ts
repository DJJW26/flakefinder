import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HistoryStore } from '../../store/history-store.js';
import { main } from '../index.js';

let cwd: string;
let storeDir: string;

beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), 'ff-ingest-options-'));
  storeDir = path.join(cwd, '.flakefinder');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true });
});

it('forces a registered parser for the whole batch and stores one normalized timestamp', async () => {
  writeFileSync(path.join(cwd, 'first.log.gz'), gzipSync('\uFEFFrunner log\nok 1 - first\n1..1'));
  writeFileSync(path.join(cwd, 'second.log'), 'runner log\nok 1 - second\n1..1');
  writeFileSync(path.join(cwd, 'empty.log'), 'runner log');
  writeFileSync(
    path.join(cwd, 'flakefinder.config.json'),
    JSON.stringify({ reports: ['*.log*'], reportScopes: { 'first.log.gz': 'first-scope' } }),
  );

  expect(await main(['--cwd', cwd, 'ingest'])).toBe(2);
  expect(existsSync(storeDir)).toBe(false);
  vi.mocked(console.warn).mockClear();

  expect(
    await main([
      '--cwd',
      cwd,
      'ingest',
      '--format',
      'tap',
      '--timestamp',
      '2024-02-29T01:02:03.4+05:30',
    ]),
  ).toBe(0);
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('tap: no test results in'));
  expect(console.warn).not.toHaveBeenCalledWith(
    expect.stringContaining('unrecognized report format'),
  );
  expect(new HistoryStore(storeDir).runs()).toEqual([
    expect.objectContaining({
      parsedFrom: 'tap',
      timestamp: '2024-02-28T19:32:03.400Z',
      results: [expect.objectContaining({ name: 'first', reportScope: 'first-scope' })],
    }),
    expect.objectContaining({
      parsedFrom: 'tap',
      timestamp: '2024-02-28T19:32:03.400Z',
      results: [expect.objectContaining({ name: 'second' })],
    }),
  ]);
});

it.each([
  ['--format', 'TAP'],
  ['--format', 'unknown'],
  ['--timestamp', '2026-12-12'],
  ['--timestamp', '2026-12-12T12:00:00'],
  ['--timestamp', '2026-02-29T12:00:00Z'],
  ['--timestamp', '2026-04-31T12:00:00+05:30'],
  ['--timestamp', '2026-12-12T24:00:00Z'],
  ['--timestamp', '2026-12-12T12:00:00+24:00'],
])('rejects invalid %s %s before writing history', async (flag, value) => {
  writeFileSync(
    path.join(cwd, 'results.xml'),
    '<testsuite name="suite"><testcase name="test"/></testsuite>',
  );

  expect(await main(['--cwd', cwd, 'ingest', 'results.xml', flag, value])).toBe(2);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining(`${flag} must be`));
  expect(existsSync(storeDir)).toBe(false);
});
