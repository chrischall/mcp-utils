/**
 * The tool-surface contract checks: annotations and `_meta.mint` hints, read
 * off a `tools/list` (from {@link listBundleTools} or {@link listRegisteredTools}).
 *
 * Consolidates `tests/tool-annotations.test.ts` (57 repos) and
 * `tests/hints.test.ts` (tock, skylight, band, … ~70 repos restate the mint
 * vocabulary). Each check returns problems rather than asserting, in the
 * `versionSyncTest` style, so a test reads `expect(problems).toEqual([])` and a
 * failure lists every offender at once.
 *
 * ## The annotation rules, and the drift they resolve
 *
 * 1. Every tool sets an explicit boolean `readOnlyHint`.
 * 2. Every tool sets an explicit boolean `openWorldHint` (waivable) — the spec
 *    default is `true`, which is right only by accident.
 * 3. Every tool whose `readOnlyHint !== true` declares a boolean
 *    `destructiveHint`. The fleet copies split here: crowntowncompost tested
 *    `readOnlyHint === false`, etix `!== true`. They differ exactly when
 *    `readOnlyHint` is missing — and the spec default for a missing
 *    `readOnlyHint` is `false`, so a host treats that tool as a write and, with
 *    no `destructiveHint`, as a DESTRUCTIVE one. `!== true` is the correct
 *    (stricter) rule and the one implemented: a tool with no `readOnlyHint` is
 *    reported both as missing it and as an undeclared write.
 * 4. No read claims `destructiveHint: true` (a contradiction hosts resolve by
 *    ignoring the destructive flag).
 * 5. No read claims `idempotentHint: false` — a read is idempotent by
 *    definition, and `toolAnnotations` never emits that.
 * 6. Any hint that IS present must be a boolean.
 */
import { expect } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { MINT_READ_INTENTS, validateMintHint, type MintDomain } from '../mint/index.js';
import type { ListedTool } from './boot.js';

const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const;

/** Tool names (or `tool.hint` for {@link AnnotationViolations.nonBooleanHints}) per broken rule. */
export interface AnnotationViolations {
  /** Rule 1: no boolean `readOnlyHint`. */
  missingReadOnly: string[];
  /** Rule 2: no boolean `openWorldHint`. */
  missingOpenWorld: string[];
  /** Rule 3: a write (`readOnlyHint !== true`) without a boolean `destructiveHint`. */
  undeclaredDestructive: string[];
  /** Rule 4: `readOnlyHint: true` with `destructiveHint: true`. */
  destructiveReads: string[];
  /** Rule 5: `readOnlyHint: true` with `idempotentHint: false`. */
  nonIdempotentReads: string[];
  /** Rule 6: `tool.hint` entries whose value is present but not a boolean. */
  nonBooleanHints: string[];
}

/** Options for {@link annotationViolations}. */
export interface AnnotationRuleOptions {
  /** Require an explicit `openWorldHint` (default true). */
  requireOpenWorld?: boolean;
  /** Tool names skipped entirely. */
  exempt?: readonly string[];
}

/** Check every tool against the fleet annotation rules (see the module header). */
export function annotationViolations(
  tools: readonly ListedTool[],
  options: AnnotationRuleOptions = {},
): AnnotationViolations {
  const out: AnnotationViolations = {
    missingReadOnly: [],
    missingOpenWorld: [],
    undeclaredDestructive: [],
    destructiveReads: [],
    nonIdempotentReads: [],
    nonBooleanHints: [],
  };
  const exempt = new Set(options.exempt ?? []);
  for (const tool of tools) {
    if (exempt.has(tool.name)) continue;
    const a = tool.annotations ?? {};
    for (const hint of HINTS) {
      if (a[hint] !== undefined && typeof a[hint] !== 'boolean') out.nonBooleanHints.push(`${tool.name}.${hint}`);
    }
    if (typeof a.readOnlyHint !== 'boolean') out.missingReadOnly.push(tool.name);
    if (options.requireOpenWorld !== false && typeof a.openWorldHint !== 'boolean') out.missingOpenWorld.push(tool.name);
    if (a.readOnlyHint !== true) {
      if (typeof a.destructiveHint !== 'boolean') out.undeclaredDestructive.push(tool.name);
    } else {
      if (a.destructiveHint === true) out.destructiveReads.push(tool.name);
      if (a.idempotentHint === false) out.nonIdempotentReads.push(tool.name);
    }
  }
  return out;
}

/** {@link annotationViolations} flattened to one readable line per finding; `[]` when clean. */
export function annotationProblems(tools: readonly ListedTool[], options: AnnotationRuleOptions = {}): string[] {
  const v = annotationViolations(tools, options);
  return [
    ...v.nonBooleanHints.map((h) => `${h}: present but not a boolean`),
    ...v.missingReadOnly.map((n) => `${n}: readOnlyHint must be an explicit boolean`),
    ...v.missingOpenWorld.map((n) => `${n}: openWorldHint must be an explicit boolean`),
    ...v.undeclaredDestructive.map((n) => `${n}: a write (readOnlyHint !== true) must declare a boolean destructiveHint`),
    ...v.destructiveReads.map((n) => `${n}: a read-only tool cannot be destructiveHint: true`),
    ...v.nonIdempotentReads.map((n) => `${n}: a read-only tool cannot be idempotentHint: false`),
  ];
}

