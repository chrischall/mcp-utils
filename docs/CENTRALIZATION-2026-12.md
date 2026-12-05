# Fleet centralization, 2026-12: what moved into mcp-utils and how to adopt it

This is the brief for the fleet sweep that follows the mcp-utils centralization
release (the first release after 3.12.0). For each new API it lists the
hand-rolled copies it replaces and the exact migration recipe a consumer repo
applies. The source survey (2026-12-05, read-only) is in
`~/git/mcp-audit/CENTRALIZE-2026-12-05/`: `code-A.md` … `code-E.md` (per-cohort
code), `infra.md` (config and scripts) and `skills.md` (skills and docs). The
section references below point there.

## Ground rules for the sweep

- **One PR per repo.** Bump `@chrischall/mcp-utils` to the new release first.
  It is a runtime dependency we own, so the PR is `feat:` or `fix:`, never
  `chore(deps):`. Use `fix(deps):` when the PR adopts a fix (the port default,
  `urlToPath`), and `refactor:` when it only swaps a local copy for the import
  with no behaviour change. Adopting the presets alone is `build:`/`chore:`,
  because it ships nothing.
- **TDD still applies.** Delete a local helper only after its tests pass
  against the import. Keep any test that pins a *behaviour* (not the helper's
  internals), retargeted at the import.
- **A green vitest is not a green typecheck.** After every step run
  `npm run typecheck` (with the test preset this now covers `tests/`), then
  `npm test`, `npm run build` and the repo's own CI test command (often
  `test:coverage`).
- **Delete, don't wrap.** A local `hints.ts` that only re-exports
  `mintMeta('home')` as `homeMeta` is fine. A local file that re-implements a
  helper "for compatibility" is the drift this exercise removes.

---

## 1. Build config: tsconfig presets, vitest preset, bundle CLI

### 1a. `@chrischall/mcp-utils/tsconfig/base.json` and `…/test.json` (U7)

**Replaces:** 80 hand-written `tsconfig.json` in 17 variants, none using
`extends` (infra.md §2), and 19 `tsconfig.test.json` / `tsconfig.check.json`
in 9 variants. **Fixes:** in 53 repos `typecheck` never typechecks tests
(infra.md §3 lists them: accessoticketing, alexa, alltrails, alphaportal, angi,
apple-icloud, booli, canvas-parent, compass, crowntowncompost, easytable, etix,
evite, flightaware, freshbooks, getyourguide, groupon, hemnet, homes,
infinitecampus, insync, ioffice, kiaaccess, maxpreps, musescore, musicbrainz,
myatriumhealth, myersparkathleticzone, myhotlunchbox, ofw, onehome, onthecheap,
pickuppatrol, redfin, remind, schoolpass, setlist, signupgenius,
simplepractice, simplisafe, sixflags, skylight, splitwise, therapyportal,
thumbtack, tock, tripadvisor, untappd, viator, vibo, workday, zillow, zola).

**Recipe:**

1. Replace `tsconfig.json` with:
   ```json
   { "extends": "@chrischall/mcp-utils/tsconfig/base.json" }
   ```
   Keep any option the repo really needs (`noUncheckedIndexedAccess`,
   `declaration`, `lib`, `jsx`) as a `compilerOptions` override under the
   `extends`. Drop the options the preset already sets: `target`, `module`,
   `moduleResolution`, `strict`, `esModuleInterop`, `skipLibCheck`, `types`,
   `outDir`, `rootDir`, `include`, `exclude`.
2. Replace (or create) `tsconfig.test.json`; delete `tsconfig.check.json`:
   ```json
   { "extends": "@chrischall/mcp-utils/tsconfig/test.json" }
   ```
   It typechecks `src`, `tests`, `test`, `scripts` and `*.config.ts` with
   `noEmit`, and widens `rootDir` to the repo, so it cannot change the build.
3. Scripts: `"typecheck": "tsc -p tsconfig.test.json"`, and leave
   `"build": "tsc && npm run bundle"` as it is (or `tsc --noEmit && …` where
   the repo never ships `dist/index.js`).
4. Run `npm run typecheck`. **Expect real errors in the 53 repos above:** the
   tests have never been typechecked. Fix them in the same PR (usually
   `as` casts on mocks, missing `!` under `noUncheckedIndexedAccess`, wrong
   mock return types). If a fix is large, land the preset with the fixes;
   never exclude `tests/` to get green.

