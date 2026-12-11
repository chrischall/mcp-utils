/**
 * Shared MCP error classes, error wrapping, and bridge-error discrimination.
 *
 * Consolidates the `instanceof`-chains and remediation-message patterns found
 * in `client.ts` / `auth.ts` across the fleet. Every error carries an optional
 * `hint` — a "here's how to fix it" string the tool surface can show the user.
 *
 * The fetchproxy typed-error hierarchy (`Fetchproxy*Error`) is re-exported, not
 * reimplemented; {@link classifyBridgeError} is a thin discriminator over it.
 *
 * Redaction lives here too: {@link redactSecrets} for secret SHAPES, and
 * {@link redactValues} for known secret VALUES that have no shape (skylight-mcp
 * `scrubSecret`, iaqualink-mcp `scrub`/`scrubText` — fleet-audit#1398).
 */

// NOTE: the fetchproxy typed-error hierarchy (Fetchproxy*Error) and the
// `classifyBridgeError` discriminator live in the `@chrischall/mcp-utils/fetchproxy`
// subpath — NOT here. Keeping `@fetchproxy/server` (an optional peer dep) out of
// this core module is what lets bearer-only MCPs import the core barrel without
// installing fetchproxy.

/** Default seconds to wait before retrying a tripped bot-wall (issue #90 tuning). */
export const DEFAULT_BOT_WALL_RETRY_AFTER_S = 30;

/** Default truncation budget for upstream error bodies surfaced to clients. */
export const DEFAULT_ERROR_MESSAGE_MAX = 500;

/**
 * What kind of failure an {@link McpToolError} is, in the vocabulary of the
 * credential healthcheck's arms (`@chrischall/mcp-utils/healthcheck`'s
 * `CredentialHealthcheckArm`, minus `'ok'`):
 *
 *  - `'no_credential'` — nothing to authenticate with;
 *  - `'credential_rejected'` — the far side refused the credential (401/403,
 *    a rejected grant, a GraphQL `UNAUTHENTICATED`);
 *  - `'edge_blocked'` — a CDN/WAF refused the request before the API saw it;
 *  - `'session_expired'` — credentials are fine, but no session is live;
 *  - `'verification_pending'` — a second factor is outstanding;
 *  - `'timeout'` — the far side did not answer in time;
 *  - `'http'` — the far side answered with an error status that is not an
 *    auth rejection (see `status` for which);
 *  - `'transport'` — the far side could not be reached at all;
 *  - `'too_large'` — the far side answered, but with a body larger than the
 *    caller's byte cap (`ResponseTooLargeError`);
 *  - `'not_sent'` — a write refused before its request left, so nothing
 *    changed and it is safe to try again (`WriteCancelledError`; mcp-utils#468);
 *    unlike `'unknown'`, never "it may have gone through";
 *  - `'unknown'` — none of the above is known.
 *
 * Fleet audit 2026-09, cluster 8: without this, repos classified failures by
 * regex over the message text (`/401|403|forbidden/`, `/auth|sign/` matching
 * "assign"). Branch on `err.kind` / `err.status` (or {@link errorKindOf} /
 * {@link errorStatusOf}) instead.
 */
export type McpToolErrorKind =
  | 'no_credential'
  | 'credential_rejected'
  | 'edge_blocked'
  | 'session_expired'
  | 'verification_pending'
  | 'timeout'
  | 'http'
  | 'transport'
  | 'too_large'
  | 'not_sent'
  | 'unknown';

/** Every {@link McpToolErrorKind}, for validating a `kind` read off an unknown error. */
export const MCP_TOOL_ERROR_KINDS: ReadonlySet<McpToolErrorKind> = new Set<McpToolErrorKind>([
  'no_credential',
  'credential_rejected',
  'edge_blocked',
  'session_expired',
  'verification_pending',
  'timeout',
  'http',
  'transport',
  'too_large',
  'not_sent',
  'unknown',
]);

/** Constructor options for {@link McpToolError}. Every field is optional. */
export interface McpToolErrorOptions {
  /** Actionable remediation text. */
  hint?: string;
  /** The underlying error, chained as `cause`. */
  cause?: unknown;
  /** The upstream HTTP status this failure came from, when there was one. */
  status?: number;
  /** What kind of failure this is. See {@link McpToolErrorKind}. */
  kind?: McpToolErrorKind;
}

/**
 * Base class for every tool-facing error. Carries an optional `hint` —
 * actionable remediation text ("set ZOLA_REFRESH_TOKEN", "sign in at compass.com")
 * the tool surface can present separately from the message — and, when the
 * thrower knows them, the upstream HTTP `status` and a {@link McpToolErrorKind}
 * `kind`, so callers classify a failure by structure rather than by matching
 * its text. The library's own throwers (http, graphql, auth/session) set them.
 */
export class McpToolError extends Error {
  /** Actionable remediation text, when one applies. */
  readonly hint?: string;
  /** The upstream HTTP status this failure came from, when known. */
  readonly status?: number;
  /** What kind of failure this is, when the thrower knows. */
  readonly kind?: McpToolErrorKind;

