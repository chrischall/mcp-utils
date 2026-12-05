/**
 * Packaging, manifest and release-file invariants, each returning a problem
 * list like {@link versionSyncTest} (`[]` = clean).
 *
 * Consolidates `tests/packaging.test.ts` (48 repos), `tests/manifest-roster.test.ts`
 * / `manifest.test.ts` (band, concur, apple-icloud, angi, artsonia, booli),
 * `tests/plugin-manifest.test.ts` and the extended `version-sync.test.ts`
 * copies. Each check only inspects files that exist, so a repo without (say)
 * a Claude plugin is not failed for lacking one.
 *
 * Schema age is checked too, because it drifts silently: 6 repos still ship
 * `manifest_version: "0.2"`, 5 carry the legacy `dxt_version`, 19 declare no
 * `compatibility.runtimes.node`, and 3 `server.json` files point at a
 * pre-2025-12-11 registry schema (survey 2026-12-05).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ListedTool } from './boot.js';

type Json = Record<string, unknown>;

function readJson(root: string, path: string): Json | undefined {
  const file = join(root, path);
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, 'utf8')) as Json;
}

function obj(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

/**
 * The mcpb manifest's top-level keys. The schema is `additionalProperties:
 * false`, so one stray key fails `mcpb pack` outright (copied from concur's
 * roster test, which copied it from the schema).
 */
export const MCPB_MANIFEST_KEYS: ReadonlySet<string> = new Set([
  '$schema', 'dxt_version', 'manifest_version', 'name', 'display_name', 'version', 'description',
  'long_description', 'author', 'repository', 'homepage', 'documentation', 'support', 'icon', 'icons',
  'screenshots', 'server', 'tools', 'tools_generated', 'prompts', 'prompts_generated', 'keywords', 'license',
  'privacy_policies', 'compatibility', 'user_config', 'localization', '_meta',
]);

/** The current mcpb `manifest_version`. */
export const MCPB_MANIFEST_VERSION = '0.3';

/** The oldest MCP Registry `server.json` schema date the fleet accepts. */
export const MIN_SERVER_SCHEMA = '2025-12-11';

/** Options for {@link checkManifestSchema}. */
export interface ManifestSchemaOptions {
  /** The lowest acceptable Node major in `compatibility.runtimes.node` (default 22). */
  minNode?: number;
  /** The expected `manifest_version` (default {@link MCPB_MANIFEST_VERSION}). */
  manifestVersion?: string;
}

/**
 * Schema-level checks on a parsed mcpb `manifest.json`: `$schema` present,
 * `manifest_version` current, no legacy `dxt_version`, only schema keys, and a
 * `compatibility.runtimes.node` floor of the form `>=MAJOR[.MINOR[.PATCH]]` at
 * or above `minNode`.
 */
export function checkManifestSchema(manifest: Json, options: ManifestSchemaOptions = {}): string[] {
  const problems: string[] = [];
  const expected = options.manifestVersion ?? MCPB_MANIFEST_VERSION;
  const minNode = options.minNode ?? 22;
  const p = (msg: string) => problems.push(`manifest.json: ${msg}`);

  if (typeof manifest.$schema !== 'string' || manifest.$schema === '') p('$schema is missing');
  if (manifest.manifest_version === undefined) p(`manifest_version is missing; expected "${expected}"`);
  else if (manifest.manifest_version !== expected) {
    p(`manifest_version ${JSON.stringify(manifest.manifest_version)} is out of date; expected "${expected}"`);
  }
  if ('dxt_version' in manifest) p('dxt_version is the legacy DXT key; drop it (manifest_version replaces it)');
  for (const key of Object.keys(manifest)) {
    if (!MCPB_MANIFEST_KEYS.has(key)) p(`top-level key "${key}" is not in the mcpb schema (additionalProperties: false)`);
  }

  const node = obj(obj(manifest.compatibility).runtimes).node;
  if (node === undefined) p('compatibility.runtimes.node is missing; declare the Node floor (e.g. ">=22.5.0")');
  else {
    const m = typeof node === 'string' ? /^>=\s*(\d+)(?:\.\d+){0,2}$/.exec(node.trim()) : null;
    if (!m) p(`compatibility.runtimes.node ${JSON.stringify(node)} is not a ">=MAJOR[.MINOR[.PATCH]]" floor`);
    else if (Number(m[1]) < minNode) p(`compatibility.runtimes.node "${node}" is below the fleet floor (Node ${minNode})`);
  }
  return problems;
}