Requires TypeScript ≥ 5.5 (`${configDir}`). Every fleet repo is on 5.x or the
native 7.x.

### 1b. `defineFleetConfig` from `@chrischall/mcp-utils/test/vitest` (U5)

**Replaces:** 83 `vitest.config.ts` in 43 variants. **Fixes:** 31 configs lack
the `.claude/**` worktree exclude, so a root `vitest run` collects every agent
worktree's tests (infra.md §2 lists them).

**Recipe:**
```ts
// vitest.config.ts
import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';
export default defineFleetConfig({
  setupFiles: ['tests/_setup.ts'], // only if the repo has one
  coverage100: true,               // only if the repo enforced 100 % thresholds
});
```
Map anything else onto `include`, `exclude`, `coverageExclude`, or `test` (raw
options, merged last). `coverage100` covers `src/**/*.ts` minus `src/index.ts`.
If the old config excluded more files from coverage, pass those in
`coverageExclude`.

### 1c. `mcp-utils-bundle` CLI / `@chrischall/mcp-utils/bundle` (U7)

**Replaces:** the `scripts.bundle` esbuild one-liner (78 repos, 26 variants),
and `scripts/bundle.mjs` (9 repos, 7 variants, e.g. workday). 13 repos lacked
the `zod/v4` alias and 15 the `createRequire` banner (infra.md §2).

**Recipe:**

1. `npm i -D esbuild`, if the repo somehow lacks it. The CLI uses the repo's
   own esbuild.
2. Translate the old one-liner flag by flag:

   | old flag | new |
   | --- | --- |
   | `esbuild src/index.ts --bundle --platform=node --format=esm --outfile=dist/bundle.js` | (default) |
   | `--alias:zod/v4=./node_modules/zod/v4/index.cjs` | (default; resolved through Node, so it also works nested) |
   | `--banner:js='import { createRequire … }'` | (default) |
   | the banner with `__filename`/`__dirname` | `--dirname-shim` |
   | `--external:dotenv` | (default) |
   | no `--external:dotenv` | (default is fine: the guarded `loadDotenvSafely` import works either way); `--no-external-dotenv` only if the code must inline dotenv |
   | `--define:process.env.WS_NO_BUFFER_UTIL=…` + `…WS_NO_UTF_8_VALIDATE=…` | `--ws-no-native` |
   | `--external:<pkg>` | `--external <pkg>` |
   | other `--define:K=V` | `--define K=V` |
   | `--footer:js='…'` | `--footer '…'` |
   | no alias / no banner in the old line | **check why.** Default to the new behaviour unless the server breaks; if it does, use `--no-zod-alias` / `--no-banner` and say why in the PR. |

3. `"bundle": "mcp-utils-bundle [flags]"`. A repo that runs a pre-step keeps
   it: `"bundle": "node scripts/third-party-notices.mjs && mcp-utils-bundle --footer '…'"`.
4. A `scripts/bundle.mjs` that only built options: delete it. One that needs
   esbuild plugins: keep it, and spread
   `fleetBundleOptions({ … })` from `@chrischall/mcp-utils/bundle`.
5. **Drop `--define:process.env.FETCHPROXY_WS_PORT=undefined`** (7 repos, the
   variants with `'"1"'` WS defines). It compiled the env override out of the
   bundle. Since the port fix (§4b) mcp-utils no longer forwards an unset
   port, so `FETCHPROXY_WS_PORT` should work again. Verify with the boot suite
   (§3a).
6. Verify: `npm run build`, then the boot suite boots `dist/bundle.js` from a
   directory with no `node_modules`.

---

## 2. Skills and docs

### 2a. `mcp-utils-skill-sections` (U7)

**Replaces:** hand-typed boilerplate in the 124 fleet SKILL.md files
(skills.md §1): 41 "Setup" sections in 41 variants, 73 "In context groups"
sections in 73 variants, the confirm flow described two incompatible ways (9
token-only skills: alexa, apple-icloud, boardgamearena, calendly, hellofresh,
iaqualink, juggle, warapp, workday), 12 skills of write-gated servers that
never mention confirmation (alphaportal, freshbooks, groupon, harristeeter,
insync, microsoft-teams, office-outlook, pickuppatrol, remind, rxlocal,
therapyportal, zola), bespoke "untrusted" wording in 47, and a hosted connector
mentioned by only 7 of the 79 hostable repos.

