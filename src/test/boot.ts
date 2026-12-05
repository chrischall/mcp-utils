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
import { spawn, execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { describe, it, expect, beforeAll } from 'vitest';

/** One tool as `tools/list` reports it — the fields the contract checks read. */
export interface ListedTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: { type?: string; properties?: Record<string, unknown>; [key: string]: unknown };
  annotations?: {
    title?: string;
    readOnlyHint?: unknown;
    destructiveHint?: unknown;
    idempotentHint?: unknown;
    openWorldHint?: unknown;
    [key: string]: unknown;
  };
  _meta?: Record<string, unknown>;
  [key: string]: unknown;
}

/** The protocol version the boot kit announces by default (the SDK's latest 2025-era version). */
export const BOOT_PROTOCOL_VERSION = '2025-11-25';

/** Options for {@link stdioHandshake}. */
export interface StdioHandshakeOptions {
  /** Working directory for the child (default: the test process's cwd). */
  cwd?: string;
  /** Extra env, merged over `process.env`. */
  env?: Record<string, string>;
  /** Env keys forced to `''` — the "no credentials" boot every fleet server must survive. */
  blankEnv?: readonly string[];
  /** Whole-handshake deadline in ms (default 15 000). */
  timeoutMs?: number;
  /** The `protocolVersion` sent in `initialize` (default {@link BOOT_PROTOCOL_VERSION}). */
  protocolVersion?: string;
  /** The executable (default `process.execPath`, so the test's own Node runs the server). */
  command?: string;
  /** Extra arguments after the entry. */
  args?: readonly string[];
}

/** What {@link stdioHandshake} read off the wire. */
export interface StdioHandshakeResult {
  /** Every tool, across all `tools/list` pages. */
  tools: ListedTool[];
  /** The tool names, in served order. */
  names: string[];
  /** `initialize`'s `instructions`, when the server sent any. */
  instructions?: string;
  /** `initialize`'s `serverInfo`. */
  serverInfo?: { name: string; version: string; [key: string]: unknown };
  /** The protocol version the server agreed to. */
  protocolVersion?: string;
  /** Everything the server wrote to stderr (its banner, warnings). */
  stderr: string;
}

interface RpcMessage {
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

/**
 * Spawn `entry` with Node, then `initialize` → `notifications/initialized` →
 * `tools/list` (following `nextCursor`), and resolve with what came back.
 * Rejects with the server's stderr on an early exit, a JSON-RPC error, or the
 * deadline. The child is always killed before the promise settles.
 */
export function stdioHandshake(entry: string, options: StdioHandshakeOptions = {}): Promise<StdioHandshakeResult> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const env: Record<string, string> = { ...(process.env as Record<string, string>), ...options.env };
  for (const key of options.blankEnv ?? []) env[key] = '';

  return new Promise((resolve, reject) => {
    const child = spawn(options.command ?? process.execPath, [entry, ...(options.args ?? [])], {
      cwd: options.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    let stage = 'initialize';
    let settled = false;
    const pending = new Map<number, (msg: RpcMessage) => void>();
    let nextId = 0;

    const finish = (err: Error | null, value?: StdioHandshakeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      if (err) reject(err);
      else resolve(value!);
    };
    const timer = setTimeout(
      () => finish(new Error(`stdioHandshake: timed out after ${timeoutMs}ms waiting for ${stage}; stderr:\n${stderr}`)),
      timeoutMs,
    );

    child.on('error', (e) => finish(e));
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('close', (code, signal) =>
      finish(
        new Error(
          `stdioHandshake: server exited (code ${code}${signal ? `, signal ${signal}` : ''}) before ${stage} completed; stderr:\n${stderr}`,
        ),
      ),
    );
    child.stdin.on('error', () => {
      /* the close handler reports the exit */
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      let msg: RpcMessage;
      try {
        msg = JSON.parse(line) as RpcMessage;
      } catch {
        return; // a stray non-JSON line on stdout; the deadline catches a server that only does that
      }
      if (typeof msg.id === 'number') pending.get(msg.id)?.(msg);
    });

    const write = (payload: Record<string, unknown>) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`);
    const request = (method: string, params?: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((res, rej) => {
        const id = nextId++;
        pending.set(id, (msg) => {
          pending.delete(id);
          if (msg.error) rej(new Error(`stdioHandshake: ${method} failed (${msg.error.code}): ${msg.error.message}; stderr:\n${stderr}`));
          else res(msg.result ?? {});
        });
        write({ id, method, ...(params ? { params } : {}) });
      });

    (async () => {
      const init = await request('initialize', {
        protocolVersion: options.protocolVersion ?? BOOT_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'mcp-utils-boot', version: '1' },
      });
      write({ method: 'notifications/initialized' });
      stage = 'tools/list';
      const tools: ListedTool[] = [];
      let cursor: string | undefined;
      do {
        const page = await request('tools/list', cursor ? { cursor } : undefined);
        tools.push(...((page.tools as ListedTool[] | undefined) ?? []));
        cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
      } while (cursor);
      finish(null, {
        tools,
        names: tools.map((t) => t.name),
        ...(typeof init.instructions === 'string' ? { instructions: init.instructions } : {}),
        ...(init.serverInfo ? { serverInfo: init.serverInfo as StdioHandshakeResult['serverInfo'] } : {}),
        ...(typeof init.protocolVersion === 'string' ? { protocolVersion: init.protocolVersion } : {}),
        stderr,
      });
    })().catch((e: Error) => finish(e));
  });
}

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
