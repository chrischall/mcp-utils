/**
 * Confirm-flow and small fixture helpers for tool tests.
 *
 * Consolidates `tests/confirm-helpers.ts` / `tests/helpers.ts` copies in ~29
 * repos (artsonia `phaseOne`/`callConfirmed`/`ACCEPT`/`DECLINE`/
 * `restoreConfirmEnvAfterEach`, asc `confirmedCall`/`textOf`, honeybook
 * `restoreConfirmEnv`, freshbooks, gemini, ioffice, kiaaccess, and the inline
 * `confirmed()` copies in alexa, bga, concur, band, alphaportal …) and the
 * `fakeJwt` copies (band, concur, creditkarma, onehome, signupgenius, toasttab).
 */
import { afterEach } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { TestHarness, TestHarnessOptions } from './index.js';

/** A client that CAN be prompted and accepts every confirmation. */
export const ELICIT_ACCEPT: TestHarnessOptions = {
  elicitation: async () => ({ action: 'accept', content: { confirmed: true } }),
};

/** A client that CAN be prompted and declines every confirmation. */
export const ELICIT_DECLINE: TestHarnessOptions = {
  elicitation: async () => ({ action: 'decline' }),
};

/** Phase 1 of the confirm-token flow, as the confirm kit returns it. */
export interface ConfirmPreview {
  status: 'confirmation-required';
  confirmToken: string;
  /** Set when a `registerConfirmTool` tool takes the token instead of a repeat call. */
  confirmTool?: string;
  preview?: unknown;
  [key: string]: unknown;
}

/**
 * Call `name` on a harness that cannot be prompted and assert it stopped at
 * `confirmation-required` with a token; returns that phase-1 body. Throws,
 * quoting the result, when the tool acted (or failed) instead.
 */
export async function confirmPreview(h: TestHarness, name: string, args: Record<string, unknown> = {}): Promise<ConfirmPreview> {
  const text = textOf(await h.callTool(name, args));
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const b = body as Partial<ConfirmPreview> | undefined;
  if (!b || b.status !== 'confirmation-required' || typeof b.confirmToken !== 'string') {
    throw new Error(`confirmPreview: expected ${name} to stop at confirmation-required with a confirmToken, got ${text}`);
  }
  return b as ConfirmPreview;
}

/**
 * Both phases: preview, then confirm — by repeating the call with the token,
 * or, when phase 1 names a `confirmTool`, by calling that tool with only the
 * token. Returns phase 2's raw result.
 */
export async function callConfirmed(h: TestHarness, name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> {
  const { confirmToken, confirmTool } = await confirmPreview(h, name, args);
  return typeof confirmTool === 'string'
    ? h.callTool(confirmTool, { confirmToken })
    : h.callTool(name, { ...args, confirmToken });
}

/** Every text block of a tool result, joined by newlines (`''` when there are none). */
export function textOf(result: Pick<CallToolResult, 'content'>): string {
  return (result.content ?? [])
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map((b) => b.text)
    .join('\n');
}

/** Options for {@link fakeJwt}. */
export interface FakeJwtOptions {
  /** The `alg` header (default `none`). */
  alg?: string;
  /** Extra header fields (`kid`, …). */
  header?: Record<string, unknown>;
  /** The signature segment, verbatim (default `sig`). */
  signature?: string;
}

/**
 * An unsigned JWT carrying `claims` — for code that DECODES tokens (expiry,
 * subject) and never verifies them. Never use it where a signature is checked.
 */
export function fakeJwt(claims: Record<string, unknown>, options: FakeJwtOptions = {}): string {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${enc({ alg: options.alg ?? 'none', typ: 'JWT', ...options.header })}.${enc(claims)}.${options.signature ?? 'sig'}`;
}

/** The env the confirm kit reads — what a confirm test that flips modes must restore. */
export const CONFIRM_ENV_KEYS = ['MCP_CONFIRM_MODE', 'MCP_CONFIRM_TTL_SECONDS', 'MCP_CONFIRM_SECRET', 'MCP_CONFIRM_ELICITATION'] as const;

/**
 * Snapshot the named env keys now (or every key matching the RegExp) and
 * restore them after every test in the enclosing scope: changed keys get their
 * old value back, keys a test added are deleted. Call at describe/file level.
 */
export function restoreEnvAfterEach(keys: readonly string[] | RegExp = CONFIRM_ENV_KEYS): void {
  const matches = (k: string) => (keys instanceof RegExp ? keys.test(k) : keys.includes(k));
  const saved = Object.fromEntries(Object.keys(process.env).filter(matches).map((k) => [k, process.env[k]]));
  afterEach(() => {
    const names = new Set([...Object.keys(process.env).filter(matches), ...(keys instanceof RegExp ? [] : keys)]);
    for (const k of names) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}