  constructor(message: string, opts?: McpToolErrorOptions) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'McpToolError';
    if (opts?.hint !== undefined) this.hint = opts.hint;
    if (opts?.status !== undefined) this.status = opts.status;
    if (opts?.kind !== undefined) this.kind = opts.kind;
    // Restore the prototype chain for transpiled `extends Error`.
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** How many `cause` links {@link errorStatusOf} / {@link errorKindOf} follow (also bounds a cyclic chain). */
const DECLARATION_CAUSE_DEPTH = 4;

/** The first value `read` finds on `err` or its short `cause` chain, outside-in. */
function firstDeclared<T>(err: unknown, read: (link: object) => T | undefined): T | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < DECLARATION_CAUSE_DEPTH && cur !== null && typeof cur === 'object'; depth++) {
    const found = read(cur);
    if (found !== undefined) return found;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * The HTTP status a thrown error carries: a numeric `status` (or `statusCode`)
 * on the error or, failing that, on a short `cause` chain — so a hint-adding
 * wrapper around an `ApiError` still answers 401. The outermost link that has
 * one wins. `undefined` when none does. Duck-typed: any error class qualifies.
 */
export function errorStatusOf(err: unknown): number | undefined {
  return firstDeclared(err, (link) => {
    const e = link as { status?: unknown; statusCode?: unknown };
    if (typeof e.status === 'number') return e.status;
    return typeof e.statusCode === 'number' ? e.statusCode : undefined;
  });
}

/**
 * The {@link McpToolErrorKind} a thrown error declares, on itself or a short
 * `cause` chain (outermost wins). A `kind` outside the vocabulary — another
 * library's own `kind` field — is ignored, not returned. Duck-typed.
 */
export function errorKindOf(err: unknown): McpToolErrorKind | undefined {
  return firstDeclared(err, (link) => {
    const k = (link as { kind?: unknown }).kind;
    return typeof k === 'string' && MCP_TOOL_ERROR_KINDS.has(k as McpToolErrorKind)
      ? (k as McpToolErrorKind)
      : undefined;
  });
}

/**
 * The user's browser session isn't signed in to the upstream service. Distinct
 * from a transient bot-wall — this is a stable "go authenticate" condition.
 */
/**
 * A write refused because its tool call was cancelled before the request left (mcp-utils#468): kind `'not_sent'`,
 * so nothing changed. The SDK runs a cancelled call's handler to completion and only drops its reply, so without this
 * a write whose cancel landed after its plan's reads — one queued behind a blocked event loop above all — was still
 * sent. Thrown by `refuseIfWriteCancelled` (the cancel module), which `registerWrite` runs before every `execute`.
 */
export class WriteCancelledError extends McpToolError {
  constructor(hint = 'Nothing reached the service. If the action is still wanted, run it again (a confirmed write: preview it again, since its approval is used up).') {
    super('The call was cancelled before anything was sent, so nothing changed.', { kind: 'not_sent', hint });
    this.name = 'WriteCancelledError';
  }
}

export class SessionNotAuthenticatedError extends McpToolError {
  constructor(service?: string, signInHost?: string) {
    const name = service ?? 'the service';
    const where = signInHost ? `Open ${signInHost} in your browser and sign in, then try again.` : 'Sign in in your browser, then try again.';
    super(
      `Not signed in to ${name}. ${where} ` +
        'Saved searches, saved homes, and other account data require a signed-in session.',
      { hint: where, kind: 'session_expired' },
    );
    this.name = 'SessionNotAuthenticatedError';
  }
}

/**
 * Transient anti-bot interstitial (PerimeterX / DataDome CAPTCHA). The request
 * was rate-limited, NOT a missing resource — back off and retry. Kept distinct
 * from {@link SessionNotAuthenticatedError} so callers don't misclassify a
 * retryable wall as a stale session (issue #90).
 */
export class BotWallError extends McpToolError {
  /** Suggested seconds to wait before retrying the blocked request(s). */
  readonly retryAfterSeconds: number;
  /** The wall vendor when the classifier identified one (e.g. `'DataDome'`, `'Cloudflare'`). */
  readonly vendor?: string;

  constructor(
    path: string,
    retryAfterSeconds: number = DEFAULT_BOT_WALL_RETRY_AFTER_S,
    opts?: { vendor?: string },
  ) {
    // Keep the historical no-vendor message byte-identical ("an anti-bot …").
    const wall = opts?.vendor ? `a ${opts.vendor} anti-bot CAPTCHA wall` : 'an anti-bot CAPTCHA wall';
    const hint = `Back off and retry (suggested wait: ${retryAfterSeconds}s). If it persists, open the site in your browser, clear the CAPTCHA, then retry with a smaller batch.`;
    super(
      `Served ${wall} for ${path} — the request was rate-limited, not a missing resource. ${hint}`,
      { hint },
    );
    this.name = 'BotWallError';
    this.retryAfterSeconds = retryAfterSeconds;
    if (opts?.vendor !== undefined) this.vendor = opts.vendor;
  }
}

/** Upstream returned HTTP 429 (or an equivalent rate-limit signal). */
export class RateLimitError extends McpToolError {
  /** Seconds the upstream asked us to wait, when it told us. */
  readonly retryAfterSeconds?: number;

  constructor(service: string, retryAfterSeconds?: number) {
    const wait =
      retryAfterSeconds !== undefined ? ` Retry after ${retryAfterSeconds}s.` : ' Back off and retry.';
    super(`Rate limited by ${service}.${wait}`, { hint: wait.trim(), status: 429, kind: 'http' });
    this.name = 'RateLimitError';
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Upstream is unreachable (5xx / transport failure) — not the caller's fault. */
export class UnreachableError extends McpToolError {
  /**
   * @param status The upstream HTTP status, when one was observed. It becomes
   *   `status`, and the `kind` is `'http'` with one and `'transport'` without.
   */
  constructor(service: string, status?: number) {
    const suffix = status !== undefined ? ` (status ${status})` : '';
    super(`${service} unreachable${suffix}. The service may be down — try again later.`, {
      hint: 'The upstream service is temporarily unavailable; retry later.',
      kind: status !== undefined ? 'http' : 'transport',
      ...(status !== undefined ? { status } : {}),
    });
    this.name = 'UnreachableError';
  }
}

/**
 * A tool requires a different auth/operation mode than the server is running in
 * (e.g. a Pro key-mode-only report invoked while in session mode).
 */
export class ModeMismatchError extends McpToolError {
  constructor(
    readonly currentMode: string,
    readonly requiredMode: string,
    readonly feature: string,
  ) {
    const hint = `Switch to ${requiredMode} mode to use ${feature}.`;
    super(
      `${feature} requires ${requiredMode} mode but the server is running in ${currentMode} mode. ${hint}`,
      { hint },
    );
    this.name = 'ModeMismatchError';
  }
}

/**
 * What an upstream body turned out to be, as {@link UpstreamFormatError}
 * reports it: `'non-json'` when it did not parse at all, `'empty'` for an empty
 * (or whitespace-only) body or a 204, otherwise the JSON kind it parsed to.
 */
export type UpstreamBodyKind = 'non-json' | 'empty' | 'null' | 'array' | 'object' | 'string' | 'number' | 'boolean';

/** The JSON shape a caller can require of an upstream body. */
export type ExpectedJsonShape = 'object' | 'array';

/** Constructor input for {@link UpstreamFormatError}. Every field but `received` is optional. */
export interface UpstreamFormatErrorDetails {
  /** What the body turned out to be. */
  received: UpstreamBodyKind;
  /** The shape the caller required, when it required one. */
  expected?: ExpectedJsonShape;
  /** The upstream's display name. Defaults to "The upstream service". */
  service?: string;
  /** The request method, named in the message alongside `path`. */
  method?: string;
  /** The request path, named in the message alongside `method`. */
  path?: string;
  /** The response status. */
  status?: number;
  /** The response `Content-Type`. */
  contentType?: string;
  /** The parse failure, chained as `cause` (never put in the message). */
  cause?: unknown;
}

const UPSTREAM_BODY_PHRASE: Record<UpstreamBodyKind, string> = {
  'non-json': 'a non-JSON response',
  empty: 'an empty body',
  null: 'null',
  array: 'an array',
  object: 'an object',
  string: 'a string',
  number: 'a number',
  boolean: 'a boolean',
};

/**
 * An upstream answered with a body that is not the JSON the caller needs: an
 * HTML sign-in page or interstitial served with a 200, an empty body, or a
 * `null`/scalar/wrong-container where an object or array was required.
 *
 * Consolidates the fleet's raw `SyntaxError: Unexpected token '<'` and
 * `TypeError: Cannot read properties of null` failures (alltrails, etix, resy,
 * skylight, tripadvisor, accessoticketing, angi, ofw): those reach the model as
 * parser noise carrying a fragment of the upstream page. This one names the
 * service, request, status and content type instead, and never the body —
 * the parser's own error is kept as `cause`. The message is redacted, so a
 * credential in the path's query cannot leak through it.
 *
 * Thrown by `createApiClient`'s `fetchJson` and by `parseJsonBody` (both in
 * `http`), which check for a CDN/WAF challenge first and throw
 * `EdgeBlockedError` for that instead.
 */
export class UpstreamFormatError extends McpToolError {
  /** What the body turned out to be. */
  readonly received: UpstreamBodyKind;
  /** The shape the caller required, when it required one. */
  readonly expected?: ExpectedJsonShape;
  /** The response `Content-Type`, when known. (`status` is the base class's.) */
  readonly contentType?: string;

  constructor(details: UpstreamFormatErrorDetails) {
    const service = details.service ?? 'The upstream service';
    const request =
      details.method !== undefined && details.path !== undefined
        ? `${details.method.toUpperCase()} ${details.path}`
        : undefined;
    const meta = [
      details.status !== undefined ? `HTTP ${details.status}` : undefined,
      details.contentType || undefined,
    ].filter((p): p is string => p !== undefined);
    const what =
      details.expected !== undefined
        ? `${UPSTREAM_BODY_PHRASE[details.received]} where a JSON ${details.expected} was expected` +
          (request ? ` for ${request}` : '')
        : `${UPSTREAM_BODY_PHRASE[details.received]}` + (request ? ` to ${request}` : '');
    const message = `${service} returned ${what}${meta.length > 0 ? ` (${meta.join(', ')})` : ''}.`;
    const hint =
      details.received === 'non-json'
        ? 'The service answered with something other than JSON, usually a sign-in page or interstitial, or its API has changed. Check the session, then retry.'
        : 'The service answered with a body of the wrong shape: the resource may be missing or its API may have changed.';
    super(truncateErrorMessage(message), {
      hint,
      cause: details.cause,
      ...(details.status !== undefined ? { status: details.status } : {}),
    });
    this.name = 'UpstreamFormatError';
    this.received = details.received;
    if (details.expected !== undefined) this.expected = details.expected;
    if (details.contentType) this.contentType = details.contentType;
  }
}

/** Factory for an {@link McpToolError} with a remediation hint. */
export function createHelpfulError(message: string, opts?: { hint?: string }): McpToolError {
  return new McpToolError(message, opts);
}

// A bounded run of header-name characters, used wherever a credential name is
// matched by an `x-`/`x_` prefix plus a secret word. Bounded ({0,40}) so the
// scan from each `x-` start is O(1) — see HEADER_SECRET_RE (fleet audit
// 2026-09-24 SEC-1). No real header or param name is longer.
const HEADER_NAME_RUN = '[a-z0-9_-]{0,40}';

const BEARER_RE = /(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
// A JWT-shaped triple (header.payload.signature), each segment base64url-ish.
// The scan may only START where a base64url run starts (negative lookbehind
// over the segment charset), never at a `\b`: `-` is a non-word character
// but a valid segment character, so `\b` fired before every `x` in a run of
// `x-x-x-…` and each start re-scanned the run for a `.` that never came —
// O(n²), 40 s on 200 KB (fleet audit 2026-09-24 SEC-1). Anchored on the run
// start, each run is scanned once.
const JWT_RE = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g;
// `Authorization: Basic <base64 credentials>` — anchored on the full header name
// so prose like "basic principles" never matches.
const BASIC_AUTH_RE = /(authorization\s*:\s*basic\s+)[A-Za-z0-9+/=_-]{6,}/gi;
// `Set-Cookie: name=value; Path=/; …` — redact the cookie VALUE only; the name
// and the (non-secret) attributes stay visible for debuggability.
//
// Cookie NAMES exclude `:` (an RFC 6265 cookie-name is a token, which cannot
// contain it). With `:` allowed, a body of `cookie:cookie:cookie:…` made every
// `cookie:` start scan to the end of the run looking for `=` — O(n²), 5 s on
// 200 KB (fleet audit 2026-09-24 SEC-1). Excluding it stops each scan at the
// next header start. Values keep `:` (base64, URLs).
const SET_COOKIE_RE = /(\bset-cookie\s*:\s*)([^=;,:\s]+)=[^;,\s]*/gi;
// `Cookie: a=1; b=2` — redact every pair's value, keep the names. The lookbehind
// keeps this from re-matching the `Cookie` inside `Set-Cookie:`.
const COOKIE_HEADER_RE =
  /((?<!set-)\bcookie\s*:\s*)((?:[^=;,:\s]+=[^;,\s]*)(?:;\s*[^=;,:\s]+=[^;,\s]*)*)/gi;
// Well-known API-key shapes as standalone tokens, each anchored to its documented
// prefix + length/charset so ordinary prose (short hex ids, version strings,
// UUIDs) never matches. Charsets containing `-` (a non-word character) can end
// on it, where a trailing `\b` has nothing to anchor on — those patterns carry
// a negative lookahead over their own charset instead.
const API_KEY_RE = new RegExp(
  [
    'sk-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])', // OpenAI / Anthropic (incl. sk-ant-…)
    'gh[pousr]_[A-Za-z0-9]{36,}\\b', // GitHub ghp_/gho_/ghu_/ghs_/ghr_
    'xox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])', // Slack
    'AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])', // Google API key (39 chars total)
    'AKIA[0-9A-Z]{16}\\b', // AWS access key id (20 chars total)
    'whsec_[A-Za-z0-9]{16,}\\b', // webhook signing secret (Stripe-style)
  ]
    .map((p) => `\\b${p}`)
    .join('|'),
  'g',
);
// Google OAuth2 tokens: access tokens (`ya29.…`) and refresh tokens (`1//…`).
// Upstreamed from gogcli-mcp's local wrapper (fleet audit #1160). Neither
// shape has a fixed length, so each takes its documented prefix plus 8+
// token characters — real tokens run to 100+, while prose like `ya29.1` or
// a `1//2` ratio stays visible.
//
// LEFT BOUNDARY: a real token is never WELDED to base64 text — it follows a
// quote, whitespace, `=`, `:`, a bracket, or the start of the string — while
// `1//` occurs by chance inside roughly a third of large standard-base64
// blobs. So the token may not follow a standard-base64 character
// (`[A-Za-z0-9+/]`). The class is exactly that alphabet and no wider: adding
// `=` would lose the form-encoded `refresh_token=1//…` spelling, which the
// query-param rule only catches after a `?`/`&`. The literal prefixes keep
// match starts sparse, so the scan stays linear.
const GOOGLE_OAUTH_TOKEN_RE = /(?<![A-Za-z0-9+/])(?:ya29\.|1\/\/)[A-Za-z0-9._-]{8,}/g;
// Secret-bearing query params — the value after `=` up to `&`/`#`/quote/space/end.
// Anchored on `?`/`&` so plain prose like `key=primary` (no URL context) never
// matches; that constraint is what makes short names like `key`/`sig` safe.
// Key names allow `_`, `-` or no separator and any case (`accessToken`,
// `client-secret`), since camelCase APIs echo them that way.
// `password`/`passwd` catch an echoed login form.
//
// Cookie-style session ids (`sessionid`, `session_id`, `PHPSESSID`,
// `JSESSIONID`, `sessid`, `sid`) are credentials too: PHP/Java/Django sites
// echo them in redirect URLs and error pages. So are `x-…` credential names
// used as params (`?x-api-key=…`), which the colon-anchored HEADER_SECRET_RE
// never sees (fleet audit 2026-09-24 PRIV-1). The `x-` branch reuses the
// bounded HEADER_NAME_RUN so it stays linear.
// A PKCE `code_verifier` (and Canvas's bare `?verifier=` file capability) is a
// bearer secret: whoever holds it can complete the exchange or fetch the file
// (fleet audit library-candidates §16 — canvas-parent #380 quoted one in a 404).
// The anchor also takes `#` and `;`: an OAuth implicit-grant redirect carries
// its token in the FRAGMENT (`…/cb#access_token=…`), and `;name=value` path
// params carry them too; `api_token` (Pipedrive/Todoist-style), bare `secret`
// and bare `auth` are credential params as well (fleet-audit#1297).
const QUERY_SECRET_RE = new RegExp(
  `([?&#;](?:(?:access|refresh|id|auth|session|csrf|xsrf|api)[_-]?token|client[_-]?secret|api[_-]?secret|api[_-]?key|password|passwd|signature|secret|token|auth|key|sig|(?:code[_-]?)?verifier|(?:php|j)?sess(?:ion)?[_-]?id|sid|x[-_]${HEADER_NAME_RUN}?(?:api[-_]?key|token|secret|auth)${HEADER_NAME_RUN})=)[^&#\\s"'<>\`]+`,
  'gi',
);
// An OAuth authorization code (`?code=…` on a redirect). Only values of 16+
// characters: real authorization codes are long opaque strings, while a short
// `code=E123` is an error/status code worth keeping for diagnosis.
const OAUTH_CODE_RE = /([?&]code=)(?=[^&#\s"'<>`]{16,})[^&#\s"'<>`]+/gi;
// A form body echoed without URL context (`password=…&user=…`, after a
// space/newline/quote/bracket): only the password names, which are never
// non-secret.
const FORM_PASSWORD_RE = /((?:^|[\s,;:"'(\[{])(?:password|passwd)=)[^&#\s"'<>`]+/gim;
// Credential-bearing headers beyond Authorization/Cookie: `X-Api-Key: …`,
// `x_api_key: …`, `Api-Key: …`, `X-Auth-Token: …`, `X-Goog-Api-Key: …`.
// Anchored on an `x-`/`x_` prefix (or a bare `api-key`) so prose like
// `token: expired` is untouched.
//
// The header-name quantifiers are BOUNDED ({0,40}). Unbounded, every `x-`
// word start in a long `[a-z0-9_-]` run with no colon scanned to the end of
// the run, so a crafted upstream body of `x-x-x-…` cost O(n²): 200 KB took
// 7.5 s inside redactSecrets, which runs on the whole body BEFORE the 500-char
// cut (fleet audit 2026-09-24 SEC-1). Bounded, each start scans at most 40
// chars; no real header name is longer.
const HEADER_SECRET_RE = new RegExp(
  `(\\b(?:x[-_]${HEADER_NAME_RUN}?(?:api[-_]?key|token|secret|auth)${HEADER_NAME_RUN}|api[-_]?key)\\s*:\\s*)[^\\s,;"'<>\`]+`,
  'gi',
);
// AWS SigV4 presigned-URL credential params. Their `X-Amz-` prefix defeats the
// short-name anchoring in QUERY_SECRET_RE (`&X-Amz-Security-Token=` has `-`, not
// `&`, before `token`), so match the full param names explicitly — an S3 error
// body can echo a presigned URL carrying a temporary STS security token.
const AWS_SIGV4_RE =
  /([?&]X-Amz-(?:Signature|Security-Token|Credential)=)[^&#\s"'<>`]+/gi;
// Secret-bearing JSON values — `"refresh_token": "…"` in a token-endpoint or
// upstream error body. The KEY must be a quote-wrapped exact secret name (so
// `"token_type":"Bearer"` and other non-secret keys are untouched), and only
// the string VALUE is redacted. Covers the OAuth/login bodies the query-param
// redactor misses (they arrive as JSON, not a URL).
//
// Two variants — double- vs single-quoted — because the value char class must
// stop at the SAME quote that opened it: a shared `[^"']*` would halt at an
// apostrophe inside a double-quoted value (`"password":"hunter's2"` → leaks
// `'s2`). `client_id` is deliberately NOT in the key set: RFC 6749 §2.2 treats
// it as a public identifier, not a credential (QUERY_SECRET_RE omits it too).
//
// Key names are separator- and case-insensitive (`accessToken`,
// `client-secret`, `API_KEY`) because GraphQL and JS backends echo camelCase.
// Values honour backslash escapes so `"a\"b"` is redacted up to the REAL
// closing quote.
//
// Header names used as JSON keys (`"x-auth-token"`, `"X-Goog-Api-Key"`,
// `"authorization"`) are covered too: a request echo often serialises its
// headers object.
const JSON_SECRET_KEYS = [
  '(?:access|refresh|id|auth|session|bearer|csrf|xsrf|api)[_-]?token', // api: fleet-audit#1444 (Pipedrive/Todoist-style, as in QUERY_SECRET_RE)
  'client[_-]?secret',
  'api[_-]?secret',
  '(?:x[_-])?api[_-]?key',
  'private[_-]?key',
  'aws[_-]?secret[_-]?access[_-]?key', // fleet-audit#1297
  'code[_-]?verifier', // PKCE; a bare `verifier` key is too generic for JSON
  `x[_-]${HEADER_NAME_RUN}?(?:api[_-]?key|token|secret|auth)${HEADER_NAME_RUN}`, // bounded like HEADER_SECRET_RE
  '(?:proxy-)?authorization',
  'password',
  'passwd',
  'secret',
  'token',
].join('|');
const JSON_SECRET_DQ_RE = new RegExp(`("(?:${JSON_SECRET_KEYS})"\\s*:\\s*")(?:[^"\\\\]|\\\\.)*(")`, 'gi');
const JSON_SECRET_SQ_RE = new RegExp(`('(?:${JSON_SECRET_KEYS})'\\s*:\\s*')(?:[^'\\\\]|\\\\.)*(')`, 'gi');
// A NUMERIC value under a secret key (`"token": 1234567890`, a numeric PIN or
// OTP) — the string rules above only see quoted values (fleet audit
// 2026-09-24 PRIV-1). Either quote style; the value is replaced unquoted.
const JSON_SECRET_NUM_RE = new RegExp(`(["'](?:${JSON_SECRET_KEYS})["']\\s*:\\s*)-?\\d+(?:\\.\\d+)?(?![\\d.])`, 'gi');

// Cookie values under a `"cookie"` / `"set-cookie"` JSON key — a serialised
// request/response headers object (fleet audit 2026-09-24 PRIV-1). Like the
// header rules, the cookie NAMES (and Set-Cookie attributes) stay visible and
// only the values are redacted. The value is one quoted string or an array of
// quoted strings (Node serialises multiple Set-Cookie headers as an array).
// The array form matches strings joined by commas and does NOT require the
// closing `]`, so an unterminated `"cookie":[` cannot make the scan run to the
// end of the input from every start.
const JSON_COOKIE_DQ_RE =
  /("((?:set-)?cookie)"\s*:\s*)("(?:[^"\\]|\\.)*"|\[\s*"(?:[^"\\]|\\.)*"(?:\s*,\s*"(?:[^"\\]|\\.)*")*)/gi;
const JSON_COOKIE_SQ_RE =
  /('((?:set-)?cookie)'\s*:\s*)('(?:[^'\\]|\\.)*'|\[\s*'(?:[^'\\]|\\.)*'(?:\s*,\s*'(?:[^'\\]|\\.)*')*)/gi;
const DQ_STRING_RE = /"((?:[^"\\]|\\.)*)"/g;
const SQ_STRING_RE = /'((?:[^'\\]|\\.)*)'/g;

function redactJsonCookie(quote: '"' | "'") {
  const stringRe = quote === '"' ? DQ_STRING_RE : SQ_STRING_RE;
  return (_m: string, prefix: string, key: string, value: string): string => {
    const setCookie = key.toLowerCase() === 'set-cookie';
    const redacted = value.replace(stringRe, (_s, body: string) => {
      // Cookie: every `name=value` pair. Set-Cookie: the leading pair only —
      // what follows are attributes (Path, Domain, Expires), not secrets.
      const out = setCookie
        ? body.replace(/^(\s*[^=;]+)=[^;]*/, '$1=[REDACTED]')
        : body.replace(/=[^;]*/g, '=[REDACTED]');
      return `${quote}${out}${quote}`;
    });
    return `${prefix}${redacted}`;
  };
}

/**
 * Redact secrets that commonly leak into upstream error bodies before the text
 * is surfaced to a client: `Bearer <token>` / `Authorization: Basic <…>` headers,
 * `Cookie:` / `Set-Cookie:` header values (cookie names stay visible), standalone
 * JWTs, well-known API-key shapes (OpenAI/Anthropic `sk-…`, GitHub `ghp_…`,
 * Slack `xox?-…`, Google `AIza…`, AWS `AKIA…`, `whsec_…`), Google OAuth2
 * access/refresh tokens (`ya29.…` / `1//…`, never mid-base64), secret-bearing
 * URL query params (`access_token`/`accessToken`, `api_key`, `token`, `key`,
 * `sig`, `password`, …) and long OAuth `code=` values, echoed form passwords,
 * `X-Api-Key`-style headers (also as JSON keys, like `"authorization"`), and quote-wrapped JSON secret values (`"refresh_token":"…"` /
 * `"accessToken":"…"` in an OAuth/error body — the key must be a secret name
 * in any case or separator style, so `"token_type":"Bearer"` and other
 * non-secret keys stay visible).
 *
 * Exported so fleet repos can redact custom strings (log lines, debug payloads)
 * without taking on {@link truncateErrorMessage}'s length cap.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(BEARER_RE, '$1[REDACTED]')
    .replace(BASIC_AUTH_RE, '$1[REDACTED]')
    .replace(SET_COOKIE_RE, '$1$2=[REDACTED]')
    .replace(
      COOKIE_HEADER_RE,
      (_m, prefix: string, pairs: string) => `${prefix}${pairs.replace(/=[^;,\s]*/g, '=[REDACTED]')}`,
    )
    .replace(API_KEY_RE, '[REDACTED]')
    .replace(GOOGLE_OAUTH_TOKEN_RE, '[REDACTED]')
    .replace(HEADER_SECRET_RE, '$1[REDACTED]')
    .replace(QUERY_SECRET_RE, '$1[REDACTED]')
    .replace(OAUTH_CODE_RE, '$1[REDACTED]')
    .replace(FORM_PASSWORD_RE, '$1[REDACTED]')
    .replace(AWS_SIGV4_RE, '$1[REDACTED]')
    .replace(JSON_COOKIE_DQ_RE, redactJsonCookie('"'))
    .replace(JSON_COOKIE_SQ_RE, redactJsonCookie("'"))
    .replace(JSON_SECRET_DQ_RE, '$1[REDACTED]$2')
    .replace(JSON_SECRET_SQ_RE, '$1[REDACTED]$2')
    .replace(JSON_SECRET_NUM_RE, '$1[REDACTED]')
    .replace(JWT_RE, '[REDACTED]');
}

/**
 * The most of an upstream body {@link truncateErrorMessage} runs through
 * {@link redactSecrets}: 64 KB. Defence in depth behind the linear patterns —
 * a body past this is cut BEFORE redaction, so no pattern, however it
 * regresses, can be handed megabytes by a hostile upstream. A secret
 * straddling the 64 KB mark is not a realistic leak: the surfaced message is
 * `max` (500) characters from the start.
 */
export const ERROR_REDACTION_INPUT_MAX = 64 * 1024;

/** Options for {@link redactValues}. */
export interface RedactValuesOptions {
  /** What each occurrence becomes. Defaults to `'[REDACTED]'`, the shape redactor's own marker. */
  placeholder?: string;
  /**
   * Also replace each value's JSON-escaped spelling — how it appears inside a
   * stringified body (`a"b` is `a\"b` there). Defaults to `true`.
   */
  jsonEscaped?: boolean;
  /**
   * Skip values shorter than this. Defaults to `1`: only an empty value is
   * skipped, since an empty needle would splice the placeholder between every
   * character. Raise it when a value may be short enough to collide with
   * ordinary text.
   */
  minLength?: number;
}

/**
 * Replace every occurrence of each KNOWN secret value in `text` — raw and, by
 * default, JSON-escaped — with `[REDACTED]`.
 *
 * {@link redactSecrets} matches secret SHAPES (a `Bearer` header, a JWT, an
 * `sk-` key). A password, a PIN or an opaque session id has no shape, so the
 * only way to keep one out of an upstream echo is to scrub it by value. This
 * consolidates skylight-mcp's `scrubSecret` (`src/tools/calendars.ts`, which
 * also scrubs the JSON-escaped spelling) and iaqualink-mcp's `scrub` /
 * `scrubText` (`src/client.ts`, a password plus four session tokens) —
 * chrischall/fleet-audit#1398.
 *
 * - `undefined`, `null` and empty values are skipped, so a caller can pass
 *   optional fields straight through.
 * - Values are replaced longest first, so a value that contains another
 *   leaves no fragment behind.
 * - A value is matched literally (never as a pattern), by `split`/`join`:
 *   linear in `text` per value, with no regex to backtrack.
 *
 * Run it BEFORE {@link redactSecrets} and before any truncation (or pass
 * `values` to {@link truncateErrorMessage}, which does both in that order): a
 * shape rule that rewrites part of a value, or a cut through one, would leave
 * the rest unmatched.
 */
export function redactValues(
  text: string,
  values: Iterable<string | null | undefined>,
  opts: RedactValuesOptions = {},
): string {
  const placeholder = opts.placeholder ?? '[REDACTED]';
  const minLength = Math.max(1, opts.minLength ?? 1);
  const needles = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string' || value.length < minLength) continue;
    needles.add(value);
    if (opts.jsonEscaped !== false) {
      const escaped = JSON.stringify(value).slice(1, -1);
      if (escaped !== value && escaped.length >= minLength) needles.add(escaped);
    }
  }
  let out = String(text ?? '');
  for (const needle of [...needles].sort((a, b) => b.length - a.length)) {
    if (out.includes(needle)) out = out.split(needle).join(placeholder);
  }
  return out;
}