/** Options for {@link checkPackaging}. */
export interface PackagingOptions extends ManifestSchemaOptions {
  /** Repo root. */
  root: string;
  /** Entries `package.json#files` must contain, beyond `dist` and whichever of `skills` / `mint.yaml` exist. */
  requireFiles?: readonly string[];
  /** Oldest acceptable `server.json` `$schema` date (default {@link MIN_SERVER_SCHEMA}). */
  minServerSchema?: string;
}

/**
 * The publish-time invariants that only fail once a tag exists:
 * - `package.json`: `repository.url`; `publishConfig.access: "public"` when
 *   scoped; `files` carries `dist` plus `skills` / `mint.yaml` when present;
 *   exactly one `bin` when it has any.
 * - `.claude-plugin/plugin.json`: no `mcp` key (Claude Code reads only
 *   `mcpServers`), and `mcpServers` points at a file that exists.
 * - `.mcp.json`: every server launches `npx -y <package>`, never `dist/`.
 * - `server.json`: description ≤ 100 chars (else `mcp-publisher` 422s),
 *   `packages[0].identifier` is the package name, `$schema` not older than
 *   `minServerSchema`.
 * - `manifest.json`: {@link checkManifestSchema}.
 */
export function checkPackaging(options: PackagingOptions): string[] {
  const { root } = options;
  const problems: string[] = [];
  const pkg = readJson(root, 'package.json') ?? {};
  const name = typeof pkg.name === 'string' ? pkg.name : '';

  if (typeof obj(pkg.repository).url !== 'string') problems.push('package.json: repository.url is missing (npm provenance validates it)');
  if (name.startsWith('@') && obj(pkg.publishConfig).access !== 'public') {
    problems.push('package.json: a scoped package needs publishConfig.access "public"');
  }
  const files = Array.isArray(pkg.files) ? (pkg.files as unknown[]) : [];
  const required = [
    'dist',
    ...['skills', 'mint.yaml'].filter((f) => existsSync(join(root, f))),
    ...(options.requireFiles ?? []),
  ];
  for (const f of required) if (!files.includes(f)) problems.push(`package.json: files must include "${f}"`);
  if (pkg.bin !== undefined && typeof pkg.bin === 'object') {
    const count = Object.keys(obj(pkg.bin)).length;
    if (count !== 1) problems.push(`package.json: expected exactly one bin, found ${count}`);
  }

  const plugin = readJson(root, '.claude-plugin/plugin.json');
  if (plugin) {
    if ('mcp' in plugin) problems.push('.claude-plugin/plugin.json: has an "mcp" key — Claude Code reads only "mcpServers"');
    const target = plugin.mcpServers;
    if (typeof target === 'string' && !existsSync(join(root, '.claude-plugin', '..', target))) {
      problems.push(`.claude-plugin/plugin.json: mcpServers points at ${target}, which does not exist`);
    }
  }

  const mcpJson = readJson(root, '.mcp.json');
  if (mcpJson) {
    for (const [server, raw] of Object.entries(obj(mcpJson.mcpServers))) {
      const cfg = obj(raw);
      const args = Array.isArray(cfg.args) ? cfg.args : [];
      if (cfg.command !== 'npx' || !args.includes('-y') || !args.includes(name)) {
        problems.push(`.mcp.json: server "${server}" must launch the published package (npx -y ${name}), not ${String(cfg.command)}`);
      }
      if (JSON.stringify(cfg).includes('dist/')) {
        problems.push(`.mcp.json: server "${server}" references dist/, which is gitignored and not installed`);
      }
    }
  }

  const server = readJson(root, 'server.json');
  if (server) {
    const description = typeof server.description === 'string' ? server.description : '';
    if (description.length > 100) problems.push(`server.json: description is ${description.length} chars; the registry caps it at 100`);
    const identifier = obj(Array.isArray(server.packages) ? server.packages[0] : undefined).identifier;
    if (identifier !== undefined && identifier !== name) {
      problems.push(`server.json: packages[0].identifier ${JSON.stringify(identifier)} is not the package name "${name}"`);
    }
    const floor = options.minServerSchema ?? MIN_SERVER_SCHEMA;
    if (typeof server.$schema !== 'string') problems.push('server.json: $schema is missing');
    else {
      const date = /\/schemas\/(\d{4}-\d{2}-\d{2})\//.exec(server.$schema)?.[1];
      if (!date) problems.push(`server.json: $schema ${server.$schema} names no dated registry schema`);
      else if (date < floor) problems.push(`server.json: $schema is the ${date} registry schema; expected ${floor} or newer`);
    }
  }

  const manifest = readJson(root, 'manifest.json');
  if (manifest) problems.push(...checkManifestSchema(manifest, options));
  return problems;
}

