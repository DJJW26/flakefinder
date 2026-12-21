import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    environment: 'node',
    passWithNoTests: false,
    testTimeout: 30000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 75,
        statements: 80,
        'src/engine/**': {
          lines: 85,
          functions: 80,
          branches: 80,
          statements: 85,
        },
        'src/parsers/**': {
          lines: 85,
          functions: 80,
          branches: 80,
          statements: 85,
        },
        'src/store/**': {
          lines: 85,
          functions: 80,
          branches: 80,
          statements: 85,
        },
      },
    },
  },
});
