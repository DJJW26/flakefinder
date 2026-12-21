import { describe, expect, it } from 'vitest';
import { stripJsonComments } from './config.js';

describe('stripJsonComments preserves valid JSON byte for byte', () => {
  const fragments = ['//', '/*', '*/', ', }', ',]', '"', '\\', '\r\n', '雪'];

  it.each(fragments)('preserves strings starting with %j', (first) => {
    for (const second of fragments) {
      const key = first + second;
      const value = { [key]: [second + first, null, false, -1.5, { key }] };
      for (const indent of [0, 2]) {
        const json = JSON.stringify(value, null, indent);
        expect(stripJsonComments(json)).toBe(json);
      }
    }
  });
});