/** Options for {@link checkManifestRoster}. */
export interface ManifestRosterOptions {
  /** Repo root. */
  root: string;
  /** The served tools — names, or `tools/list` entries. */
  registered: readonly (string | Pick<ListedTool, 'name'>)[];
  /** Also check `README.md` names every tool in backticks (default false). */
  readme?: boolean;
  /** With `readme`: every `<prefix>_…` identifier the README mentions must be a registered tool. */
  prefix?: string;
}

/**
 * `manifest.json#tools` is what an `.mcpb` host shows the user, and nothing
 * else reads it — a missing tool boots fine and is simply never offered. Check
 * it names exactly the registered tools (both directions, no duplicates, no
 * blank descriptions), and optionally that the README's table does too.
 */
export function checkManifestRoster(options: ManifestRosterOptions): string[] {
  const { root } = options;
  const problems: string[] = [];
  const registered = options.registered.map((t) => (typeof t === 'string' ? t : t.name));
  const manifest = readJson(root, 'manifest.json') ?? {};
  if (!Array.isArray(manifest.tools)) return ['manifest.json: has no tools[] array'];
  const listed = (manifest.tools as unknown[]).map(obj);
  const names = listed.map((t) => String(t.name));

  for (const n of registered) if (!names.includes(n)) problems.push(`manifest.json: ${n} is registered but not listed in tools[]`);
  for (const n of new Set(names)) if (!registered.includes(n)) problems.push(`manifest.json: ${n} is listed in tools[] but not registered`);
  const seen = new Set<string>();
  for (const n of names) {
    if (seen.has(n)) problems.push(`manifest.json: ${n} is listed more than once`);
    seen.add(n);
  }
  for (const t of listed) {
    if (typeof t.description !== 'string' || t.description.trim() === '') problems.push(`manifest.json: ${String(t.name)} has a blank description`);
  }

  if (options.readme) {
    const readme = existsSync(join(root, 'README.md')) ? readFileSync(join(root, 'README.md'), 'utf8') : '';
    for (const n of registered) if (!readme.includes(`\`${n}\``)) problems.push(`README.md: ${n} is registered but not named (as \`${n}\`)`);
    if (options.prefix) {
      const re = new RegExp(`\\b${options.prefix}_[a-z0-9_]+\\b`, 'g');
      for (const n of new Set(readme.match(re) ?? [])) {
        if (!registered.includes(n)) problems.push(`README.md: names ${n}, which is not registered`);
      }
    }
  }
  return problems;
}

/** Options for {@link checkReleaseFiles}. */
export interface ReleaseFilesOptions {
  /** Repo root. */
  root: string;
  /** Plain (non-JSON) files that must be registered in `extra-files`, e.g. `src/version.ts`. */
  versionFiles?: readonly string[];
  /** The expected `initial-version` when one is set (default `0.1.0`; an absent one is not flagged). */
  initialVersion?: string;
}

