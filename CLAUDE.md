# @chrischall/mcp-utils

Shared scaffolding for the **chrischall MCP fleet** — the generic MCP glue hoisted out of ~80 sibling `*-mcp` servers (under `~/git/*-mcp`) so none of them reimplements server bootstrap, tool-result formatting, errors, env/config hardening, a bearer API-client kit, zod atoms, session management, the fetchproxy transport adapter, auth resolver skeletons, the test harness, or HTML helpers. This is a **library**, not an MCP server — it registers no tools of its own and is consumed via npm by the fleet. It also ships two devtime CLIs (`package.json#bin`, sources in `src/bin/`): `mcp-utils-bundle` (the fleet esbuild bundle, `src/bundle/`) and `mcp-utils-skill-sections` (generated `skills/*/SKILL.md` sections, `src/skill-sections/`), plus tsconfig presets in `tsconfig/` (published; `src/presets/tsconfig.test.ts` builds a throwaway consumer against them). Consumer migration recipes: `docs/CENTRALIZATION-2026-12.md`.

## Commands

```bash
npm install            # install deps
npm run build          # tsc -b (composite build → dist/)
npm run typecheck      # tsc -b --noEmit false
npm test               # tsc typecheck + vitest run (the gate)
npm run test:watch     # vitest in watch mode

# single file / pattern
npx vitest run src/http/index.test.ts
npx vitest run -t "buildQueryString"
```

Tests are colocated as `src/**/*.test.ts` (run by vitest) and excluded from the build by `tsconfig.json`. One of them, `src/server/stdio.test.ts`, spawns `src/server/stdio-fixture.mjs` as a child process and drives it over a real pipe — it imports the BUILT `dist/`, because the bug it pins (`server/discover` → `-32601`) is invisible to an in-memory transport. It runs `tsc -b` in `beforeAll` (incremental, a sub-second no-op when `dist/` is current) so it can never pass against a stale build. The fixture is `.mjs` on purpose: `tsconfig.json#include` is `src/**/*.ts`, so it is never compiled and never published. There is **no lint step** and **no enforced coverage threshold** (`@vitest/coverage-v8` is installed but no thresholds are configured) — `npm test` is the bar, and it typechecks before it runs a single test. CI runs on Node **26**.

## Architecture

The package exports a light **core barrel** plus heavier **subpath entries** so a bearer-only MCP can import the core without pulling optional peer deps. Each module lives in `src/<module>/index.ts` with a colocated `index.test.ts`.

