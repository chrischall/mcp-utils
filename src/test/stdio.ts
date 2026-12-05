/**
 * The vitest-free half of the stdio boot kit: spawn a BUILT server, run the
 * real MCP handshake over a pipe, and read `tools/list` off the wire.
 *
 * Split out of `boot.ts` (which imports vitest for its suite helpers) so a
 * plain Node CLI — `mcp-utils-skill-sections`, which generates a skill's
 * "In context groups" section from the served `_meta.mint` hints — can read a
 * server's tools without loading the test runner. `boot.ts` re-exports all of
 * it, so `@chrischall/mcp-utils/test` is unchanged.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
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