/** Options for {@link mintHintReport}. */
export interface MintHintReportOptions {
  /** The server's tool prefix (`tock`): aliases must not start with `<prefix>_`, and the healthcheck defaults to `<prefix>_healthcheck`. */
  prefix?: string;
  /** Every hint must carry this domain. */
  domain?: MintDomain;
  /** Tools skipped entirely. */
  exempt?: readonly string[];
  /** The healthcheck's name — not required to carry a hint (validated if it does). `false` for none. */
  healthcheck?: string | false;
  /** Require a hint on every non-exempt tool but the healthcheck (default true). */
  requireOnEvery?: boolean;
}

/** What {@link mintHintReport} found. */
export interface MintHintReport {
  /** Every contract breach, `tool: problem`; `[]` when clean. */
  problems: string[];
  /** Tool names grouped by declared intent — assert it against the repo's intent table. */
  byIntent: Record<string, string[]>;
  /** Tools marked canonical. */
  canonical: string[];
  /** Tools that should carry a hint and do not. */
  missing: string[];
}

/**
 * Check every tool's `_meta.mint` against the mcp-host contract
 * ({@link validateMintHint}, with the tool's input properties and read-only
 * flag) plus the surface-level rules the per-repo `hints.test.ts` copies add:
 * one domain per server, no prefixed aliases, at most one canonical tool per
 * read intent, and a hint on every tool but the healthcheck.
 */
export function mintHintReport(tools: readonly ListedTool[], options: MintHintReportOptions = {}): MintHintReport {
  const problems: string[] = [];
  const byIntent: Record<string, string[]> = {};
  const canonical: string[] = [];
  const missing: string[] = [];
  const exempt = new Set(options.exempt ?? []);
  const healthcheck =
    options.healthcheck === false ? undefined : (options.healthcheck ?? (options.prefix ? `${options.prefix}_healthcheck` : undefined));
  const aliasPrefix = options.prefix ? `${options.prefix}_` : undefined;

  for (const tool of tools) {
    if (exempt.has(tool.name)) continue;
    const hint = tool._meta?.mint;
    if (hint === undefined) {
      if (options.requireOnEvery !== false && tool.name !== healthcheck) {
        missing.push(tool.name);
        problems.push(`${tool.name}: no _meta.mint hint (every tool but the healthcheck joins a group)`);
      }
      continue;
    }
    const readOnly = tool.annotations?.readOnlyHint;
    for (const p of validateMintHint(hint, {
      inputProperties: tool.inputSchema?.properties ?? {},
      ...(typeof readOnly === 'boolean' ? { readOnly } : {}),
    })) {
      problems.push(`${tool.name}: ${p}`);
    }
    if (typeof hint !== 'object' || hint === null) continue;
    const h = hint as Record<string, unknown>;
    if (options.domain !== undefined && h.domain !== undefined && h.domain !== options.domain) {
      problems.push(`${tool.name}: domain ${JSON.stringify(h.domain)} is not the server's domain "${options.domain}"`);
    }
    if (aliasPrefix && Array.isArray(h.aliases)) {
      for (const alias of h.aliases) {
        if (typeof alias === 'string' && alias.startsWith(aliasPrefix)) {
          problems.push(`${tool.name}: alias ${JSON.stringify(alias)} starts with the tool prefix "${aliasPrefix}"`);
        }
      }
    }
    if (typeof h.intent === 'string') (byIntent[h.intent] ??= []).push(tool.name);
    if (h.canonical === true) canonical.push(tool.name);
  }

  for (const intent of MINT_READ_INTENTS) {
    const names = tools.filter((t) => canonical.includes(t.name) && (t._meta?.mint as { intent?: unknown })?.intent === intent);
    if (names.length > 1) {
      problems.push(`${intent}: ${names.length} canonical tools (${names.map((t) => t.name).join(', ')}); at most one`);
    }
  }
  return { problems, byIntent, canonical, missing };
}

/** Assert {@link mintHintReport} finds nothing (a vitest `expect`, so the diff lists every problem). */
export function expectMintHintContract(tools: readonly ListedTool[], options: MintHintReportOptions = {}): void {
  const { problems } = mintHintReport(tools, options);
  expect(problems, `_meta.mint contract:\n${problems.join('\n')}`).toEqual([]);
}

/**
 * Register `register` (one function or several) on a fresh server and return
 * its full `tools/list` — annotations, `inputSchema` and `_meta` included,
 * which {@link TestHarness.listTools} trims away. The in-process sibling of
 * {@link listBundleTools}, for repos that test registrars rather than a bundle.
 */
export async function listRegisteredTools(
  register: ((server: McpServer) => unknown) | readonly ((server: McpServer) => unknown)[],
): Promise<ListedTool[]> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  for (const fn of Array.isArray(register) ? register : [register]) await fn(server);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const tools: ListedTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      tools.push(...(page.tools as ListedTool[]));
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  } finally {
    await client.close();
    await server.close();
  }
}