/** Options for {@link truncateErrorMessage}. */
export interface TruncateErrorMessageOptions {
  /**
   * Known secret values to scrub by value ({@link redactValues}) before the
   * shape redactor runs — a password, an opaque session token.
   */
  values?: Iterable<string | null | undefined>;
  /** The placeholder for {@link values}. Defaults to `'[REDACTED]'`. */
  placeholder?: string;
}

/**
 * Redact secrets, then cap an (upstream) error string at `max` characters,
 * appending a `… [truncated]` marker when clipped.
 *
 * Security: redaction runs BEFORE truncation so a token straddling the cut
 * boundary can't survive in a half-form. Untrusted upstream bodies must always
 * go through this before reaching a tool result. The redactor is only ever
 * handed the first {@link ERROR_REDACTION_INPUT_MAX} characters (or `max`,
 * whichever is larger), so a pathological body cannot pin the event loop.
 *
 * `opts.values` adds known secret values ({@link redactValues}), scrubbed
 * first — before the shape redactor, and before the cut — so a password the
 * caller holds never survives in the message, not even half of one at the
 * truncation boundary (fleet-audit#1398).
 */
export function truncateErrorMessage(
  text: string,
  max: number = DEFAULT_ERROR_MESSAGE_MAX,
  opts: TruncateErrorMessageOptions = {},
): string {
  const str = text === null || text === undefined ? '' : String(text);
  const cap = Math.max(ERROR_REDACTION_INPUT_MAX, max);
  const capped = str.length > cap ? str.slice(0, cap) : str;
  const scrubbed =
    opts.values !== undefined
      ? redactValues(capped, opts.values, opts.placeholder !== undefined ? { placeholder: opts.placeholder } : {})
      : capped;
  const redacted = redactSecrets(scrubbed);
  if (redacted.length <= max) return redacted;
  return `${redacted.slice(0, max)}… [truncated]`;
}

