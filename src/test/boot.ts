/**
 * The stdio boot kit: spawn a BUILT server, run the real MCP handshake over a
 * pipe, and read `tools/list` off the wire.
 *
 * Consolidates the `listToolsViaStdio` helper and the `tests/server-boot.test.ts`
 * / `tests/tool-annotations.test.ts` `beforeAll` that ~70 fleet repos copy
 * (e.g. setlist-mcp, simplisafe-mcp, tock-mcp). The copies drifted in small
 * ways — `spawn('node')` vs `process.execPath`, 2025-06-18 vs 2025-11-25 as the
 * announced protocol version, build-if-missing vs `skipIf(!built)`, no
 * pagination — and this is the one implementation.
 *
 * Why a process and not {@link createTestHarness}: the in-memory pair cannot
 * see an eager-import crash in a bundle that ships without `node_modules`, a
 * wrong `bin` path, or a boot-path regression (chrischall/skylight-mcp#182).
 */
import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';

export * from './stdio.js';
import { stdioHandshake, type ListedTool, type StdioHandshakeOptions, type StdioHandshakeResult } from './stdio.js';


/** Options for {@link ensureBuilt}. */
export interface EnsureBuiltOptions {
  /** Paths (relative to the root) that must exist. Default `['dist/index.js', 'dist/bundle.js']`. */
  artifacts?: readonly string[];
  /** The build command, run in the root (default `npm run build`). */
  command?: string;
}

/**
 * Build `root` when any artifact is missing. Returns whether it built. Throws
 * when the build leaves an artifact missing, so a misnamed `bundle` fails here
 * rather than as a confusing spawn error.
 */
export function ensureBuilt(root: string, options: EnsureBuiltOptions = {}): boolean {
  const artifacts = options.artifacts ?? ['dist/index.js', 'dist/bundle.js'];
  if (artifacts.every((a) => existsSync(join(root, a)))) return false;
  execSync(options.command ?? 'npm run build', { cwd: root, stdio: 'ignore' });
  const missing = artifacts.filter((a) => !existsSync(join(root, a)));
  if (missing.length > 0) throw new Error(`ensureBuilt: the build ran but these are still missing: ${missing.join(', ')}`);
  return true;
}

/** Options for {@link listBundleTools}. */
export interface ListBundleToolsOptions extends Omit<StdioHandshakeOptions, 'cwd'> {
  /** Repo root. */
  root: string;
  /** The bundle, relative to the root (default `dist/bundle.js`). */
  bundle?: string;
  /** Build when missing (default true), or a custom build command. `false` never builds. */
  build?: boolean | string;
}

/**
 * The annotation/mint tests' `beforeAll`: build the bundle if needed, boot it,
 * and return its full `tools/list` — what a host sees, healthcheck included.
 */
export async function listBundleTools(options: ListBundleToolsOptions): Promise<ListedTool[]> {
  const { root, bundle = 'dist/bundle.js', build = true, ...rest } = options;
  if (build !== false) ensureBuilt(root, { artifacts: [bundle], ...(typeof build === 'string' ? { command: build } : {}) });
  return (await stdioHandshake(join(root, bundle), { ...rest, cwd: root })).tools;
}

/** Options for {@link defineServerBootSuite}. */
export interface ServerBootSuiteOptions {
  /** Repo root. */
  root: string;
  /** Lower bound on the tool count — never an exact count, so parallel branches adding tools never break it. */
  minTools: number;
  /** Tool names that must be served (typically the healthcheck). */
  mustInclude?: readonly string[];
  /** Credential env keys blanked for the boot (the deferred-config-error contract). */
  blankEnv?: readonly string[];
  /** Extra env for the child (e.g. a non-default `<SVC>_WS_PORT`). */
  env?: Record<string, string>;
  /** The npm bin, relative to the root (default `dist/index.js`). */
  bin?: string;
  /** The `.mcpb` bundle, relative to the root (default `dist/bundle.js`); `false` when the repo ships none. */
  bundle?: string | false;
  /** `initialize` must carry exactly these instructions. */
  instructions?: string;
  /** `'build-if-missing'` (default), `'skip-if-missing'`, or a custom build command. */
  build?: 'build-if-missing' | 'skip-if-missing' | { command: string };
  /** Per-boot deadline in ms (default 15 000). */
  timeoutMs?: number;
  /** The describe title (default `server boot (built artifacts)`). */
  title?: string;
}

/**
 * Register the fleet's `server-boot` suite: the npm bin boots with
 * `node_modules`, and the bundle — copied alone into a temp dir beside a
 * `{"type":"module"}` package.json — boots WITHOUT them. Both must answer
 * `tools/list` with at least `minTools` tools, every `mustInclude` name, and
 * (when given) the expected `instructions`.
 */
export function defineServerBootSuite(options: ServerBootSuiteOptions): void {
  const { root, bin = 'dist/index.js', bundle = 'dist/bundle.js', build = 'build-if-missing' } = options;
  const artifacts = [bin, ...(bundle ? [bundle] : [])];
  const handshakeOpts: StdioHandshakeOptions = {
    ...(options.env ? { env: options.env } : {}),
    ...(options.blankEnv ? { blankEnv: options.blankEnv } : {}),
    timeoutMs: options.timeoutMs ?? 15_000,
  };
  const timeout = (options.timeoutMs ?? 15_000) * 2;
  const built = () => artifacts.every((a) => existsSync(join(root, a)));
  const skip = build === 'skip-if-missing' && !built();

  const check = (result: StdioHandshakeResult) => {
    expect(result.names.length, `tools served: ${result.names.join(', ')}`).toBeGreaterThanOrEqual(options.minTools);
    for (const name of options.mustInclude ?? []) expect(result.names).toContain(name);
    if (options.instructions !== undefined) expect(result.instructions).toBe(options.instructions);
  };

  describe(options.title ?? 'server boot (built artifacts)', () => {
    beforeAll(() => {
      if (skip) return;
      ensureBuilt(root, { artifacts, ...(typeof build === 'object' ? { command: build.command } : {}) });
    }, 180_000);

    it.skipIf(skip)(`npm bin (${bin}) boots with node_modules and lists tools`, async () => {
      check(await stdioHandshake(join(root, bin), { ...handshakeOpts, cwd: root }));
    }, timeout);

    if (bundle) {
      it.skipIf(skip)(`bundle (${bundle}) boots WITHOUT node_modules and lists tools`, async () => {
        const dir = mkdtempSync(join(tmpdir(), 'mcp-boot-'));
        try {
          const target = join(dir, basename(bundle));
          copyFileSync(join(root, bundle), target);
          writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
          check(await stdioHandshake(target, { ...handshakeOpts, cwd: dir }));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }, timeout);
    }
  });
}
