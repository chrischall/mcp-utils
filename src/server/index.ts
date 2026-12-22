/**
 * `server` — MCP bootstrap & lifecycle.
 *
 * The single biggest dedup win in the fleet: every `src/index.ts` is described
 * as "byte-identical" — construct an {@link McpServer}, run a fixed list of
 * `registerXTools(server, client)` calls, print a stderr banner, wire
 * SIGINT/SIGTERM to tear the transport down, then connect over stdio.
 *
 * This module collapses that 30–120 lines/MCP into three calls:
 *  - {@link createMcpServer} — build the server and apply the registrars.
 *  - {@link withGracefulShutdown} — SIGINT/SIGTERM (and stdin EOF) → cleanup → exit.
 *  - {@link runMcp} — bootstrap + banner + serve + shutdown, the whole boot.
 *
 * It is deliberately transport- and domain-agnostic. The
 * deferred-config-error pattern (server boots before creds exist, so the host's
 * initial `tools/list` always succeeds and the first tool call surfaces the auth
 * error) is preserved by keeping client/transport construction in the caller's
 * `deps`: both Pattern-A (fetchproxy bridge) and Pattern-B (direct/bearer) MCPs
 * build their client themselves and pass it through, so neither is coupled in.
 *
 * ## Why {@link runMcp} SERVES rather than connects
 *
 * Under the v2 SDK the protocol era is *instance state*, and only a serving
 * ENTRY — `serveStdio` here, `createMcpHandler` over HTTP — marks an instance
 * modern at construction. A hand-wired
 * `server.connect(new StdioServerTransport())` never marks one, so the
 * instance stays 2025-era and the 2026-era `server/discover` is answered
 * `-32601 Method not found`. That was true of every fleet MCP at once, since
 * all of them boot through here; found by @bschrib in
 * chrischall/skylight-mcp#182 and fixed here rather than in the 60 repos
 * that call `runMcp`.
 * `stdio.test.ts` pins it over a real pipe to a real child process, because an
 * in-memory transport cannot see this class of bug — the broken server answers
 * an `InMemoryTransport` perfectly.
 */
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type { StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import {
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/server';
import type { Transport, CallToolResult, McpServerOptions } from '@modelcontextprotocol/server';
import { McpToolError, messageOf, redactSecrets } from '../errors/index.js';
import { errorResult } from '../response/index.js';
import { recordServerInfo } from '../internal/server-info.js';

export * from './confirmation.js';
export * from './confirm-token.js';
export * from './confirm-env.js';
export * from './confirm-spent-file.js';
export * from './confirm-write.js';
export * from './merge-write.js';
export {
  createPendingCallStore,
  processPendingCalls,
  type ConfirmToolOptions,
  type PendingCall,
  type PendingCallStore,
  type PendingCallStoreOptions,
} from './confirm-pending.js';
export * from './confirm-replay.js';
export * from './write-batch.js';
export type { ToolAnnotationOverrides, ToolConfigOverrides } from '../internal/tool-overrides.js';
import { withCallSignal } from '../cancel/index.js';
import { rememberToolHandler, withToolCall } from './confirm-pending.js';
import { withCallerCapabilities } from '../caller/index.js';
import type { CallerCapabilities } from '../caller/index.js';

/**
 * The handle {@link runMcp} returns — re-exported so a caller can name the
 * type without importing the SDK's `/stdio` subpath itself.
 */
export type { StdioServerHandle } from '@modelcontextprotocol/server/stdio';

/**
 * Registers one or more tools onto a fresh {@link McpServer}. `deps` is whatever
 * the caller threaded through {@link createMcpServer} / {@link runMcp} — an API
 * client, a session registry, an app context, or `undefined` for tools (like
 * pure mortgage/affordability calculators) that need no shared state.
 *
 * May be async; {@link createMcpServer} awaits each registrar in order.
 */
export type ToolRegistrar<TDeps = unknown> = (
  server: McpServer,
  deps: TDeps,
) => void | Promise<void>;

/** Protocol revisions supported by servers and the shared test harness. */
export const SERVER_PROTOCOL_VERSIONS = Object.freeze([
  '2026-07-28',
  ...SUPPORTED_PROTOCOL_VERSIONS,
]);

/** Either the literal `'stdio'` (the default) or any SDK {@link Transport}. */
export type TransportSpec = 'stdio' | Transport;

/** Options for {@link createMcpServer}. */
export interface CreateMcpServerOptions<TDeps = unknown> {
  /** Server name advertised to the host (e.g. `'splitwise-mcp'`). */
  name: string;
  /** Server version advertised to the host (the `x-release-please-version`). */
  version: string;
  /** The tool registrars to apply, in order. */
  tools: ToolRegistrar<TDeps>[];
  /**
   * Shared state passed as the second argument to every registrar — the API
   * client, app context, session registry, etc. Build it before calling so the
   * deferred-config-error pattern is preserved. Omit for registrar lists that
   * take no deps.
   */
  deps?: TDeps;
  /** A one-line startup banner written to stderr (never stdout — stdout is the JSON-RPC channel). */
  banner?: string;
  /**
   * Transport hint. Carried for API symmetry with {@link runMcp}; this function
   * never connects or serves, so it only matters that the value is accepted.
   * Defaults to `'stdio'`.
   */
  transport?: TransportSpec;
  /**
   * Append an {@link McpToolError}'s `hint` to the text a failing tool returns.
   * Default `true`. Set `false` only for a server that deliberately wants the
   * bare message. This switches off the whole {@link surfaceToolHints}
   * wrapper, including the redaction it applies to every thrown error's text,
   * so a server that opts out must redact its own failures.
   */
  surfaceHints?: boolean;
  /**
   * Cap on the combined number of array elements and object members a single
   * `tools/call` `arguments` payload may contain, passed to the SDK's
   * `McpServer`. A call over it gets an `isError` tool result naming the limit
   * before the input schema runs, and the server keeps serving. Off when
   * omitted, as in the SDK. Must be at least 1, or `Infinity`; anything else
   * throws when the server is built.
   */
  maxToolInputElements?: McpServerOptions['maxToolInputElements'];
  /**
   * The server's MCP `instructions`, sent to the client in the `initialize`
   * result (and `server/discover`): how to use the server's tools together,
   * which a client puts in the model's context once per session. Use them for
   * a workflow that spans tools, so each tool's description need not repeat
   * it. None when omitted, as in the SDK.
   */
  instructions?: string;
}

/**
 * Turn a thrown value into a redacted tool result, carrying its remediation
 * `hint` when it has one.
 *
 * An {@link McpToolError} with a `hint` renders as `message\n\nHint: hint`.
 * Anything else renders as its bare message, exactly the text the SDK's own
 * `tools/call` catch would have produced (`error.message`, or `String(value)`
 * for a non-Error), so a genuine bug still reads as one — but through
 * {@link errorResult}, i.e. {@link redactSecrets}. Before this the wrapper
 * rethrew such errors and the SDK rendered the raw message, so a TypeError
 * quoting a signed URL or a third-party client error echoing a bearer token
 * reached the caller verbatim (fleet audit library-candidates §16). One
 * boundary now redacts every tool's failure text. Redaction only, never
 * truncated, matching `errorResult`.
 *
 * The exceptions are the protocol errors the SDK's own catch lets through as
 * a JSON-RPC error, so they are rethrown untouched and the SDK decides:
 * - `UrlElicitationRequired`: the client acts on it (it opens the URL).
 * - `MissingRequiredClientCapability` (SDK 2.6.0, #3202): on a 2026-07-28
 *   request it answers `-32021` with the capabilities the tool needs; on a
 *   2025-era connection the SDK's catch still makes it an `isError` result.
 *   Rethrowing leaves that per-era choice to the SDK. An SDK before 2.6.0
 *   catches it like any other error and answers an `isError` result with its
 *   message, which is SDK-written text, so nothing needs redacting.
 */
function hintResultOrRethrow(err: unknown): CallToolResult {
  if (err instanceof ProtocolError && err.code === ProtocolErrorCode.UrlElicitationRequired) throw err;
  if (err instanceof ProtocolError && err.code === ProtocolErrorCode.MissingRequiredClientCapability) throw err;
  if (err instanceof McpToolError && err.hint) {
    return errorResult(`${err.message}\n\nHint: ${err.hint}`);
  }
  return errorResult(messageOf(err));
}

/**
 * The SDK request for the call in flight, or `undefined` when it cannot
 * deliver a notification.
 *
 * Shares the shape rules described on {@link callSignalFrom} below — the
 * context is the LAST argument, and what matters hangs off `mcpReq` rather
 * than off the context. The extra check here is `notify`: `reportProgress`
 * must never have to guess whether the request can carry a notification, so
 * a request without it is treated as absent.
 */
function mcpRequestFrom(args: readonly unknown[]): Parameters<typeof withCallSignal>[2] {
  const ctx = args.at(-1);
  if (typeof ctx !== 'object' || ctx === null) return undefined;
  const req = (ctx as { mcpReq?: unknown }).mcpReq;
  if (typeof req !== 'object' || req === null) return undefined;
  // Only a request that can actually deliver one, so `reportProgress` never
  // has to guess: the SDK's own shape, checked the same way the signal is.
  return typeof (req as { notify?: unknown }).notify === 'function'
    ? (req as Parameters<typeof withCallSignal>[2])
    : undefined;
}

/**
 * The caller's `AbortSignal`, dug out of whatever the SDK passed.
 *
 * The context is the LAST argument on both shapes the SDK uses — `(args,
 * ctx)` for a tool with an `inputSchema` and `(ctx)` for one without — and
 * the signal hangs off `mcpReq`, not off the context itself. That level is
 * worth stating because the obvious guess is wrong: `ctx.signal` is
 * undefined in 2.0.0, and a probe that looked there concluded the SDK
 * delivered no cancellation at all.
 *
 * Every step is checked rather than asserted. This runs on the tool path for
 * every call, and a wrapper that throws while reaching for an optional field
 * would break every tool in the fleet to add a feature none of them had.
 */
function callSignalFrom(args: readonly unknown[]): AbortSignal | undefined {
  const ctx = args.at(-1);
  if (typeof ctx !== 'object' || ctx === null) return undefined;
  const req = (ctx as { mcpReq?: unknown }).mcpReq;
  if (typeof req !== 'object' || req === null) return undefined;
  const signal = (req as { signal?: unknown }).signal;
  return signal instanceof AbortSignal ? signal : undefined;
}

/**
 * The capabilities the client declared at `initialize`, read off the low-level
 * `Server` the {@link McpServer} wraps.
 *
 * This is the 2025-ERA source, and that is the whole reason the wrapper
 * resolves it: a 2026-07-28 request carries the caller's declaration in its
 * own per-request envelope, which {@link callerCapabilities} reads and
 * prefers, but a 2025 connection declared them once at handshake and only the
 * server kept them.
 *
 * Checked at every step rather than asserted, for the reason the two above
 * are: this runs on the tool path for every call, and `getClientCapabilities`
 * is a deprecated accessor on a type this package does not own — it is absent
 * from `McpServer` itself, which is how a first attempt read `undefined`
 * forever without anything failing.
 */
function declaredCapabilitiesFrom(server: McpServer): CallerCapabilities | undefined {
  const inner = (server as unknown as { server?: unknown }).server;
  if (typeof inner !== 'object' || inner === null) return undefined;
  const read = (inner as { getClientCapabilities?: unknown }).getClientCapabilities;
  if (typeof read !== 'function') return undefined;
  try {
    const declared = (read as () => unknown).call(inner);
    return typeof declared === 'object' && declared !== null
      ? (declared as CallerCapabilities)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Wrap `server.registerTool` so every tool handler surfaces its error `hint`,
 * and every thrown error's text crosses {@link redactSecrets} before it
 * reaches the caller.
 *
 * Why this lives here rather than in each repo: the MCP tool boundary renders
 * only a thrown error's `message`. `McpToolError` has carried a `hint` — the
 * actionable half ("the available options are …", "set FOO_API_KEY") — since
 * the beginning, and {@link wrapToolError} is careful to preserve it, but
 * nothing ever rendered it, so every hint thrown from a tool handler was
 * invisible to the caller. Two repos had independently grown the same
 * hand-rolled wrapper before this landed.
 *
 * Handlers are invoked variadically because the SDK passes `(args, extra)` for
 * a tool with an `inputSchema` and `(extra)` for one without; forwarding
 * whatever arrived keeps both shapes intact. Both a synchronous throw and a
 * rejected promise are handled, since a handler may fail either way.
 *
 * Exported so `createTestHarness` can apply the same wrapper: a harness that
 * built a bare `McpServer` would show tests a different error surface than
 * production, which is the one thing a harness must never do.
 *
 * Why this still patches `registerTool` now that SDK 2.5.0 has request
 * middleware (`server.server.use('tools/call', …)`): checked against 2.5.0,
 * middleware can take over the cancellation and caller-capabilities context,
 * but not the other three jobs. `McpServer`'s `tools/call` handler catches a
 * handler's throw and replaces it with `createToolError(error.message)` BEFORE
 * middleware sees anything, so the `McpToolError` and its `hint` are gone
 * (modelcontextprotocol/typescript-sdk#3304). Middleware also sees the raw
 * `arguments`, before the input schema's transforms and defaults, while
 * `withToolCall` keeps the parsed ones for the confirm replay. And there is no
 * public way to reach a registered tool's handler, which
 * `rememberToolHandler` exists for. Moving half the jobs would leave two
 * mechanisms instead of one, so this stays the single seam until the SDK
 * passes the original error on.
 */
export function surfaceToolHints(server: McpServer): void {
  const register = server.registerTool.bind(server) as (
    ...args: unknown[]
  ) => unknown;

  // The SDK's `registerTool` is heavily generic over the input/output schemas.
  // Re-expressing those generics here would buy nothing — the wrapper is
  // transparent — so the seam is cast once, here, and nowhere else.
  (server as unknown as { registerTool: unknown }).registerTool = (
    name: unknown,
    config: unknown,
    cb: (...args: unknown[]) => CallToolResult | Promise<CallToolResult>,
  ): unknown => {
    const wrapped = (...args: unknown[]) =>
      // THE CALLER'S CANCELLATION, made ambient for the whole handler
      // (`cancel/index.ts`). The SDK delivers it and the fleet ignored it:
      // measured against @modelcontextprotocol/server 2.0.0, a cancelled
      // call aborts `ctx.mcpReq.signal` with the caller's reason and the
      // handler runs to completion regardless — so the HTTP request stays
      // in flight, the child keeps burning metered CPU, and the upstream
      // keeps being hit for somebody who has gone. claude.ai sent 101
      // cancellations in the week to 2026-09-20.
      //
      // Here because this is the one wrapper every tool already passes
      // through: threading the signal by hand would mean editing several
      // hundred handlers and missing exactly the ones nobody edits.
      withCallSignal(
        callSignalFrom(args),
        () =>
          // WHAT THE CALLER CAN DO, made ambient for the same reason and in
          // the same place (`caller/index.ts`). Only the 2025-era half needs
          // the wrapper — a 2026-07-28 request answers for itself off its own
          // envelope — but a guarded tool that cannot tell whether the caller
          // can be shown a prompt returns one the SDK then refuses to deliver,
          // and that refusal reaches the caller as an unexplained protocol
          // error it had no chance to catch.
          withCallerCapabilities(declaredCapabilitiesFrom(server), () =>
            // THE CALL ITSELF, made ambient for a confirm gate inside the
            // handler (`confirm-pending.ts`): on a server with a confirm tool,
            // phase 1 keeps these arguments so phase 2 can be the token alone.
            // The SDK passes `(args, ctx)` to a tool with an input schema and
            // `(ctx)` to one without; only the former has arguments to keep.
            withToolCall({ server, tool: String(name), args: args.length >= 2 ? args[0] : undefined }, () => {
              let result: CallToolResult | Promise<CallToolResult>;
              try {
                result = cb(...args);
              } catch (err) {
                return hintResultOrRethrow(err);
              }
              return result instanceof Promise ? result.catch(hintResultOrRethrow) : result;
            }),
          ),
        mcpRequestFrom(args),
      );
    // Kept per server so a confirm tool can replay this handler — through this
    // same wrapper, so the replay gets the hints, cancellation and capture too.
    rememberToolHandler(server, String(name), wrapped);
    return register(name, config, wrapped);
  };
}

/**
 * Build an {@link McpServer}, print the optional stderr banner, and apply every
 * tool registrar (awaiting async ones) — but do **not** serve it. Serving is
 * {@link runMcp}'s job (or the caller's), which keeps this usable from tests
 * and from custom boot sequences.
 *
 * This is the **factory body**, and that is how to hand it to a serving entry:
 * `serveStdio(() => createMcpServer({…}))` over stdio,
 * `createMcpHandler(() => createMcpServer({…}))` over HTTP. Do NOT
 * `server.connect(new StdioServerTransport())` the result — an instance no
 * entry constructed stays 2025-era and answers `server/discover` with
 * `-32601 Method not found` (see this module's header). {@link runMcp} is that
 * wiring for the stdio case.
 */
export async function createMcpServer<TDeps = unknown>(
  opts: CreateMcpServerOptions<TDeps>,
): Promise<McpServer> {
  const server = new McpServer(
    { name: opts.name, version: opts.version },
    {
      supportedProtocolVersions: [...SERVER_PROTOCOL_VERSIONS],
      ...(opts.maxToolInputElements !== undefined ? { maxToolInputElements: opts.maxToolInputElements } : {}),
      ...(opts.instructions !== undefined ? { instructions: opts.instructions } : {}),
    },
  );
  // The SDK keeps serverInfo private, so record it where the healthcheck
  // factories can read it: every `<prefix>_healthcheck` then reports the
  // running server's name and version with no change in the consumer
  // (`src/internal/server-info.ts`). Before the registrars, which may read it.
  recordServerInfo(server, { name: opts.name, version: opts.version });

  // Before the registrars run, so every tool they register is wrapped.
  if (opts.surfaceHints !== false) surfaceToolHints(server);

  if (opts.banner !== undefined) {
    // stderr only: stdout carries the JSON-RPC frames over stdio transport.
    console.error(opts.banner);
  }

  // `deps` is intentionally cast: when omitted, registrars that declare a deps
  // type are the caller's responsibility (they passed deps if they need it).
  const deps = opts.deps as TDeps;
  for (const register of opts.tools) {
    await register(server, deps);
  }

  return server;
}

/** Signals {@link withGracefulShutdown} listens for. */
export type ShutdownSignal = 'SIGINT' | 'SIGTERM';

/**
 * What triggered a graceful shutdown: one of the {@link ShutdownSignal}s, or
 * `'stdin-eof'` — the host hung up its end of the stdio pipe (see
 * {@link GracefulShutdownOptions.stdin}).
 */
export type ShutdownReason = ShutdownSignal | 'stdin-eof';

/**
 * Anything {@link withGracefulShutdown} can tear down. Both shapes it is handed
 * in practice satisfy it identically: an {@link McpServer}, and the
 * {@link StdioServerHandle} {@link runMcp} returns.
 */
export interface Closeable {
  close(): Promise<void>;
}

/** Options for {@link withGracefulShutdown}. */
export interface GracefulShutdownOptions {
  /**
   * Extra cleanup to run on shutdown, before the server is closed — typically
   * `() => client.close()` to release the fetchproxy WebSocket bridge / direct
   * sockets so ports don't leak between host restarts. Receives what triggered
   * shutdown — a signal name, or `'stdin-eof'`. Errors are logged, never fatal.
   */
  onSignal?: (reason: ShutdownReason) => void | Promise<void>;
  /**
   * Call `process.exit(0)` after cleanup completes. Default `true` (matches the
   * fleet's `process.exit(0)`). Set `false` in tests so the process survives.
   */
  exit?: boolean;
  /**
   * Upper bound (ms) on `onSignal` + `close`. When cleanup has not settled by
   * then, it is abandoned (logged) and the process exits. Default `5000`.
   * Must be a finite number > 0. Only meaningful with `exit` on.
   */
  timeoutMs?: number;
  /**
   * Grace window (ms) after the first signal during which a repeat signal is
   * ignored rather than treated as "exit now". Under `npx` a single Ctrl-C can
   * deliver SIGINT twice within a few milliseconds (once to the process group,
   * once forwarded by npx); without the window that duplicate would skip the
   * cleanup. A repeat arriving after the window still forces an immediate
   * exit. Default `500`. `0` disables the window. Must be a finite number >= 0.
   */
  repeatSignalGraceMs?: number;
  /**
   * Also shut down when this stream ends or closes. {@link runMcp} passes
   * `process.stdin` when it serves stdio: the MCP stdio binding makes stdin EOF
   * the primary shutdown signal — the host hanging up (window closed, session
   * restarted, host crashed) — and on Windows the only one, since no signal
   * reaches the child. SDK 2.1's `StdioServerTransport` closes itself on EOF,
   * but that alone exits only a process holding nothing else: a fleet MCP's
   * fetchproxy bridge socket keeps the loop alive, so without running
   * `onSignal` here the process lingers as a zombie until killed by hand.
   * An EOF during a shutdown already in progress is ignored.
   */
  stdin?: NodeJS.ReadableStream;
}

/** Default bound on graceful-shutdown cleanup. */
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5000;
/** Default window in which a repeat signal is treated as a duplicate delivery. */
const DEFAULT_REPEAT_SIGNAL_GRACE_MS = 500;

/**
 * Wire SIGINT/SIGTERM (and, with `stdin`, its EOF) to a one-shot graceful
 * shutdown: run `onSignal` (e.g.
 * close the client/transport), close `target`, then `process.exit(0)` (unless
 * `exit: false`). A throwing `onSignal`/`close` is logged but still exits
 * cleanly, and cleanup that never settles is abandoned after `timeoutMs`
 * (default 5s), so a wedged cleanup can't hang the host. A second signal while
 * shutdown is in progress forces an immediate exit (with `exit: false` it is
 * ignored, as before) — but only once `repeatSignalGraceMs` (default 500ms)
 * has passed since the first. Under `npx` a single Ctrl-C can deliver SIGINT
 * twice (once to the process group, once forwarded by npx) within a few
 * milliseconds; that duplicate lands inside the window and is ignored, so the
 * cleanup still runs. A deliberate second Ctrl-C after the window still exits
 * at once.
 *
 * `target` is the {@link StdioServerHandle} when called from {@link runMcp} —
 * closing the handle closes whichever instance the connection pinned *and* the
 * transport under it, which is strictly more than closing a server was. A bare
 * {@link McpServer} is still accepted and behaves as before.
 */
export function withGracefulShutdown(
  target: Closeable,
  opts: GracefulShutdownOptions = {},
): void {
  const shouldExit = opts.exit ?? true;
  if (opts.timeoutMs !== undefined && !(Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0)) {
    throw new RangeError('withGracefulShutdown: timeoutMs must be a finite number greater than 0.');
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  if (
    opts.repeatSignalGraceMs !== undefined &&
    !(Number.isFinite(opts.repeatSignalGraceMs) && opts.repeatSignalGraceMs >= 0)
  ) {
    throw new RangeError('withGracefulShutdown: repeatSignalGraceMs must be a finite number >= 0.');
  }
  const repeatGraceMs = opts.repeatSignalGraceMs ?? DEFAULT_REPEAT_SIGNAL_GRACE_MS;
  let shuttingDown = false;
  let firstSignalAt = 0;
  let exited = false;

  const exitOnce = (): void => {
    if (exited) return;
    exited = true;
    process.exit(0);
  };

  const handler = (signal: ShutdownReason): void => {
    if (shuttingDown) {
      // A hang-up is not a request to hurry: only a repeated signal is.
      if (signal === 'stdin-eof') return;
      // A repeat inside the grace window is a duplicate delivery of the same
      // interrupt (npx forwards SIGINT to a child that already got it), not a
      // second request: let the cleanup finish.
      if (Date.now() - firstSignalAt < repeatGraceMs) return;
      // The host asked again: stop waiting on cleanup.
      if (shouldExit) {
        console.error(`[mcp-utils] second ${signal} during shutdown — exiting now`);
        exitOnce();
      }
      return;
    }
    shuttingDown = true;
    firstSignalAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (shouldExit) {
      timer = setTimeout(() => {
        console.error(`[mcp-utils] graceful shutdown on ${signal} did not finish in ${timeoutMs}ms — exiting`);
        exitOnce();
      }, timeoutMs);
      timer.unref?.();
    }
    void (async () => {
      try {
        if (opts.onSignal) await opts.onSignal(signal);
        await target.close();
      } catch (err) {
        console.error(
          `[mcp-utils] error during graceful shutdown on ${signal}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        if (shouldExit) exitOnce();
      }
    })();
  };

  process.on('SIGINT', () => handler('SIGINT'));
  process.on('SIGTERM', () => handler('SIGTERM'));
  if (opts.stdin) {
    // 'end' is a clean EOF; 'close' also covers a pipe torn down without one.
    // The second to fire lands in the shuttingDown guard above.
    opts.stdin.once('end', () => handler('stdin-eof'));
    opts.stdin.once('close', () => handler('stdin-eof'));
  }
}

/** Options for {@link runMcp} — {@link createMcpServer}'s plus lifecycle wiring. */
export interface RunMcpOptions<TDeps = unknown> extends CreateMcpServerOptions<TDeps> {
  /**
   * Graceful-shutdown wiring. `true` (default) installs SIGINT/SIGTERM handlers
   * that close the {@link StdioServerHandle}, plus — when serving the process's
   * own stdio — a stdin-EOF handler, so the process exits when the host hangs
   * up. `false` skips them. An object is passed to {@link withGracefulShutdown}
   * (e.g. `{ onSignal: () => client.close() }`), with `stdin` defaulted the
   * same way.
   */
  shutdown?: boolean | GracefulShutdownOptions;
  /**
   * How a 2025-era opening (a claim-less `initialize`, or any claim-less
   * message) is handled. Defaults to `'serve'` — the connection is pinned to a
   * 2025-era instance from the same factory and served exactly as a hand-wired
   * stdio server served it.
   *
   * The default is deliberate and should stay: `'reject'` answers such an
   * opening with the unsupported-protocol-version error, which silently drops
   * every host that has not moved to the 2026 revision. A fleet MCP is reached
   * by hosts we do not control, so the cost of serving an old client is a
   * second instance and the cost of rejecting one is an MCP that looks broken.
   */
  legacy?: 'serve' | 'reject';
  /**
   * Out-of-band errors from the stdio entry — a factory that threw, a wire
   * failure, a malformed opening. Defaults to a one-line stderr log.
   *
   * There is a reason this has a default rather than being optional-and-silent:
   * with the factory model a registrar no longer throws out of `runMcp` (there
   * is no instance until a client connects), so without a sink a boot-time
   * misconfiguration would be invisible on both channels.
   *
   * IT ALSO CHANGES WHAT A BOOT FAILURE LOOKS LIKE, and an operator needs to
   * know which signal to watch. Under the old `await runMcp(...)` a throwing
   * registrar rejected and the process exited non-zero — the host saw "server
   * failed to start". Now the entry catches it, reports here, and KEEPS THE
   * CONNECTION OPEN answering `-32603 Internal server error`, re-running the
   * factory on every request. So a misconfigured server presents as connected
   * and broken rather than as dead, and stderr is the only place that says so.
   * The fleet's deferred-config-error pattern means registrars are not supposed
   * to throw at boot, which is why this is a documented consequence and not a
   * defect — but it is the failure mode to recognise.
   */
  onerror?: (error: Error) => void;
}

/**
 * The whole boot in one call: print the banner, serve stdio through
 * {@link serveStdio} with {@link createMcpServer} as the factory, and install
 * graceful-shutdown handlers. Returns the {@link StdioServerHandle}.
 *
 * Pattern-A and Pattern-B MCPs both build their client/transport in `deps` and
 * pass `onSignal: () => client.close()` via `shutdown`, so this stays agnostic
 * to how creds are resolved.
 *
 * ## What callers must know about the factory
 *
 * The serving entry owns the era decision, so **the registrars run per served
 * instance, not once at boot**: once for a connection, and a second time when
 * a client probes with `server/discover` and then falls back to the 2025-era
 * `initialize` (the probe instance is discarded). Anything expensive or
 * credential-bearing therefore belongs in `deps`, built ONCE before this call,
 * exactly as the deferred-config-error pattern already asks — a lazy
 * `getClient` built outside and threaded through `deps` keeps resolving
 * credentials once, while a client constructed inside a registrar would be
 * rebuilt per instance. Registrars must also be side-effect-free beyond
 * registering (no port binds, no `process.on`).
 *
 * `banner` is printed HERE, once, before anything is served — not inside the
 * factory — so a two-instance connection still logs one line.
 *
 * Returns synchronously: there is no server instance yet to return, which is
 * why the old `Promise<McpServer>` could not be kept honest. `await runMcp(…)`
 * still compiles and still means "boot the server", which is what every fleet
 * consumer writes.
 */
export function runMcp<TDeps = unknown>(opts: RunMcpOptions<TDeps>): StdioServerHandle {
  // Hoisted out of the factory: one boot, one banner, however many instances
  // the connection's opening exchange ends up constructing.
  if (opts.banner !== undefined) {
    // stderr only: stdout carries the JSON-RPC frames over stdio transport.
    console.error(opts.banner);
  }

  const spec: TransportSpec = opts.transport ?? 'stdio';

  const handle = serveStdio(() => createMcpServer({ ...opts, banner: undefined }), {
    legacy: opts.legacy ?? 'serve',
    onerror:
      opts.onerror ??
      ((error: Error) => {
        // Through `redactSecrets` like every other error this package formats.
        // It matters more here than most: this sink is the only channel a
        // boot-time failure has left (the entry no longer lets a throwing
        // registrar exit the process), and the things that throw at boot are
        // exactly the credential-shaped ones — a bad token, a malformed
        // connection string — so the unredacted message is the likeliest to
        // carry a secret into a log an operator then pastes somewhere.
        console.error(`[mcp-utils] stdio server error: ${redactSecrets(error.message)}`);
      }),
    // `'stdio'` means "let the entry make its own StdioServerTransport over
    // this process"; anything else is the caller's transport, which the entry
    // then owns (it starts it, pumps it, and closes it with the handle).
    ...(spec === 'stdio' ? {} : { transport: spec }),
  });

  const shutdown = opts.shutdown ?? true;
  if (shutdown !== false) {
    // Only our own stdio: a caller-supplied transport's EOF is not this
    // process's stdin, and its lifetime is the caller's to decide.
    const stdinDefault = spec === 'stdio' ? { stdin: process.stdin } : {};
    withGracefulShutdown(handle, { ...stdinDefault, ...(shutdown === true ? {} : shutdown) });
  }

  return handle;
}