/** Extract a string message from any thrown value. */
export function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * `code` values that name a socket/transport-level timeout: Node's
 * `ETIMEDOUT` and undici's connect / headers / body deadlines.
 */
const TIMEOUT_ERROR_CODES: ReadonlySet<string> = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/** How many `cause` links {@link isTimeoutError} follows (also bounds a cyclic chain). */
const TIMEOUT_CAUSE_DEPTH = 4;

/**
 * Whether `err` DECLARES itself a timeout — the one predicate the fleet uses
 * to decide "retry this row once" and "classify this row as `timeout`"
 * (fleet-audit#1078: onehome-mcp's own `OneHomeRequestTimeoutError` was
 * bucketed with "listing not found" because only fetchproxy's class counted).
 *
 * Duck-typed (no `instanceof`, so any package's class qualifies and this core
 * module stays zero-dep). An error is a timeout when, on it or on a short
 * `cause` chain (undici wraps socket errors in `TypeError('fetch failed')`):
 *
 *  - its `name` is `TimeoutError` or ENDS in `TimeoutError` — covers
 *    `AbortSignal.timeout()`'s `DOMException`, mcp-utils' `RequestTimeoutError`,
 *    `@fetchproxy/server`'s `FetchproxyTimeoutError`, and any consumer class
 *    following the convention (e.g. `OneHomeRequestTimeoutError`);
 *  - it carries the documented marker **`timedOut: true`** — the way to opt a
 *    class in without renaming it (mcp-utils' `GraphqlTransportError` sets it);
 *  - its `code` is `ETIMEDOUT` or one of undici's `UND_ERR_*_TIMEOUT` codes.
 *
 * NOT a timeout, deliberately:
 *  - a caller CANCELLATION — a link named `AbortError`, because retrying
 *    something the user cancelled is wrong (and a bare `AbortError` cannot
 *    say whether a deadline caused it);
 *  - a link with an explicit `timedOut: false` (it has declared otherwise).
 *
 * The chain is read outside-in and the FIRST link that declares anything
 * (timeout or not) decides, so a timeout class that wraps its own timer's
 * `AbortError` as `cause` is still a timeout, and an `AbortError` is never
 * promoted by what it wraps. Plain links in between are skipped. Also NOT a
 * timeout:
 *  - an error that merely says "timed out" in its message — the message is
 *    upstream-controlled text, not a declaration.
 */
