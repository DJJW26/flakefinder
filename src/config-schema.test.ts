import { describe, expect, it } from 'vitest';
import schema from '../flakefinder.config.schema.json' with { type: 'json' };
import {
  ConfigValidationError,
  KNOWN_KEYS,
  RETRY_MODES,
  resolveConfig,
  validateConfig,
} from './config.js';
import { RUNNER_NAMES } from './runner/catalog.js';
import type { FlakefinderConfig } from './types.js';

describe('editor configuration schema', () => {
  const fields = schema.properties satisfies Record<keyof FlakefinderConfig, unknown>;

  it('matches the runtime allowlist, defaults and choices', () => {
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    expect(schema).not.toHaveProperty('required');
    expect(new Set(Object.keys(fields))).toEqual(KNOWN_KEYS);
    const defaults = Object.fromEntries(
      Object.entries(fields).flatMap(([key, field]) =>
        'default' in field ? [[key, field.default]] : [],
      ),
    );
    expect(defaults).toEqual(resolveConfig());
    expect(fields.runner.enum).toEqual(RUNNER_NAMES);
    expect(fields.retryMode.enum).toEqual(RETRY_MODES);
  });

  it.each(['maxRuns', 'minRuns', 'liveRetries', 'flakeScoreThreshold', 'timeoutSeconds'] as const)(
    'matches both runtime bounds for %s',
    (key) => {
      const { minimum, maximum, type } = fields[key];
      expect(type).toEqual(key === 'timeoutSeconds' ? ['integer', 'null'] : 'integer');
      for (const value of [minimum, maximum]) {
        validateConfig({ [key]: value });
      }
      for (const value of [minimum - 1, minimum + 0.5, maximum + 1]) {
        expect(() => validateConfig({ [key]: value })).toThrow(ConfigValidationError);
      }
    },
  );

  it('allows positive fractional slow thresholds and describes nullable settings', () => {
    expect(fields.slowThresholdMs).toMatchObject({ type: ['number', 'null'], exclusiveMinimum: 0 });
    expect(fields.slowMultiplier).toMatchObject({ type: 'number', exclusiveMinimum: 0 });
    validateConfig({ slowThresholdMs: 0.5, slowMultiplier: 0.5 });
    validateConfig({ slowThresholdMs: null, timeoutSeconds: null });
    for (const key of ['slowThresholdMs', 'slowMultiplier']) {
      expect(() => validateConfig({ [key]: 0 })).toThrow(ConfigValidationError);
    }
  });

  it('requires nonblank paths and globs and stable scope names', () => {
    const nonblank = { type: 'string', pattern: '\\S' };
    for (const field of [fields.$schema, fields.storeDir, fields.quarantineFile]) {
      expect(field).toMatchObject(nonblank);
    }
    expect(fields.reports).toMatchObject({ type: 'array', items: nonblank });
    expect(fields.reportScopes).toMatchObject({
      type: 'object',
      propertyNames: { pattern: nonblank.pattern },
      additionalProperties: { type: 'string', pattern: '^[\\w.-]+$' },
    });
    expect(fields.failOnFlakes.type).toBe('boolean');
  });
});
