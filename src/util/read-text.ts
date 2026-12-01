import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

// Decoding and parsing can hold several copies of a report in memory.
const MAX_REPORT_BYTES = 128 * 1024 * 1024;

function reportTooLarge(limit: number, size?: number, decompressed = false): Error {
  const limitText = limit % (1024 * 1024) === 0 ? `${limit / (1024 * 1024)} MiB` : `${limit} bytes`;
  const subject = decompressed ? 'decompressed report' : 'report';
  const actual = size === undefined ? '' : ` (${size} bytes)`;
  return new Error(
    `${subject}${actual} exceeds the size limit of ${limitText} — split it into smaller reports`,
  );
}

/**
 * Decode a report file's bytes into a string.
 *
 * Handles UTF-8 (with or without BOM) and UTF-16 LE/BE with a BOM, which is
 * what PowerShell 5.1's `>` redirection writes. BOM-less UTF-16 is detected
 * heuristically from NUL bytes in the first 512 bytes. Gzip-compressed
 * reports (`report.xml.gz`) are decompressed first.
 */
export function decodeText(buf: Buffer, maxBytes = MAX_REPORT_BYTES): string {
  if (buf.length > maxBytes) throw reportTooLarge(maxBytes, buf.length);
  while (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      buf = gunzipSync(buf, { maxOutputLength: maxBytes });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
        throw reportTooLarge(maxBytes, undefined, true);
      }
      // Corrupt/truncated gzip: fall through so the parser layer reports it.
      break;
    }
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return swap16(buf.subarray(2)).toString('utf16le');
  }
  const probe = Math.min(buf.length, 512) & ~1;
  if (probe >= 4) {
    let evenNul = 0;
    let oddNul = 0;
    for (let i = 0; i < probe; i += 2) {
      if (buf[i] === 0) evenNul++;
      if (buf[i + 1] === 0) oddNul++;
    }
    const pairs = probe / 2;
    if (oddNul > pairs * 0.4 && evenNul === 0) return buf.toString('utf16le');
    if (evenNul > pairs * 0.4 && oddNul === 0) return swap16(buf).toString('utf16le');
  }
  return buf.toString('utf8');
}

function swap16(buf: Buffer): Buffer {
  const out = Buffer.from(buf.subarray(0, buf.length & ~1));
  out.swap16();
  return out;
}

/** Read a report file as text, decoding UTF-8 / UTF-16 (see decodeText). */
export function readTextFile(file: string, maxBytes = MAX_REPORT_BYTES): string {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  let buffer: Buffer;
  let bytes = 0;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('report path is not a regular file');
    if (stat.size > maxBytes) throw reportTooLarge(maxBytes, stat.size);
    // A single extra byte distinguishes an exact-limit report from one that
    // grew past the limit after the initial size check.
    buffer = Buffer.allocUnsafe(stat.size + 1);
    for (;;) {
      const count = readSync(fd, buffer, bytes, buffer.length - bytes, null);
      if (count === 0) break;
      bytes += count;
      if (bytes > maxBytes) throw reportTooLarge(maxBytes);
      if (bytes === buffer.length) {
        const grown = Buffer.allocUnsafe(Math.min(maxBytes + 1, Math.max(64 * 1024, bytes * 2)));
        buffer.copy(grown);
        buffer = grown;
      }
    }
  } finally {
    closeSync(fd);
  }
  return decodeText(buffer.subarray(0, bytes), maxBytes);
}
