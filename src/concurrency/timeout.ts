/**
 * Promise deadlines. Consolidates the hand-rolled `Promise.race` + `setTimeout`
 * in alltrails (`client.ts`), band (`chat.ts`) and warapp (the rejecting form),
 * and the fallback-to-null form in asc, artsonia and canvas-parent (fleet
 * centralization 2026-12-05, code-A N9).
 *
 * Neither cancels the underlying work — pass an `AbortSignal` to the work
 * itself for that; `onTimeout` is the hook to abort it.
 */
import { McpToolError } from '../errors/index.js';

/** Options for {@link withTimeout}. */
export interface WithTimeoutOptions {
  /** Names the work in the default error: `'<label> timed out after <ms> ms.'` Default `'The operation'`. */
  label?: string;
  /** Build the rejection instead of the default {@link McpToolError} (`kind: 'timeout'`). */
  error?: () => Error;
  /** Runs once when the deadline fires, before the rejection (e.g. abort the work). */
  onTimeout?: () => void;
}

function checkMs(ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`Timeout must be a finite, non-negative number of ms (got ${ms}).`);
}

/**
 * `promise`, or a rejection once `ms` elapses first. The timer is cleared
 * whichever settles first, and a rejection of `promise` that arrives after the
 * deadline is absorbed rather than surfacing as an unhandled rejection.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, opts: WithTimeoutOptions = {}): Promise<T> {
  checkMs(ms);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      opts.onTimeout?.();
      reject(
        opts.error?.() ??
          new McpToolError(`${opts.label ?? 'The operation'} timed out after ${ms} ms.`, { kind: 'timeout' }),
      );
    }, ms);
  });
  promise.catch(() => {});
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * `promise`'s value, or `fallback` when it rejects or `ms` elapses first —
 * for best-effort enrichment (a directory lookup, a label fetch) that must not
 * hold up or fail the answer it decorates.
 */
export function withTimeoutOr<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  return withTimeout<T | F>(promise, ms).catch(() => fallback);
}