**Recipe, per MCP-usage skill (`skills/<name>/SKILL.md`, not the `-fpx` one):**

1. Replace the hand-written "Setup" section with
   ```markdown
   <!-- fleet:setup -->
   <!-- /fleet:setup -->
   ```
   Keep service-specific setup (where to find the API key, which tab to sign
   into) as prose AFTER the closing marker.
2. If `src` calls `confirmWrite` / `registerWrite` / `defineWrite`, replace any
   confirm text with `<!-- fleet:confirm -->` … `<!-- /fleet:confirm -->`.
3. If any tool returns third-party text (`untrustedResult`,
   `UNTRUSTED_DESCRIPTION_SUFFIX`), add `<!-- fleet:untrusted -->` …
   `<!-- /fleet:untrusted -->`.
4. Replace the "In context groups" section with `<!-- fleet:context-groups -->`
   … `<!-- /fleet:context-groups -->`. Move anything the hints cannot express
   (brief-line format, a "new count unknown" caveat, a compound-ask example)
   below the closing marker.
5. `npm run build && npx mcp-utils-skill-sections --write`. Read the diff.
   Wrong output means wrong source data, so fix that data, not the generated
   text:
   - the env table comes from `manifest.json` `user_config`;
   - the hosted URL comes from `mint.yaml` `slug`;
   - the group text comes from `_meta.mint`.
6. Add `"skills:check": "mcp-utils-skill-sections --check"` and run it in CI
   after the build. The workflows-side wiring is a separate PR there.

`--print <section>` shows a section without touching files.

### 2b. Contradictions fixed in `mcp-fleet-builder` (U7). Apply the same fixes to repo skills

| claim | truth (verified 2026-12-05) | repos to fix |
| --- | --- | --- |
| pair code is 6 digits / `NNN-NNN` | **8 digits, `NNNN-NNNN`**, since fetchproxy 3.0.0 / protocol 4 (`fetchproxy/packages/protocol/src/frames.ts`, `pair-pending`) | angi, office-outlook, simplepractice, skylight |
| `fpx health -p <r>` "shows bridge connection state when a call fails" | It builds its own server and only `listen()`s, which loads the identity and nothing else, because the bind and election are lazy. It then prints `bridgeHealth()`, so it **always** reports `role: null` (`fetchproxy/packages/cli/src/verbs/health.ts`). Use `fpx pair -p <r>` (a real `HEAD /` through the tab) or `lsof -nP -iTCP:37149` during a call. The fetchproxy CLI README's verb table makes the same wrong claim: that is a fetchproxy doc fix. | alltrails, angi, booli, compass, easytable, etix, hemnet, homes, honeybook, musescore, onehome, opentable, redfin, resy, setlist, tock, workday, zillow |
| "Safari isn't available yet" / load the zip unpacked only | ContextMint Bridge's Chrome Web Store and App Store listings are not public yet; until they are, install a build from the `nullnet-app/contextmint-bridge` releases page (Chrome: verify the zip, load it unpacked; Safari: the bridge README). Matches `@fetchproxy/cli`'s SETUP.md. | ~31 repos (skills.md §1c.2). The generated `setup` section covers MCP-usage skills; fpx skills take the fetchproxy-owned shared reference (plan F1) |
| "~50" MCPs | 83 `*-mcp` directories (81 with a package.json) | — |

`mcp-fleet-builder` now links `workflows/docs/fleet-conventions.md`. The
reverse link and fleet-conventions' stale "4 repos run versionSyncTest" (69
do) are the workflows PR's (W7) job.

---

## 3. The `/test` contract kit (U5)

Every recipe here replaces a test file, so the PR is `test:`, which is hidden
and releases nothing, unless it ships alongside a runtime change.

### 3a. `defineServerBootSuite` / `stdioHandshake` / `listBundleTools`

**Replaces:** `tests/server-boot.test.ts` in 72 repos (~8,700 LOC; code-D A4,
code-B A3: setlist, simplisafe, tock, …) and the `listToolsViaStdio` helpers.

