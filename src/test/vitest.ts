/**
 * `@chrischall/mcp-utils/test/vitest` — the fleet's vitest config preset.
 *
 * Every fleet repo carries a 13–32 line `vitest.config.ts` in 8+ variants
 * (survey 2026-12-05): 5 lack the `**\/.claude/**` exclude, so a root
 * `vitest run` also runs every agent worktree's tests, and 100% coverage
 * thresholds are written out by hand in the repos that enforce them.
 *
 * A separate subpath from `/test` on purpose: a `vitest.config.ts` should load
 * only `vitest/config`, not the MCP client/server SDKs the harness pulls in.
 */
import { configDefaults, defineConfig } from 'vitest/config';
import type { ViteUserConfig } from 'vitest/config';

type UserConfig = ViteUserConfig;
type TestConfig = NonNullable<ViteUserConfig['test']>;

/** Excluded from every fleet test run, whatever the caller adds. */
export const FLEET_TEST_EXCLUDE: readonly string[] = Object.freeze([
  '**/.claude/**',
  '**/node_modules/**',
  '**/dist/**',
]);

/** Options for {@link defineFleetConfig}. */
export interface FleetConfigOptions {
  /** Test globs (default: vitest's own default include). */
  include?: string[];
  /** Extra excludes, appended to vitest's defaults and {@link FLEET_TEST_EXCLUDE}. */
  exclude?: string[];
  /** `setupFiles`, e.g. the `isolateStateDir` / `installHomeLeakGuard` setup file. */
  setupFiles?: string[];
  /** Enforce 100% v8 coverage over `src/**\/*.ts`, excluding the stdio entry `src/index.ts`. */
  coverage100?: boolean;
  /** Extra coverage excludes (with `coverage100`). */
  coverageExclude?: string[];
  /** Raw vitest `test` options, merged last (excludes are still kept). */
  test?: TestConfig;
}

/**
 * Build a fleet `vitest.config.ts`:
 * ```ts
 * import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';
 * export default defineFleetConfig({ setupFiles: ['tests/_setup.ts'], coverage100: true });
 * ```
 * `coverage100` only bites under `vitest run --coverage` (the fleet's
 * `test:coverage` script), so a bare `npm test` stays fast.
 */
export function defineFleetConfig(options: FleetConfigOptions = {}): UserConfig {
  const exclude = [...new Set([...configDefaults.exclude, ...FLEET_TEST_EXCLUDE, ...(options.exclude ?? []), ...(options.test?.exclude ?? [])])];
  const test: TestConfig = {
    environment: 'node',
    ...(options.include ? { include: options.include } : {}),
    ...(options.setupFiles ? { setupFiles: options.setupFiles } : {}),
    ...(options.coverage100
      ? {
          coverage: {
            provider: 'v8',
            include: ['src/**/*.ts'],
            exclude: ['src/index.ts', ...(options.coverageExclude ?? [])],
            thresholds: { lines: 100, functions: 100, branches: 100, statements: 100 },
          },
        }
      : {}),
    ...options.test,
    exclude,
  };
  return defineConfig({ test });
}
