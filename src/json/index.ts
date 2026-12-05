/**
 * Narrowing readers for untyped upstream JSON. `isRecord`/`asRecord` are
 * defined in 17+ fleet repos and `function str(` in 30+ (apple-icloud alone has
 * five copies), with drift: some trim, some treat `''` as a value, some coerce
 * numeric strings (fleet centralization 2026-12-05, code-A N8, code-B A10,
 * code-C, code-D A14, code-E). These fix one meaning per name and make the
 * variations explicit options.
 *
 * Zero imports; part of the core barrel.
 */

/** An object keyed by string, as `JSON.parse` produces. */
export type JsonRecord = Record<string, unknown>;

/** `true` for a non-null, non-array object. */
export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `value` when it {@link isRecord}, else `undefined` (use `?? {}` for an empty fallback). */
export function asRecord(value: unknown): JsonRecord | undefined {
  return isRecord(value) ? value : undefined;
}

/** Options for {@link asString}. */
export interface AsStringOptions {
  /** Return the value trimmed. Default `false` (returned as given). */
  trim?: boolean;
  /** Return `''` / whitespace-only strings instead of `undefined`. Default `false`. */
  allowEmpty?: boolean;
}

/**
 * A string, or `undefined`. Non-strings are never coerced. A blank
 * (empty or whitespace-only) string counts as absent unless `allowEmpty`.
 */
export function asString(value: unknown, opts: AsStringOptions = {}): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (!opts.allowEmpty && value.trim() === '') return undefined;
  return opts.trim ? value.trim() : value;
}

/** Options for {@link asNumber}. */
export interface AsNumberOptions {
  /** Also accept a string that is wholly a decimal number (`' -2.5 '`; not `'3px'`, `'0x10'`, `''`). */
  numericString?: boolean;
}

const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** A finite number, or `undefined`. `NaN` and `±Infinity` are absent. */
export function asNumber(value: unknown, opts: AsNumberOptions = {}): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (opts.numericString && typeof value === 'string') {
    const s = value.trim();
    if (!DECIMAL.test(s)) return undefined;
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** A boolean, or `undefined`. `'true'` and `1` are not booleans. */
export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

/** `value` when it is an array, else `[]`. (Unlike `toArray`, a scalar is not wrapped.) */
export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The non-blank strings of an array (anything else dropped); `[]` for a non-array. */
export function asStringArray(value: unknown): string[] {
  return asArray(value).filter((v): v is string => asString(v) !== undefined);
}

/** The first argument that is a non-blank string, or `undefined`. */
export function firstString(...values: unknown[]): string | undefined {
  for (const v of values) {
    const s = asString(v);
    if (s !== undefined) return s;
  }
  return undefined;
}
