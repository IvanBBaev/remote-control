import { defineConfig } from 'vitest/config';

import { TEST_TIME_SCALE } from './packages/test-harness/src/time-scale.js';

// `vi.waitFor` has no config option for its deadline, so a setup file scales it.
const SCALE_WAITS = './packages/test-harness/src/scale-waits.setup.ts';

export default defineConfig({
  test: {
    coverage: {
      enabled: true,
      provider: 'v8',
      include: ['{apps,packages}/*/src/**/*.{ts,tsx}'],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.d.ts',
        // React Native views run only in the simulator; they are verified
        // by screenshots (docs/verification/native-app.md). Adapters and state use mocked native modules.
        'apps/mobile/src/{app,ui}/**',
      ],
      reporter: ['text-summary', 'text'],
      // Per-package thresholds. D18 floors are enforced by tools/coverage-policy.test.ts:
      // lowering one below its floor, or dropping a package, fails `ci`.
      thresholds: {
        'packages/log/src/**': { lines: 100, functions: 100, branches: 100, statements: 100 },
        // 07 §5.13: test tooling is held to the agent/relay bar.
        'packages/fake-claude-code/src/**': { lines: 90, branches: 85 },
        // The harness runs journeys; its defensive waits are only partly exercised (77 % measured).
        'packages/test-harness/src/**': { lines: 90, branches: 75 },
        // D18: agent and relay lines 90 / branches 85.
        'apps/agent/src/**': { lines: 90, branches: 85 },
        'apps/relay/src/**': { lines: 90, branches: 85 },
        // 07 §5.13: the protocol package is the trust boundary and stays fully covered.
        'packages/protocol/src/**': { lines: 100, functions: 100, branches: 100, statements: 100 },
        'packages/crypto/src/**': { lines: 100, functions: 100, branches: 100, statements: 100 },
        // M4-03: the PWA's former realtime/pairing core, shared with the native app; its
        // suites still run from apps/web against the re-exports.
        'packages/phone-core/src/**': { lines: 95, functions: 95, branches: 90, statements: 95 },
        // D18 floor is 80 / 70; set just under the measured value (M0-18).
        'apps/web/src/**': { lines: 95, functions: 95, branches: 90, statements: 95 },
        // ADR 0017: the native core, state and adapters stay fully covered.
        'apps/mobile/src/**': { lines: 100, functions: 100, branches: 100, statements: 100 },
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          // PGlite boots, `npm pack` and agent child processes are CPU-bound: the vitest
          // defaults (5 s test, 10 s hook) time out when parallel sessions load the machine.
          testTimeout: 20_000 * TEST_TIME_SCALE,
          hookTimeout: 20_000 * TEST_TIME_SCALE,
          expect: { poll: { timeout: 1_000 * TEST_TIME_SCALE } },
          setupFiles: [SCALE_WAITS],
          include: ['{apps,packages}/*/src/**/*.test.ts', 'tools/**/*.test.ts'],
          exclude: ['apps/web/**', '**/node_modules/**', '**/*.pg-real.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          // ADR 0017 / M4-02: the crypto suites again on the @noble backend, without
          // crypto.subtle (React Native has none).
          name: 'crypto-noble',
          environment: 'node',
          testTimeout: 20_000 * TEST_TIME_SCALE,
          include: ['packages/crypto/src/{vectors,properties,push-summary,noise,pairing}.test.ts'],
          setupFiles: ['packages/crypto/test/use-noble.ts'],
        },
      },
      {
        extends: true,
        test: {
          // Real Postgres (M0-08); every suite skips unless RC_TEST_DATABASE_URL is set.
          name: 'pg-real',
          environment: 'node',
          include: ['apps/relay/src/**/*.pg-real.test.ts'],
          testTimeout: 30_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'web',
          testTimeout: 20_000 * TEST_TIME_SCALE,
          expect: { poll: { interval: 5, timeout: 2_000 * TEST_TIME_SCALE } },
          environment: 'jsdom',
          setupFiles: [SCALE_WAITS],
          include: ['apps/web/src/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});
