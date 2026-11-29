import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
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