```ts
// tests/server-boot.test.ts
import { join } from 'node:path';
import { defineServerBootSuite } from '@chrischall/mcp-utils/test';
defineServerBootSuite({
  root: join(import.meta.dirname, '..'),
  minTools: 10,                       // a floor, never the exact count
  mustInclude: ['acme_healthcheck'],
  blankEnv: ['ACME_TOKEN'],           // boot must survive no credentials
});
```
Use `bundle: false` for a repo that ships no bundle, and
`build: 'skip-if-missing'` where CI builds first.

### 3b. `annotationProblems` / `annotationViolations`, `listRegisteredTools`

**Replaces:** 69 annotation meta-test files, and 36 repos that stub
`registerTool` to collect tools (code-D A9, code-B A4, code-E A4).
`expect(annotationProblems(await listBundleTools({ root }))).toEqual([])`.
The write rule is settled as `readOnlyHint !== true` means a write, per the
spec default.

### 3c. `expectMintHintContract` / `mintHintReport`

**Replaces:** the per-repo `hints.test.ts` (77 repos' tests, 136–423 LOC each;
code-D A2, code-E A2).

```ts
const tools = await listBundleTools({ root });
expectMintHintContract(tools, { prefix: 'acme', domain: 'home' });
expect(mintHintReport(tools, { prefix: 'acme' }).byIntent).toEqual(EXPECTED_BY_INTENT);
```
Keep the repo's intent table. That table is the decision; the kit only checks
the rules.

### 3d. `checkPackaging` / `checkManifestSchema` / `checkManifestRoster` / `checkReleaseFiles`

**Replaces:** 48 `packaging.test.ts` and the `mcpServers` check copied into 83
repos (code-D A8).
`expect(checkPackaging({ root })).toEqual([])`, and likewise for the roster
(manifest `tools` against the served list) and the release files
(release-please `extra-files` against the version-bearing files). These also
flag the schema drift in infra.md §2:
- `manifest_version 0.2`: accessoticketing, housecallpro, kiaaccess, remind, schoolpass;
- legacy `dxt_version`: apple-swift-mcp, canvas-parent, infinitecampus, signupgenius, skylight;
- old `server.json` schemas: accessoticketing, housecallpro, remind.

Fix the files; never loosen the check.

### 3e. Confirm-flow and fixture helpers

`confirmPreview(h, name, args)` / `callConfirmed(h, name, args)`,
`ELICIT_ACCEPT` / `ELICIT_DECLINE` (harness options), `textOf(result)`,
`fakeJwt(claims)`, `restoreEnvAfterEach()`.

**Replaces:**
- `phaseOne` / `confirmedCall` and the ACCEPT/DECLINE constants: ~29 repos (code-C A5, code-A N4, code-D A12);
- `fakeJwt` copies: 18 repos (code-E A13);
- `toolResultText`: 8 repos (code-E A15).

### 3f. `isolateStateDir` / `installHomeLeakGuard`

**Replaces:** `tests/_setup.ts` temp-dir plus `~/.<name>-mcp` tripwire in ~18
repos (code-A N7, code-B A7, code-C A6, code-D A5: artsonia, canvas-parent,
creditkarma, apple-icloud, crowntowncompost, evite, infinitecampus,
schoolpass, signupgenius, simplisafe, …).

```ts
// tests/_setup.ts
import { isolateStateDir, installHomeLeakGuard } from '@chrischall/mcp-utils/test';
const { realHome } = isolateStateDir({ env: { ACME_SESSION_CACHE: 'false', ACME_SESSION_FILE: (d) => `${d}/session.json` } });
installHomeLeakGuard({ home: realHome, stateDirs: ['.acme-mcp'] });
```
`removeCreated: true` also deletes a state dir the suite created (never a
pre-existing one).

---

## 4. Runtime helpers

### 4a. `@chrischall/mcp-utils/mint` (U2)

**Replaces:** `src/tools/hints.ts` in ~79 repos, each re-declaring
`MintIntent`, `MintHint` and a `<domain>Meta` factory (code-A N2, code-B A1,
code-C A2, code-D A1, code-E A1), plus compass's `withMintMeta` Proxy.

```ts
import { mintMeta } from '@chrischall/mcp-utils/mint';
export const homeMeta = mintMeta('home');   // homeMeta('whats-new', { canonical: true })
```
Delete the local types and tables. The tests take 3c.

### 4b. Port default: `FETCHPROXY_DEFAULT_PORT`, `readPortEnv(key)` (U1)

