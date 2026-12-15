import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^server-only$/,
        replacement: fileURLToPath(new URL('./node_modules/server-only/empty.js', import.meta.url)),
      },
      // Mirror tsconfig paths: "@/*": ["./*"]
      { find: /^@\/(.*)$/, replacement: `${root}$1` },
      { find: /^@$/, replacement: root },
    ],
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.{mts,ts,tsx,js}'],
    exclude: ['**/node_modules/**', '**/dist/**', 'test/e2e/**'],
    setupFiles: ['./test/setup.ts', './test/vitest.setup.ts'],
    // DB/env-mutating tests are parallel-unsafe; run files serially.
    fileParallelism: false,
    pool: 'forks',
    isolate: true,
    testTimeout: 10000,
    hookTimeout: 10000,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov'],
      // Ratchet gate (not aspirational): measured 2026-12-15 baseline
      // lines 50.37 / functions 47.26 / branches 37.89 / statements 48.6;
      // thresholds are floor(baseline) - 1pp each. Raise only when a run
      // beats them; never lower to make a red run green.
      thresholds: {
        lines: 49,
        functions: 46,
        branches: 36,
        statements: 47,
      },
    },
  },
});
