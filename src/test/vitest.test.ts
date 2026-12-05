import { describe, it, expect } from 'vitest';
import { configDefaults } from 'vitest/config';
import { defineFleetConfig, FLEET_TEST_EXCLUDE } from './vitest.js';

describe('defineFleetConfig', () => {
  it('always excludes agent worktrees, node_modules and dist, on top of vitest defaults', () => {
    const cfg = defineFleetConfig();
    const exclude = cfg.test?.exclude ?? [];
    for (const p of ['**/.claude/**', '**/node_modules/**', '**/dist/**', ...configDefaults.exclude]) expect(exclude).toContain(p);
    expect(new Set(exclude).size).toBe(exclude.length);
    expect(FLEET_TEST_EXCLUDE).toContain('**/.claude/**');
    expect(cfg.test?.coverage).toBeUndefined();
    expect(cfg.test?.environment).toBe('node');
  });

  it('keeps the worktree exclude even when the caller adds its own excludes', () => {
    const cfg = defineFleetConfig({ exclude: ['scratch/**'], include: ['tests/**/*.test.ts'], setupFiles: ['tests/_setup.ts'] });
    expect(cfg.test?.exclude).toEqual(expect.arrayContaining(['**/.claude/**', 'scratch/**']));
    expect(cfg.test?.include).toEqual(['tests/**/*.test.ts']);
    expect(cfg.test?.setupFiles).toEqual(['tests/_setup.ts']);
  });

  it('coverage100 enforces 100% v8 thresholds over src, minus the stdio entry', () => {
    const cfg = defineFleetConfig({ coverage100: true, coverageExclude: ['src/generated/**'] });
    expect(cfg.test?.coverage).toEqual({
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/index.ts', 'src/generated/**'],
      thresholds: { lines: 100, functions: 100, branches: 100, statements: 100 },
    });
  });

  it('merges a raw test override last', () => {
    const cfg = defineFleetConfig({ test: { testTimeout: 30_000 } });
    expect(cfg.test?.testTimeout).toBe(30_000);
    expect(cfg.test?.exclude).toContain('**/.claude/**');
  });
});