**Replaces:** the `37_149` literal in 9+ repos (code-A N10, code-B A13, code-E
A17: alltrails, angi, artsonia, band, boardgamearena, booli, compass, concur,
…). **Fixes:** hard-coding the port beside
`readPortEnv('<SVC>_WS_PORT', 37149)` defeats `@fetchproxy/server`'s own
`FETCHPROXY_WS_PORT ?? 37149` default.

Recipe: `port: readPortEnv('ACME_WS_PORT')`, with no fallback, so it is
`undefined` when unset, passed to `createFetchproxyTransport`, which no longer
forwards an undefined port. Use `FETCHPROXY_DEFAULT_PORT` where a number is
needed for display. Commit type: `fix:`.

### 4c. `urlToPath` hardening (U1)

`/html`'s `urlToPath` now rejects non-http(s) schemes and protocol-relative
paths (ported from realty-core, fleet-audit#666/#675). Consumers with a local
`urlToPath` delete it and import. realty-core keeps its own until it depends
on mcp-utils.

### 4d. `cancellableSleep`, `setCookiesOf` (U1)

These are now public. Repos that deep-imported `internal/sleep` or re-derived
`getSetCookie()` handling switch to the root import.

### 4e. Brief view: `briefLine`, `briefDate`, `briefNote(s)`, `briefResult`, `briefViewParam`, `createViewKit({ brief })` (U3)

**Replaces:** the context-groups `view: "brief"` rung, hand-rolled in ~55
repos (code-A N3, code-B A2, code-C A1, code-D A3, code-E A3: infinitecampus
`view.ts`, insync `view.ts`, ioffice `brief.ts`, jobber `brief.ts`, concur
`hints.ts`, …), with drift in the escaping, the 24-char floor and the note
lines.

**Recipe:**
1. A repo on `createViewKit`: `createViewKit(views, { brief: true })`, then in
   the handler
   `if (kit.isBrief(view)) return kit.briefResult(items.map(i => briefLine({ title, date: briefDate(i.when), status })))`.
2. Otherwise use `view: briefViewParam(['compact', 'full'])` and
   `briefResult(lines, { … })`.
3. Delete the local `BRIEF_MAX`, `cut`, `line` and `untrustedBriefResponse`.
4. Keep the repo's brief-line tests. They are the behaviour pin, so expect a
   few to change where the local copy had drifted from the contract: escaping
   a leading `-- ` or `\`, the 24-char title floor, `-- N of M shown`. Treat
   those changes as `fix:`.

### 4f. Registrar `_meta` and annotation overrides; `defineWrite({ gate: false })` (U4)

**Replaces:**
- Proxy or patch workarounds on `server.registerTool`: juggle `withMeta`,
  insync `withToolMeta`, office-outlook `patchRegisterTool` and
  `registerUngatedWrite`, compass, redfin, zillow, homes, onehome (code-C A3,
  code-D A7);
- local annotation fix-ups on healthcheck and session tools.

**Recipe:**
- Pass `_meta: homeMeta('change')` and `annotations: { idempotentHint: true }`
  straight to `registerWrite` / `defineWrite` / `registerBatchTool` /
  `registerConfirmTool` / `registerUploadSlotsTool` and the three healthcheck
  factories.
- `registerSessionTools` takes one `_meta` and per-tool
  `annotations: { register, setActive, context }`.
- An ungated batch op becomes `defineWrite({ …, gate: false })`.
- Delete the patch helpers.

Annotations now merge key by key over the defaults, so pass only the key you
change.

### 4g. `deferredEnv` (U6)

**Replaces:** the boot-safe "configError" holder in ~48 repos (code-E A5:
tempo, splitwise, tripadvisor, viator, workvivo, workday, vibo, warapp, …).

```ts
const token = deferredEnv('ACME_TOKEN', { hint: 'Set ACME_TOKEN to an API token from …', trim: false });
createApiClient({ baseUrl, getToken: token.get });   // throws McpToolError with the hint on first use
```
A healthcheck reads `token.configured`. Keep the repo's test that the server
boots without the variable, because §3a covers it.

### 4h. Session cache: `createEnvSessionCache`, `credentialBinding`, `reportCacheWriteFailure` (U6)

**Replaces:**
- `src/session-cache.ts` in 9 repos (artsonia, canvas-parent,
  crowntowncompost, evite, infinitecampus, ofw, schoolpass, signupgenius, …);
- ~15 `reportCacheWriteFailure` copies (code-A N7, code-B A6, code-C A7,
  code-D A6).

```ts
const cache = createEnvSessionCache<PersistedCookieSession<Session>>({
  envPrefix: 'ACME', subdir: '.acme-mcp',
  boundTo: credentialBinding('password', user, pass),
  validate: (raw) => (isSession(raw) ? raw : null),
});
new CookieSessionManager({ …, persistence: cache ?? undefined, onPersistError: reportCacheWriteFailure('acme-mcp') });
```
**Watch the on-disk compatibility.** If the repo's existing binding digest
differs from `credentialBinding`'s, users re-authenticate once. That is
acceptable; say so in the PR.

### 4i. `json` narrowing (U6)

`isRecord`, `asRecord`, `asString`, `asNumber`, `asBoolean`, `asArray`,
`asStringArray`, `firstString` and `JsonRecord` (core barrel).

**Replaces:** `type Rec` / `isRecord` / `asRec` / `str` / `num` / `bool`
copies, 15+ copies in 17+ repos (code-A N8, code-B A10, code-C A12, code-E
A12: apple-icloud ×5, boardgamearena, creditkarma `json.ts`, alexa, canvas,
band, …).

Check the semantics before swapping:
- `asString` treats a blank string as absent unless `{ allowEmpty: true }`,
  and trims only with `{ trim: true }`;
- `asNumber` accepts numeric strings only with `{ numericString: true }`.

Read the options, and keep the repo's behaviour.

### 4j. Zoned time (U6)

`zonedWallTimeToInstant`, `toIsoWithOffset`, `isoDateInZone`, `offsetAt`,
`zoneOffsetMinutes`, `formatUtcOffset`, `wallPartsInZone`, `requireIanaZone`.

**Replaces:** ofw-mcp `timestamps.ts`, and the `formatToParts` offset logic in
12 repos (code-A N13, code-B A11, code-C A11, code-D A10).

### 4k. `withTimeout` / `withTimeoutOr` (U6)

**Replaces:**
- the rejecting form in alltrails, band and warapp;
- the null-fallback form in app-store-connect, artsonia, canvas-parent and
  apple-icloud's healthcheck (code-A N9).

### 4l. `assertNotEdgeBlocked`, `CookieJar.fromHeader` (U6)

`assertNotEdgeBlocked({ status, headers, body }, { service, method, path })` replaces 44–47 two-line
`detectEdgeBlock(…)` → `throw new EdgeBlockedError(…)` sites (code-B A9:
crowntowncompost, freshbooks, evite, hellofresh, honeybook, …).
`CookieJar.fromHeader` replaces `jarFromHeader` in artsonia, crowntowncompost
and ofw.

### 4m. `registerUploadSlotsTool` (U6, `/export`)

**Replaces:** the `<prefix>_upload_slots` tool in ~13 repos (code-E A6:
skylight, vibo, untappd, warapp, therapyportal, concur, evite, insync,
myatriumhealth, teams, outlook, ofw).

```ts
registerUploadSlotsTool(server, {
  name: 'vibo_upload_slots',
  consumers: 'vibo_set_profile_photo (`blobKey`)',
  allowedMime: ['image/jpeg', 'image/png'], maxBytes: 10 * 1024 * 1024,
  _meta: familyMeta('other'),
});
```
therapyportal's singular `therapyportal_upload_slot` keeps its name. Renaming
a served tool is a breaking change, so it goes in its own PR if it happens at
all.

---

## 5. Not in this release (deferred, and why)

- **AGENTS.md sync:** the mcp-utils `AGENTS.md` is untracked (not in git), so
  this branch leaves it alone. The fleet decision (symlink everywhere, or
  `sync-agents-md.mjs --check` in CI) belongs with the workflows PR.
- **Generating `plugin.json` / `marketplace.json` / `server.json` /
  `manifest.json` headers** (skills.md §2), and settling the marketplace
  owner-name drift ("Chris Hall" ~60, "Chris Chall" ~23): this needs an owner
  decision on the canonical owner and marketplace name first.
- **The `fpx` common-setup reference** is owned by fetchproxy (plan F1),
  because it changes with the CLI and protocol.
- **Subject-directory helper, cookie-bootstrap bridge factory, `sendOnce`,
  redirect-with-host-gate fetch** (code-A N5/N6, code-C A4/A8): these were
  surveyed but are not part of U1–U7.
