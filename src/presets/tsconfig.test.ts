import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The shipped tsconfig presets, exercised the way a consumer uses them: a
 * throwaway project whose node_modules holds this package (symlinked) and
 * whose tsconfig files are two-line `extends`.
 */
const repoRoot = join(import.meta.dirname, '..', '..');
const tsc = join(repoRoot, 'node_modules', '.bin', 'tsc');
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
  files: string[];
  exports: Record<string, unknown>;
  bin: Record<string, string>;
};

function runTsc(cwd: string, project: string) {
  const r = spawnSync(tsc, ['-p', project], { cwd, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe('package.json ships the presets and bins', () => {
  it('publishes tsconfig/ and exports both presets', () => {
    expect(pkg.files).toContain('tsconfig');
    expect(pkg.exports['./tsconfig/base.json']).toBe('./tsconfig/base.json');
    expect(pkg.exports['./tsconfig/test.json']).toBe('./tsconfig/test.json');
    expect(existsSync(join(repoRoot, 'tsconfig', 'base.json'))).toBe(true);
    expect(existsSync(join(repoRoot, 'tsconfig', 'test.json'))).toBe(true);
  });

  it('declares the two CLIs at their built paths', () => {
    expect(pkg.bin).toEqual({
      'mcp-utils-bundle': 'dist/bin/bundle.js',
      'mcp-utils-skill-sections': 'dist/bin/skill-sections.js',
    });
  });
});

describe('tsconfig presets in a consumer project', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'mcpu-tsconfig-'));
    mkdirSync(join(dir, 'node_modules', '@chrischall'), { recursive: true });
    symlinkSync(repoRoot, join(dir, 'node_modules', '@chrischall', 'mcp-utils'), 'dir');
    symlinkSync(join(repoRoot, 'node_modules', '@types'), join(dir, 'node_modules', '@types'), 'dir');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'consumer', type: 'module' }));
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: '@chrischall/mcp-utils/tsconfig/base.json' }));
    writeFileSync(join(dir, 'tsconfig.test.json'), JSON.stringify({ extends: '@chrischall/mcp-utils/tsconfig/test.json' }));
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'tests'));
    writeFileSync(join(dir, 'src', 'index.ts'), "import { join } from 'node:path';\nexport const p: string = join('a', 'b');\n");
    writeFileSync(join(dir, 'tests', 'index.test.ts'), "import { p } from '../src/index.js';\nexport const n: number = p;\n");
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('base builds src into the CONSUMER\'s dist (paths resolve against the extending config)', () => {
    const r = runTsc(dir, 'tsconfig.json');
    expect(r.out).toBe('');
    expect(r.status).toBe(0);
    expect(existsSync(join(dir, 'dist', 'index.js'))).toBe(true);
    expect(existsSync(join(dir, 'dist', 'tests'))).toBe(false);
  });

  it('test typechecks the tests too, so a type error in a test fails', () => {
    const r = runTsc(dir, 'tsconfig.test.json');
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/tests[\\/]index\.test\.ts.*TS2322/);
  });

  it('test emits nothing', () => {
    writeFileSync(join(dir, 'tests', 'index.test.ts'), "import { p } from '../src/index.js';\nexport const s: string = p;\n");
    rmSync(join(dir, 'dist'), { recursive: true, force: true });
    const r = runTsc(dir, 'tsconfig.test.json');
    expect(r.out).toBe('');
    expect(r.status).toBe(0);
    expect(existsSync(join(dir, 'dist'))).toBe(false);
  });
});
