import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BUNDLE_BANNER,
  BUNDLE_DIRNAME_BANNER,
  fleetBundleOptions,
  parseBundleArgs,
  runBundle,
} from './index.js';

const repoRoot = join(import.meta.dirname, '..', '..');

describe('parseBundleArgs', () => {
  it('defaults to the dominant fleet one-liner', () => {
    expect(parseBundleArgs([])).toEqual({
      entry: 'src/index.ts',
      outfile: 'dist/bundle.js',
      zodAlias: true,
      banner: true,
      dirnameShim: false,
      externalDotenv: true,
      wsNoNative: false,
      external: [],
      define: {},
    });
  });

  it('reads every opt-out and addition', () => {
    expect(
      parseBundleArgs([
        '--entry', 'src/main.ts',
        '--outfile', 'out/b.js',
        '--no-zod-alias',
        '--no-banner',
        '--no-external-dotenv',
        '--dirname-shim',
        '--ws-no-native',
        '--external', 'canvas',
        '--external=sharp',
        '--define', 'process.env.X="1"',
        '--footer', '/*! notices */',
      ]),
    ).toEqual({
      entry: 'src/main.ts',
      outfile: 'out/b.js',
      zodAlias: false,
      banner: false,
      dirnameShim: true,
      externalDotenv: false,
      wsNoNative: true,
      external: ['canvas', 'sharp'],
      define: { 'process.env.X': '"1"' },
      footer: '/*! notices */',
    });
  });

  it('rejects an unknown flag, a missing value and a define without =', () => {
    expect(() => parseBundleArgs(['--minify'])).toThrow(/unknown option --minify/);
    expect(() => parseBundleArgs(['--entry'])).toThrow(/--entry needs a value/);
    expect(() => parseBundleArgs(['--define', 'X'])).toThrow(/KEY=VALUE/);
  });
});

describe('fleetBundleOptions', () => {
  it('reproduces the one-liner: node/esm bundle, zod/v4 → CJS, createRequire banner, dotenv external', () => {
    const opts = fleetBundleOptions({ cwd: repoRoot });
    expect(opts).toMatchObject({
      entryPoints: ['src/index.ts'],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: 'dist/bundle.js',
      external: ['dotenv'],
      banner: { js: BUNDLE_BANNER },
      absWorkingDir: repoRoot,
    });
    expect(opts.alias?.['zod/v4']).toMatch(/zod[\\/]v4[\\/]index\.cjs$/);
    expect(opts.define).toBeUndefined();
    expect(opts.footer).toBeUndefined();
  });

  it('applies the opt-outs and additions', () => {
    const opts = fleetBundleOptions({
      cwd: repoRoot,
      zodAlias: false,
      banner: true,
      dirnameShim: true,
      externalDotenv: false,
      wsNoNative: true,
      external: ['canvas'],
      define: { 'process.env.X': '"1"' },
      footer: '/*! n */',
    });
    expect(opts.alias).toBeUndefined();
    expect(opts.banner).toEqual({ js: BUNDLE_DIRNAME_BANNER });
    expect(opts.external).toEqual(['canvas']);
    expect(opts.define).toEqual({
      'process.env.WS_NO_BUFFER_UTIL': '"1"',
      'process.env.WS_NO_UTF_8_VALIDATE': '"1"',
      'process.env.X': '"1"',
    });
    expect(opts.footer).toEqual({ js: '/*! n */' });
    expect(fleetBundleOptions({ cwd: repoRoot, banner: false }).banner).toBeUndefined();
  });

  it('names the opt-out when zod cannot be resolved', () => {
    const empty = mkdtempSync(join(tmpdir(), 'mcpu-bundle-nozod-'));
    try {
      expect(() => fleetBundleOptions({ cwd: empty })).toThrow(/--no-zod-alias/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('runBundle (real esbuild)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mcpu-bundle-'));
    symlinkSync(join(repoRoot, 'node_modules'), join(dir, 'node_modules'), 'dir');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module' }));
    mkdirSync(join(dir, 'src'));
    writeFileSync(
      join(dir, 'src', 'index.ts'),
      [
        "import { z } from 'zod/v4';",
        "const ok: boolean = z.string().safeParse('hi').success;",
        "const fromRequire = typeof require('node:path').join;",
        'console.log(JSON.stringify({ ok, fromRequire }));',
        '',
      ].join('\n'),
    );
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes a node_modules-free bundle that runs, with the banner first', async () => {
    const code = await runBundle([], { cwd: dir, log: () => {} });
    expect(code).toBe(0);
    const out = readFileSync(join(dir, 'dist', 'bundle.js'), 'utf8');
    expect(out.startsWith(BUNDLE_BANNER)).toBe(true);
    // Run it from a directory with no node_modules: zod must be inlined.
    const isolated = mkdtempSync(join(tmpdir(), 'mcpu-bundle-run-'));
    try {
      writeFileSync(join(isolated, 'bundle.mjs'), out);
      const stdout = execFileSync(process.execPath, [join(isolated, 'bundle.mjs')], { encoding: 'utf8' });
      expect(JSON.parse(stdout)).toEqual({ ok: true, fromRequire: 'function' });
    } finally {
      rmSync(isolated, { recursive: true, force: true });
    }
  });

  it('returns 2 with a usage line on a bad flag', async () => {
    const lines: string[] = [];
    expect(await runBundle(['--nope'], { cwd: dir, log: (l) => lines.push(l) })).toBe(2);
    expect(lines.join('\n')).toMatch(/unknown option --nope/);
  });

  it('returns 1 when esbuild is not installed in the project', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'mcpu-bundle-bare-'));
    try {
      writeFileSync(join(bare, 'package.json'), '{}');
      const lines: string[] = [];
      expect(await runBundle(['--no-zod-alias'], { cwd: bare, log: (l) => lines.push(l) })).toBe(1);
      expect(lines.join('\n')).toMatch(/npm install -D esbuild/);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});