/** The fleet's version-bearing JSON files: path, release-please jsonpath, and how to read it. */
const VERSION_SITES: readonly { path: string; jsonpath: string; read: (j: Json) => { at: string; value: unknown }[] }[] = [
  { path: 'manifest.json', jsonpath: '$.version', read: (j) => [{ at: '$.version', value: j.version }] },
  { path: 'server.json', jsonpath: '$.version', read: (j) => [{ at: '$.version', value: j.version }] },
  {
    path: 'server.json',
    jsonpath: '$.packages[*].version',
    read: (j) => (Array.isArray(j.packages) ? j.packages : []).map((p, i) => ({ at: `$.packages[${i}].version`, value: obj(p).version })),
  },
  { path: '.claude-plugin/plugin.json', jsonpath: '$.version', read: (j) => [{ at: '$.version', value: j.version }] },
  {
    path: '.claude-plugin/marketplace.json',
    jsonpath: '$.metadata.version',
    read: (j) => [{ at: '$.metadata.version', value: obj(j.metadata).version }],
  },
  {
    path: '.claude-plugin/marketplace.json',
    jsonpath: '$.plugins[*].version',
    read: (j) => (Array.isArray(j.plugins) ? j.plugins : []).map((p, i) => ({ at: `$.plugins[${i}].version`, value: obj(p).version })),
  },
];

/**
 * Every version-bearing manifest equals `package.json#version` and is
 * registered in release-please's `extra-files` (else a release PR bumps
 * package.json and leaves it behind), `.release-please-manifest.json` agrees,
 * `package-name` is the package name, and an `initial-version`, when set, is `0.1.0`.
 */
export function checkReleaseFiles(options: ReleaseFilesOptions): string[] {
  const { root } = options;
  const config = obj(obj(readJson(root, 'release-please-config.json')?.packages)['.']);
  if (Object.keys(config).length === 0) return ['release-please-config.json: missing, or has no packages["."]'];
  const problems: string[] = [];
  const pkg = readJson(root, 'package.json') ?? {};
  const version = pkg.version;
  const extra = (Array.isArray(config['extra-files']) ? config['extra-files'] : []).map((e) =>
    typeof e === 'string' ? e : `${String(obj(e).path)}#${String(obj(e).jsonpath)}`,
  );

  for (const site of VERSION_SITES) {
    const json = readJson(root, site.path);
    if (!json) continue;
    const values = site.read(json);
    if (values.length === 0) continue;
    for (const { at, value } of values) {
      if (value !== version) problems.push(`${site.path}#${at} is ${String(value)} (expected ${String(version)})`);
    }
    if (!extra.includes(`${site.path}#${site.jsonpath}`)) {
      problems.push(`${site.path}#${site.jsonpath} is not registered in release-please extra-files`);
    }
  }
  const rpManifest = readJson(root, '.release-please-manifest.json');
  if (rpManifest && rpManifest['.'] !== version) {
    problems.push(`.release-please-manifest.json#["."] is ${String(rpManifest['.'])} (expected ${String(version)})`);
  }
  for (const f of options.versionFiles ?? []) {
    if (!extra.includes(f)) problems.push(`${f} is not registered in release-please extra-files`);
  }
  if (config['package-name'] !== undefined && config['package-name'] !== pkg.name) {
    problems.push(`release-please-config.json: package-name ${JSON.stringify(config['package-name'])} is not the package name "${String(pkg.name)}"`);
  }
  const initial = options.initialVersion ?? '0.1.0';
  // Absent is fine: it only matters before the first release, and released
  // repos often dropped it. A wrong value is what bit the fleet (1.0.0 starts).
  if (config['initial-version'] !== undefined && config['initial-version'] !== initial) {
    problems.push(`release-please-config.json: initial-version is ${JSON.stringify(config['initial-version'])}; a fleet package starts at "${initial}"`);
  }
  return problems;
}