export function isTimeoutError(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < TIMEOUT_CAUSE_DEPTH && cur !== null && typeof cur === 'object'; depth++) {
    const e = cur as { name?: unknown; timedOut?: unknown; code?: unknown; cause?: unknown };
    const name = typeof e.name === 'string' ? e.name : '';
    // The OUTERMOST link that says anything decides: a wrapper's own
    // declaration outranks whatever it wraps.
    if (name === 'AbortError' || e.timedOut === false) return false;
    if (name.endsWith('TimeoutError') || e.timedOut === true) return true;
    if (typeof e.code === 'string' && TIMEOUT_ERROR_CODES.has(e.code)) return true;
    cur = e.cause;
  }
  return false;
}

/**
 * Prepend the tool name to an error's context and return an {@link McpToolError},
 * preserving any `hint` and chaining the original via `cause`. The message is
 * run through {@link truncateErrorMessage} (redaction + truncation). Re-wrapping
 * an already-prefixed error does not double-prefix.
 *
 * The wrapped error's HTTP status and {@link McpToolErrorKind} carry over too
 * (read with {@link errorStatusOf} / {@link errorKindOf}), so wrapping an
 * `ApiError` for its tool-name prefix does not lose the 404 a caller branches on.
 */
export function wrapToolError(toolName: string, err: unknown): McpToolError {
  const inner = messageOf(err);
  const prefix = `[${toolName}]`;
  const message = inner.includes(prefix) ? inner : `${prefix} ${inner}`;
  const hint = err instanceof McpToolError ? err.hint : undefined;
  const status = errorStatusOf(err);
  const kind = errorKindOf(err);
  return new McpToolError(truncateErrorMessage(message), {
    hint,
    cause: err,
    ...(status !== undefined ? { status } : {}),
    ...(kind !== undefined ? { kind } : {}),
  });
}

/** Options for {@link maskSecret}. */
export interface MaskSecretOptions {
  /** Leading characters kept visible. Defaults to 8. */
  head?: number;
  /** Trailing characters kept visible. Defaults to 4. */
  tail?: number;
}

/**
 * Mask a credential for display in a confirmation message: keep the first
 * `head` and last `tail` characters with an ellipsis between
 * (`abcdefgh…wxyz`). A value too short to mask safely (≤ `head + tail` chars)
 * is fully hidden as `…` — a partial reveal of a short secret would leak most
 * of it.
 *
 * Consolidates onehome's `fingerprint()` — for `<svc>_set_session`-style tools
 * that echo back WHICH credential they stored without echoing the credential.
 */
export function maskSecret(value: string, opts: MaskSecretOptions = {}): string {
  const head = opts.head ?? 8;
  const tail = opts.tail ?? 4;
  if (value.length <= head + tail) return '…';
  return `${value.slice(0, head)}…${value.slice(value.length - tail)}`;
}
