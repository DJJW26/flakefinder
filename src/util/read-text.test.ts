import { fstatSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { decodeText, readTextFile } from './read-text.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, fstatSync: vi.fn(fs.fstatSync) };
});

const s = '<?xml version="1.0"?><testsuite name="ü"/>';

describe('decodeText', () => {
  it('passes plain UTF-8 through', () => {
    expect(decodeText(Buffer.from(s, 'utf8'))).toBe(s);
  });
  it('strips a UTF-8 BOM', () => {
    expect(decodeText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(s)]))).toBe(s);
  });
  it('decodes UTF-16LE with BOM', () => {
    expect(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]))).toBe(
      s,
    );
  });
  it('decodes UTF-16BE with BOM', () => {
    const be = Buffer.from(s, 'utf16le').swap16();
    expect(decodeText(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe(s);
  });
  it('decodes BOM-less UTF-16LE and BE', () => {
    expect(decodeText(Buffer.from(s, 'utf16le'))).toBe(s);
    expect(decodeText(Buffer.from(s, 'utf16le').swap16())).toBe(s);
  });
  it('decompresses gzip (incl. UTF-16 inside)', () => {
    expect(decodeText(gzipSync(Buffer.from(s)))).toBe(s);
    expect(
      decodeText(gzipSync(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]))),
    ).toBe(s);
  });
  it('accepts gzip whose inflated byte count is exactly at the limit', () => {
    const text = s + ' '.repeat(256 - Buffer.byteLength(s));
    expect(decodeText(gzipSync(text), 256)).toBe(text);
  });
});

describe('readTextFile', () => {
  it('enforces the size limit when a report grows after its initial stat', () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'ff-report-growth-'));
    try {
      const file = path.join(cwd, 'out.xml');
      writeFileSync(file, s);
      const initialStat = statSync(file);
      vi.mocked(fstatSync).mockImplementationOnce(() => {
        writeFileSync(file, s.padEnd(257));
        return initialStat;
      });
      expect(() => readTextFile(file, 256)).toThrow('report exceeds the size limit of 256 bytes');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
