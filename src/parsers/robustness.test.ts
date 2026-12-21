import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { detectParser, unrecognizedReason } from './index.js';

const fixtures = [
  'junit-pytest.xml',
  'jest.json',
  'mocha.json',
  'go-test.jsonl',
  'tap-node20-parents.tap',
  'trx-dotnet.trx',
  'playwright.json',
  'pytest-json-report.json',
];

describe.each(fixtures)('partial reports from %s', (fixture) => {
  const url = new URL(`../../tests/parsers-fixtures/${fixture}`, import.meta.url);
  const full = readFileSync(url, 'utf8').replace(/\r\n/g, '\n').trimEnd();
  const parser = detectParser(full)!;
  const middle = Math.floor(full.length / 2);

  it.each([
    ['first character', full.slice(0, 1)],
    ['first quarter', full.slice(0, Math.floor(full.length / 4))],
    ['first half', full.slice(0, middle)],
    ['missing last character', full.slice(0, -1)],
    [
      'interleaved runner output',
      `${full.slice(0, middle)}\nrunner stopped\n${full.slice(middle)}`,
    ],
  ])('handles %s', (_, content) => {
    // Exercise sniff directly because the registry catches exceptions.
    const recognized = parser.sniff(content);
    expect(detectParser(content)).toBe(recognized ? parser : null);
    if (!recognized) expect(unrecognizedReason(content)).toMatch(/\S/);

    // A caller may already know the format even when detection fails.
    const parsed = parser.parse(content, fixture);
    expect(parser.parse(`\uFEFF${content}`, fixture)).toEqual(parsed);
    if (fixture.endsWith('.json')) {
      expect(parsed.results).toEqual([]);
      expect(parsed.warnings.length).toBeGreaterThan(0);
    }
    for (const warning of parsed.warnings) expect(warning).toMatch(/\S/);
    for (const row of parsed.results) {
      expect(row.testId).toMatch(/^[a-f0-9]{16}$/);
      expect(row.name).toMatch(/\S/);
      expect(['pass', 'fail', 'skip', 'error']).toContain(row.status);
      if (row.durationMs !== null) {
        expect(Number.isFinite(row.durationMs)).toBe(true);
        expect(row.durationMs).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
