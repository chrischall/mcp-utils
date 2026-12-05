/**
 * The deferred required-env secret — the "configError holder" ~29 fleet repos
 * hand-roll (tempo, splitwise, tripadvisor, viator, workvivo, workday, vibo,
 * warapp, …; fleet centralization 2026-12-05, code-E A5):
 *
 * ```ts
 * try { key = requireEnvVar('X') } catch { configError = new McpToolError(…) }
 * private requireKey() { if (configError) throw configError; return key! }
 * ```
 *
 * The server must BOOT without the secret (a host's install-time smoke test
 * lists tools before anyone has configured anything), and the first tool call
 * must then fail with the remediation. `runMcp`'s docs describe the pattern;
 * this provides it.
 */
import { McpToolError } from '../errors/index.js';
import { readEnvVar, type EnvSource } from './index.js';

/** Options for {@link deferredEnv}. */
export interface DeferredEnvOptions {
  /** Remediation carried as the error's `hint`. */
  hint?: string;
  /** The error message. Default `'<KEY> is not set.'` */
  message?: string;
  /** Environment to read. Default `process.env`. */
  env?: EnvSource;
  /** As {@link ReadEnvOptions.trim}: `false` keeps a secret verbatim. Default `true`. */
  trim?: boolean;
}

/** A required env value whose absence is reported on use, not at boot. */
export interface DeferredEnv {
  /** Whether the variable was set (through {@link readEnvVar}'s hardening). */
  readonly configured: boolean;
  /** The value, or `undefined` when unset. */
  readonly value: string | undefined;
  /** The error {@link DeferredEnv.get} throws, or `null` when configured. */
  readonly error: McpToolError | null;
  /** The value, or throw {@link DeferredEnv.error}. Safe to pass detached (`getToken: key.get`). */
  get(): string;
}

/**
 * Read `key` ONCE, now, through {@link readEnvVar} (blank, `'null'`,
 * `'undefined'` and `${...}` placeholders are unset). Never throws here; an
 * unset value makes `get()` throw an {@link McpToolError} with
 * `kind: 'no_credential'` and the given hint. The value never appears in the
 * error.
 */
export function deferredEnv(key: string, opts: DeferredEnvOptions = {}): DeferredEnv {
  const value = readEnvVar(key, { env: opts.env, trim: opts.trim });
  const error =
    value === undefined
      ? new McpToolError(opts.message ?? `${key} is not set.`, {
          kind: 'no_credential',
          ...(opts.hint !== undefined ? { hint: opts.hint } : {}),
        })
      : null;
  return {
    configured: value !== undefined,
    value,
    error,
    get: () => {
      if (error) throw error;
      return value as string;
    },
  };
}
