/**
 * The env-driven session cache every cookie/bearer fleet server re-wrote as its
 * own `session-cache.ts` / `token-cache.ts` (fleet centralization 2026-12-05,
 * code-A N7 / code-B A6): crowntowncompost, artsonia, canvas-parent, evite,
 * infinitecampus, ofw, schoolpass, signupgenius — and the `reportCacheWriteFailure`
 * stderr reporter, copied into those plus microsoft-teams, myhotlunchbox,
 * office-outlook, resy, simplisafe, skylight and zola (15 copies).
 *
 * Every copy had the same four moves:
 *  1. `parseBoolEnv('<P>_SESSION_CACHE', { default: true })` — off means `null`;
 *  2. `resolveStateFile({ envVar: '<P>_SESSION_FILE', subdir, fileName })`;
 *  3. a NUL-joined credential binding (first part case-folded), `null` when
 *     there is nothing to bind to — and then no cache at all;
 *  4. `createFileStatePersistence({ filePath, boundTo, validate })`.
 */
import { parseBoolEnv, type EnvSource } from '../config/index.js';
import { messageOf, redactSecrets } from '../errors/index.js';
import { createFileStatePersistence, resolveStateFile, type SyncStatePersistence } from './index.js';

/**
 * A `boundTo` value for {@link createFileStatePersistence}: `kind` and `parts`
 * joined on NUL, the FIRST part trimmed and lower-cased (it is the login, which
 * the upstream compares case-insensitively), later parts verbatim (a password
 * may begin or end with a space). `null` when any part is missing or blank —
 * there is then nothing that proves a record belongs to this configuration.
 *
 * NUL rather than a space: a space-joined pair collides with a different pair
 * by shifting the boundary (`"a b" + "c"` vs `"a" + "b c"`). Only a salted
 * digest of the result is ever written.
 */
export function credentialBinding(kind: string, ...parts: Array<string | null | undefined>): string | null {
  const out: string[] = [kind];
  for (const [i, part] of parts.entries()) {
    if (part === undefined || part === null || part.trim() === '') return null;
    out.push(i === 0 ? part.trim().toLowerCase() : part);
  }
  return out.join('\u0000');
}

/** Options for {@link createEnvSessionCache}. */
export interface EnvSessionCacheOptions<T> {
  /** Env-var stem: reads `<envPrefix>_SESSION_CACHE` and `<envPrefix>_SESSION_FILE`. */
  envPrefix: string;
  /** Directory under {@link resolveStateDir}, e.g. `'.crowntowncompost-mcp'`. */
  subdir: string;
  /** File name in that directory. Default `'session.json'`. */
  fileName?: string;
  /**
   * What the record is bound to — usually {@link credentialBinding}. `null`
   * disables the cache: a record that cannot be tied to a credential could be
   * handed to the wrong one.
   */
  boundTo: string | null;
  /** Narrow the stored JSON to `T`, `null` to reject it. */
  validate: (raw: unknown) => T | null;
  /** Environment to read. Default `process.env`. */
  env?: EnvSource;
}

const ENV_STEM = /^[A-Z][A-Z0-9_]*$/;

/**
 * The session cache, or `null` when it must not be used (`<P>_SESSION_CACHE`
 * off, or nothing to bind to). The file is `<P>_SESSION_FILE` when set, else
 * `<MCP_DATA_DIR|HOME>/<subdir>/<fileName>` — 0600, atomic, bound to a salted
 * digest of `boundTo`. Pass {@link reportCacheWriteFailure} as the manager's
 * `onPersistError`.
 */
export function createEnvSessionCache<T>(opts: EnvSessionCacheOptions<T>): SyncStatePersistence<T> | null {
  if (!ENV_STEM.test(opts.envPrefix)) {
    throw new Error(`envPrefix ${JSON.stringify(opts.envPrefix)} must be an env-var stem like "CROWNTOWN".`);
  }
  const env = opts.env ?? process.env;
  if (!parseBoolEnv(`${opts.envPrefix}_SESSION_CACHE`, { env, default: true })) return null;
  if (opts.boundTo === null) return null;
  return createFileStatePersistence<T>({
    filePath: resolveStateFile({
      env,
      envVar: `${opts.envPrefix}_SESSION_FILE`,
      subdir: opts.subdir,
      fileName: opts.fileName ?? 'session.json',
    }),
    boundTo: opts.boundTo,
    validate: opts.validate,
  });
}

/** Options for {@link reportCacheWriteFailure}. */
export interface CacheWriteFailureOptions {
  /** What failed to cache. Default `'the session'`. */
  what?: string;
  /** What every restart costs until it is fixed. Default `'sign in again'`. */
  consequence?: string;
}

/**
 * An `onPersistError` reporter: one stderr line,
 * `[<server>] could not cache <what> (<cause>); continuing without the cache —
 * every restart will <consequence> until this is fixed.`
 *
 * Not fatal — the session is re-mintable — but worth saying, because a
 * read-only data dir otherwise looks exactly like a server that never caches.
 * The cause is redacted. stderr only: stdout is the JSON-RPC channel.
 */
export function reportCacheWriteFailure(
  serverName: string,
  opts: CacheWriteFailureOptions = {},
): (err: unknown) => void {
  const what = opts.what ?? 'the session';
  const consequence = opts.consequence ?? 'sign in again';
  return (err: unknown) => {
    console.error(
      `[${serverName}] could not cache ${what} (${redactSecrets(messageOf(err))}); continuing without the ` +
        `cache — every restart will ${consequence} until this is fixed.`,
    );
  };
}
