import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { parsers } from '../parsers/index.js';
import * as reportText from '../util/read-text.js';
import { ingestReports } from './ingest-reports.js';

it('returns recognized records and ordered diagnostics for a mixed batch', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'ff-ingest-batch-'));
  try {
    const junit = path.join(cwd, 'junit.xml.gz');
    const empty = path.join(cwd, 'empty.xml');
    const unknown = path.join(cwd, 'unknown.txt');
    const missing = path.join(cwd, 'missing.xml');
    writeFileSync(
      junit,
      gzipSync('<testsuite name="suite"><testcase name="test" file="a.js"/></testsuite>'),
    );
    writeFileSync(empty, '<testsuite name="empty"></testsuite>');
    writeFileSync(unknown, 'unrecognized text');

    const result = ingestReports([missing, junit, unknown, empty], {
      cwd,
      reportScopes: { 'junit.xml.gz': 'compressed' },
      runId: 'one-run',
      attempt: 2,
      source: 'action',
      commitSha: 'abc123',
      branch: 'main',
      ciRunId: '123',
    });

    expect(result.observations).toBe(1);
    expect(result.reports).toEqual([
      {
        file: junit,
        record: expect.objectContaining({
          runId: 'one-run',
          attempt: 2,
          source: 'action',
          commitSha: 'abc123',
          branch: 'main',
          ciRunId: '123',
          parsedFrom: 'junit',
          reportFile: 'junit.xml.gz',
          results: [
            expect.objectContaining({ name: 'test', status: 'pass', reportScope: 'compressed' }),
          ],
        }),
      },
      { file: empty, record: expect.objectContaining({ results: [] }) },
    ]);
    expect(result.diagnostics.map(({ kind, file }) => ({ kind, file }))).toEqual([
      { kind: 'read', file: missing },
      { kind: 'unrecognized', file: unknown },
      { kind: 'empty', file: empty },
    ]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it('keeps valid reports when raw or gzip bytes exceed the size limit', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'ff-ingest-limits-'));
  const limit = 256;
  const readTextFile = reportText.readTextFile;
  const reader = vi
    .spyOn(reportText, 'readTextFile')
    .mockImplementation((file) => readTextFile(file, limit));
  try {
    const raw = path.join(cwd, 'large.xml');
    const compressed = path.join(cwd, 'large.xml.gz');
    const inflated = path.join(cwd, 'inflates.xml.gz');
    const small = path.join(cwd, 'small.xml');
    const junit = '<testsuite name="suite"><testcase name="test"/></testsuite>';
    writeFileSync(raw, junit.padEnd(limit + 1));
    writeFileSync(compressed, gzipSync(junit.padEnd(limit), { level: 0 }));
    writeFileSync(inflated, gzipSync(junit.padEnd(limit + 1)));
    writeFileSync(small, junit.padEnd(limit));

    const result = ingestReports([raw, compressed, inflated, small], {
      cwd,
      parser: parsers.find(({ name }) => name === 'junit')!,
      runId: 'one-run',
      attempt: 1,
      source: 'report',
    });

    expect(result.observations).toBe(1);
    expect(result.reports.map(({ file }) => file)).toEqual([small]);
    expect(result.diagnostics).toEqual([
      {
        kind: 'read',
        file: raw,
        message: expect.stringMatching(/report \(257 bytes\) exceeds the size limit of 256 bytes/),
      },
      {
        kind: 'read',
        file: compressed,
        message: expect.stringMatching(/report \(\d+ bytes\) exceeds the size limit of 256 bytes/),
      },
      {
        kind: 'read',
        file: inflated,
        message: expect.stringMatching(/decompressed report exceeds the size limit of 256 bytes/),
      },
    ]);
  } finally {
    reader.mockRestore();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it('takes one default timestamp for the batch even when parsing spans multiple milliseconds', () => {
  const timestamp = '2026-12-12T12:00:00.000Z';
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(timestamp));
  const reader = vi.spyOn(reportText, 'readTextFile').mockImplementation(() => {
    vi.setSystemTime(Date.now() + 1000);
    return '<testsuite name="suite"><testcase name="test"/></testsuite>';
  });
  try {
    const cwd = tmpdir();
    const result = ingestReports([path.join(cwd, 'a.xml'), path.join(cwd, 'b.xml')], {
      cwd,
      runId: 'one-run',
      attempt: 1,
      source: 'report',
    });

    expect(result.reports.map(({ record }) => record.timestamp)).toEqual([timestamp, timestamp]);
  } finally {
    reader.mockRestore();
    vi.useRealTimers();
  }
});