| Import | Module(s) | Notes |
| --- | --- | --- |
| `@chrischall/mcp-utils` | `server` `response` `errors` `config` `fs` `http` `concurrency` `dates` `zod` `auth` `scrape` `mint` `json` | core barrel — re-exported from `src/index.ts` |
| `@chrischall/mcp-utils/session` | `session` | session registry / disk store / `TokenManager` / `CookieSessionManager` |
| `@chrischall/mcp-utils/fetchproxy` | `fetchproxy` | transport adapter; needs optional peer `@fetchproxy/server` |
| `@chrischall/mcp-utils/healthcheck` | `healthcheck` | credential-style healthcheck factory; ZERO optional peers, which is why it is not in `/fetchproxy` |
| `@chrischall/mcp-utils/graphql` | `graphql` | GraphQL POST transport (`createGraphqlClient`) + operation-kind lexer (`isReadOnlyGraphqlDocument`); zero optional peers, a subpath only because few servers speak GraphQL |
| `@chrischall/mcp-utils/netguard` | `netguard` | SSRF guard for third-party URLs (`isPublicAddress`, `createPublicOnlyDispatcher`, `fetchPublic`); needs optional peer `undici`, which is why it never enters the core barrel |
| `@chrischall/mcp-utils/export` | `export` | bulk-export plumbing: `openExportSink` (disk mode — fresh exclusive dir, confined `dest`/resume dir, absolute paths — or blob mode — one STORE/DEFLATE zip PUT to the blob store, signed GET link), resume-cursor codec, `jsonlLine`, `buildZip`, and the mcp-host blob-store client (`blobStoreFromEnv` / `createBlobStore` — signed GET/PUT/DELETE URLs, gateway payloads byte for byte, PUT/GET/DELETE, and `consume`, which reads a caller's upload and deletes it only after the handler succeeds), and the inbound-upload helpers in `upload.ts` (`mintUploadSlot` / `uploadFileNameFromKey` with the `<prefix>/<uuid>/<base64url(name)>` key, `decodeBase64Strict`, filename and MIME rules, zod schemas), and the per-tool entry points `deliverFile` (`deliver.ts`: inline → signed link → disk, capped under mcp-host's 14 MiB result limit) and `resolveUploadSource` (`upload-source.ts`: exactly one of path / inline / blobKey, one validation, `release()` deletes a blob upload without throwing); zero optional peers, a subpath only because few servers export |
| `@chrischall/mcp-utils/rich` | `rich` | message bodies: tolerant hostile-input-safe HTML parse → sanitised HTML / text / Markdown / links (hidden content dropped), and Markdown → safe HTML; zero deps, a subpath only because few servers handle rich bodies |
| `@chrischall/mcp-utils/convert` | `convert` | attachments → model-readable content: `convertAttachment` dispatcher (`detectConvertible` by MIME, else extension; magic-byte sniff → `undefined` on mismatch; `too_large` over `maxInputBytes`) over `convertPdf` (Markdown, page images for scans), `convertXlsx` (CSV per sheet), `convertPptx` (per-slide Markdown + embedded pictures), and `convertedToContent` (MCP content blocks); optional peers `unpdf`, `exceljs`, `fflate`, `fast-xml-parser`, `@napi-rs/canvas` each `import()`ed per format (`peer.ts`; a missing canvas degrades to a note, the others throw); bounded unzip in `zip-read.ts`; every cap that bites is reported — never in the core barrel (`package-deps.test.ts` guards it) |
| `@chrischall/mcp-utils/html` | `html` | HTML scraping helpers; needs optional peer `node-html-parser` |
| `@chrischall/mcp-utils/mint` | `mint` | `_meta.mint` context-group hints (mcp-host's vocabulary, `mintMeta`, `withMintMeta`, `validateMintHint`); zero-dep, also in the core barrel |
| `@chrischall/mcp-utils/scrape` | `scrape` | convenience alias; `scrape` is zero-dep and also in the core barrel |
| `@chrischall/mcp-utils/test` | `test` | in-memory vitest harness + the fleet contract-test kit (`boot.ts`, `contract.ts`, `packaging.ts`, `confirm.ts`, `isolate.ts`); devtime-only, never imported by runtime code. `stdio.ts` holds the vitest-free `stdioHandshake` (re-exported by `boot.ts`) so the skill-sections CLI can boot a bundle without loading vitest. `boot.test.ts` spawns the dependency-free `src/test/boot-fixture.mjs` |
| `@chrischall/mcp-utils/test/vitest` | `test/vitest.ts` | `defineFleetConfig` vitest config preset; imports only `vitest/config` so a config file never loads the SDKs |
| `@chrischall/mcp-utils/bundle` | `bundle` | `fleetBundleOptions` / `parseBundleArgs` / `runBundle` behind the `mcp-utils-bundle` bin; zero deps — esbuild (optional peer) is resolved from the CONSUMER's project at run time |

`scrape` is the one module reachable **both** ways: it's zero-dep so it stays in the core barrel (root import), and it *also* has a `/scrape` subpath for parity with `/html` — a convenience, not a load-bearing split. (The `/session`, `/fetchproxy`, `/html`, `/test` subpaths ARE load-bearing — they isolate optional peer deps.)

The subpath split is **load-bearing, not cosmetic**: `@fetchproxy/server`, `node-html-parser`, `undici`, and `vitest` are *optional* peer deps. The core barrel (`src/index.ts`) must never transitively import any of them, or every consumer would have to install fetchproxy. Keep fetchproxy-typed errors and the bridge classifier in `src/fetchproxy/` (the core `errors` module duck-types `FetchproxyBridgeDownError` rather than importing it). When adding a module, decide core-vs-subpath by its dependency footprint and add the export to both `package.json#exports` and the README table.

What each core module owns (see the long header docblock at the top of each `index.ts` for the authoritative contract):
- **server** — `createMcpServer` / `runMcp` / `withGracefulShutdown`. Transport- and domain-agnostic; the caller builds its client in `deps` so the deferred-config-error pattern (server boots before creds exist) is preserved. **`runMcp` serves through the SDK's `serveStdio` entry, with `createMcpServer` as the factory, and returns a `StdioServerHandle` synchronously.** It must not go back to `server.connect(new StdioServerTransport())`: under SDK v2 the protocol era is instance state and only a serving entry marks an instance modern, so a hand-wired connect leaves every server 2025-era and answers `server/discover` with `-32601 Method not found` — which is what shipped to every fleet consumer at once (60 repos call `runMcp`) (found by @bschrib, chrischall/skylight-mcp#182). Consequences the docblocks spell out and callers depend on: the tool registrars run **per served instance**, so `deps` is the only safe home for anything expensive or credential-bearing; the banner is printed by `runMcp` at boot rather than inside the factory, so one boot is one banner; and `legacy` defaults to `'serve'`, because `'reject'` silently drops every pre-2026 host.
- **response** — `textResult`/`jsonResult`/`rawTextResult`/`imageResult`/`errorResult`, plus `flattenJsonApi` / `deepMapStringField`.
- **errors** — `McpToolError` hierarchy + `redactSecrets` / `truncateErrorMessage` / `wrapToolError`. **Zero runtime deps by design.**
- **config** — `readEnvVar` / `requireEnvVar` / `parseBoolEnv` / `readPortEnv` / `expandPath` and friends. Hardened: trims (unless `{ trim: false }`, for secrets), and treats `''`, `'null'`, `'undefined'`, and unsubstituted `${...}` placeholders as **unset**.
- **http** — `createApiClient` (bearer fetch with 429 retry, 401→`UnauthorizedError`, 204 handling, redacted errors, 30 s default timeout; a sent write that times out, drops, or is answered with a 5xx (not 501/505) throws `WriteOutcomeUnknownError`, never a retry-looking plain timeout or `ApiError`; an opt-in byte cap — per-call `maxBytes` / client `maxResponseBytes` — throws `ResponseTooLargeError`, sharing `body-limit.ts` with `fetchBounded`), `fetchBounded` (the bounded bare `fetch` for clients that cannot use it), URL safety (`apiPath`, `readOriginEnv`, `assertAllowedUrl`; the client refuses dot-segment/backslash/control-character/trailing-space paths and, with `redirect: 'same-origin'`, cross-origin redirect hops), `buildQueryString`, `parseLinkHeader`, cookie-jar + JWT helpers, `runBoundedBatch`.
- **concurrency** — `mapLimit` (zero-dep ordered bounded fan-out).
- **dates** — pure lexical date reformatters (no `Date`/`Intl` — avoids timezone off-by-one), plus `todayIso`, which reads "today" in `timeZone` → `MCP_USER_TZ` → the host zone (UTC on mcp-host).
- **zod** — schema atoms + tool-annotation helpers (zod v4, raw-shape style).
- **auth** — credential-resolver *skeletons*; per-site params are injected, nothing branches on site identity. Plus `createCachedTokenSource` (single-flight cached mint) and `signEs256Jwt`.
- **scrape** — zero-dep string/JSON extraction for SSR pages (entity decode, balanced-bracket walking, JSON-LD/OpenGraph readers, deep shape-walkers, Cloudflare-interstitial detection, anti-XSSI guard strip). DOM-level scraping stays in `/html` (optional peer).
- **healthcheck (and the bridge / adaptive factories in `/fetchproxy`)** — every result carries `server: { name, version }` on every arm, ok and failure, so a caller can tell which build answered. The values come from the factory's `serverInfo` option, else from what `createMcpServer` recorded in `src/internal/server-info.ts` (a `WeakMap` keyed on the instance), else `null`. The SDK's `serverInfo` is a PRIVATE field (`Server._serverInfo`, `_outboundServerInfo()` protected, still so in SDK 2.5): do not read it — that is why `createMcpServer` records its own copy. Keep the block additive and present on every arm.
- **session** — `SessionRegistry` (in-memory), `SessionStore` (disk, 0600/0700 perms), `TokenManager` (single-flight refresh + 401-replay), `CookieSessionManager`.

## Security posture (do not regress)

This package handles bearer tokens, cookies, and JWTs on behalf of the whole fleet, so it's the one audited place this logic lives.

- **Error messages must never echo a credential.** `formatApiError` and `errorResult` run every upstream body through `redactSecrets` (Bearer/Basic headers, Cookie/Set-Cookie values, JWTs, `sk-`/`ghp_`/`xox?-`/`AIza`/`AKIA`/`whsec_` key shapes, secret URL query params incl. session ids, `x-…` credential names and PKCE `code_verifier`/`verifier`, secret JSON values quoted or numeric, `"cookie"`/`"set-cookie"` JSON values) *before* truncating. A 401 yields a fixed string, never the token. `surfaceToolHints` routes every error a tool handler throws through the same redaction, so it is the one boundary for tool failure text — never let it rethrow an error for the SDK to render raw. When touching anything that formats an upstream response into a thrown/returned message, keep redaction first.
- **Every redaction pattern must stay linear.** `redactSecrets` runs on the WHOLE upstream body before the 500-char cut, so a superlinear regex is a one-response DoS (the 2026-09-24 audit measured 40 s on 200 KB from an unbounded `\b`-anchored JWT scan and a `{0,}` header-name quantifier). Anchor scans on a literal or on the START of a charset run (negative lookbehind over the run's charset, never `\b` when `-` is in the charset), bound every name quantifier (`{0,40}`), and add the adversarial input to `src/errors/redos.test.ts` — it times the whole chain against 200 KB runs with a 100 ms budget. `truncateErrorMessage` also caps its input at `ERROR_REDACTION_INPUT_MAX` (64 KB) before redacting; keep that cap ahead of the redactor.
- **The same holds for every scrape/html helper a consumer may run on a whole upstream body** (`isCloudflareChallenge`, `stripHtml`, `extractPlainTextFromHtml`, the node-html-parser-backed `/html` helpers): no `[^>]*`-style scan that re-runs from every opener, no recursion over parsed data. Their 200 KB / 100 ms timing tests live in `src/scrape/redos.test.ts` and `src/html/redos.test.ts` (fleet-audit#1197).
- `SessionStore` writes with **0600 file / 0700 dir** perms.
- Env reads go through the hardened `readEnvVar` placeholder/`null`/`undefined` suppression — the canonical defense against hosts forwarding an unexpanded `.mcp.json` env block.

## Conventions

- **ESM, `moduleResolution: Bundler`.** `verbatimModuleSyntax` is on, so use `import type` for type-only imports. Relative imports use `.js` extensions (e.g. `import { redactSecrets } from '../errors/index.js'`).
- **`strict` + `noUncheckedIndexedAccess`** are on — indexed access is `T | undefined`; narrow it.
- **Every exported symbol gets a docblock**, and each module starts with a header comment explaining *what it consolidates and why* (which fleet repos it dedups). Match that density when adding to a module — these headers are the spec.
- **Public-API changes need tests.** Add cases to the colocated `*.test.ts`; the `test` subpath's `versionSyncTest` is the release-please drift guard fleet repos use, so don't break its shape.

## Releases (release-please, do not hand-bump)

`release-please` owns versioning. Don't edit `version` in `package.json`, `.release-please-manifest.json`, or create tags by hand.

- It reads **Conventional Commit** messages on `main`. Because the repo squash-merges, **the PR title becomes the squash subject** that release-please parses — so the PR title must be a conventional commit (`feat:`, `fix:`, `docs:`, `refactor:`, `perf:`, `chore:`, …). A non-conventional title bumps nothing and ships nothing.
- Changelog sections are configured in `release-please-config.json` (`feat`→Features, `fix`→Bug Fixes, `perf`→Performance, `revert`→Reverts, `refactor`→Refactor, `docs`→Documentation; `test`/`build`/`ci`/`chore` are hidden).
- Merging the release PR tags `v<VERSION>` and the `publish` job ships to npm with provenance (OIDC). Publish is idempotent (skips a version already on the registry).

<!-- pr-workflow:v3 -->
## Pull requests & release notes

Fleet policy — Conventional-Commit PR titles, labels, the auto-review /
auto-merge ladder, auto-review follow-up issues, PR timing, and release PRs —
lives in `~/.claude/CLAUDE.md`. Don't restate it here; the copies drifted.

Shared technical conventions live in
[`chrischall/workflows`](https://github.com/chrischall/workflows):
`docs/fleet-conventions.md`, plus `README.md` for the CI pipeline contract.

Repo-specific: **CI here is gated on the arming label.** `ci.yml` runs only
once `ready-to-merge` is present (or `release-ready` on a release PR), so
review findings get fixed before CI burns a run; bot PRs run CI
unconditionally. If CI looks like it "isn't running" on an open PR, that's
why.

## Related

`skills/mcp-fleet-builder/SKILL.md` documents how to build/modify a fleet MCP *on top of* this library (archetypes: bearer, cookie-session, fetchproxy, rate-limited-public-API+OAuth). Read it when changing an export that the fleet's bootstrap or client patterns depend on.

<!-- release-message:v1 -->
## Commit bodies and the release parser

**Write nothing after a `BREAKING CHANGE:` footer.** release-please parses the
squash message with `@conventional-commits/parser`, a strict PEG grammar, and
DROPS a commit it cannot parse — no changelog entry, no version bump, and a
green run. Once the grammar enters the footer section, every later paragraph
must itself be a valid footer (`token: value`, where the token has no spaces).
Ordinary prose after the footer therefore fails the whole commit.

This is not hypothetical here: `21ef3f3` (`fix(server)!: boot through
serveStdio`, #245) was silently dropped for exactly this reason — its body
continued with `Also in this change, each with a test:` after the BREAKING
CHANGE footer, which the grammar read as a malformed footer token. The
breaking change vanished and release-please proposed 0.28.1 instead of 1.0.0.

So: put every paragraph of explanation ABOVE the footer, and let
`BREAKING CHANGE:` be the last thing in the message. When a release looks
wrong, grep the release-please run log for `could not be parsed` before
anything else — the failure is silent by design.
