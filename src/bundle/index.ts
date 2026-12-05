/**
 * `@chrischall/mcp-utils/bundle` — the fleet's esbuild bundle, as options and
 * as a CLI (`mcp-utils-bundle`).
 *
 * Consolidates the `scripts.bundle` one-liner 78 fleet repos carry in 26
 * variants (centralization survey 2026-12-05, infra.md §2), plus the nine
 * `scripts/bundle.mjs` copies (workday, …) that moved it into a file. The
 * dominant form is
 *
 * ```text
 * esbuild src/index.ts --bundle --alias:zod/v4=./node_modules/zod/v4/index.cjs
 *   --platform=node --format=esm --external:dotenv
 *   --banner:js='import { createRequire as __createRequire } from "module"; const require = __createRequire(import.meta.url);'
 *   --outfile=dist/bundle.js
 * ```
 *
 * and every part of it is load-bearing:
 * - **`zod/v4` → its CommonJS build.** The MCP SDK v2 imports `zod/v4` as ESM,
 *   whose class initialisation breaks when esbuild inlines it. The alias is
 *   resolved through Node (`require.resolve('zod/v4')` from the project), so a
 *   nested or hoisted install both work — the literal `./node_modules/…` path in
 *   the one-liner only worked hoisted. 13 repos lacked it.
 * - **The `createRequire` banner.** An ESM bundle has no `require`, and inlined
 *   CommonJS (`ws`, …) calls it; without the banner the bundle dies on the
 *   first `require` at runtime. 15 repos lacked it.
 * - **`dotenv` external.** Deliberate: the fleet loads `.env` through a guarded
 *   dynamic import for local dev only, and the `.mcpb` ships no
 *   `node_modules`, so in the packaged bundle the import fails and is skipped.
 *   Inlining it would turn `.env` loading on inside Claude Desktop.
 *
 * What used to be an unexplained omission is now a written opt-out:
 * `--no-zod-alias`, `--no-banner`, `--no-external-dotenv`. Additions:
 * `--external <pkg>` (repeatable), `--define KEY=VALUE` (repeatable),
 * `--ws-no-native` (the `WS_NO_BUFFER_UTIL` / `WS_NO_UTF_8_VALIDATE` defines),
 * `--dirname-shim` (adds `__filename` / `__dirname` to the banner),
 * `--footer <js>`, `--entry`, `--outfile`.
 *
 * esbuild is NOT a dependency of this package: it is resolved from the
 * consuming project (every fleet repo has it as a devDependency), so a
 * consumer's esbuild version is the one that runs. The option builder is pure
 * and zero-dep, so a repo that needs a plugin can `import { fleetBundleOptions }`
 * in its own `scripts/bundle.mjs` and spread it.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The banner every fleet bundle starts with: gives the ESM bundle a `require`. */
export const BUNDLE_BANNER =
  'import { createRequire as __createRequire } from "module"; const require = __createRequire(import.meta.url);';

/** {@link BUNDLE_BANNER} plus `__filename` / `__dirname`, for code that reads them (`--dirname-shim`). */
export const BUNDLE_DIRNAME_BANNER =
  BUNDLE_BANNER
  + ' import { fileURLToPath as __fileURLToPath } from "url"; import { dirname as __pathDirname } from "path";'
  + ' const __filename = __fileURLToPath(import.meta.url); const __dirname = __pathDirname(__filename);';

/** The parsed bundle configuration. Every field has the fleet default. */
export interface BundleConfig {
  /** Entry point (default `src/index.ts`). */
  entry?: string;
  /** Output file (default `dist/bundle.js`, the path `manifest.json` and the boot kit expect). */
  outfile?: string;
  /** Alias `zod/v4` to its CommonJS build (default true). */
  zodAlias?: boolean;
  /** Prepend the `createRequire` banner (default true). */
  banner?: boolean;
  /** Also define `__filename` / `__dirname` in the banner (default false). */
  dirnameShim?: boolean;
  /** Keep `dotenv` external so the packaged bundle never loads `.env` (default true). */
  externalDotenv?: boolean;
  /** Define `WS_NO_BUFFER_UTIL` / `WS_NO_UTF_8_VALIDATE` so `ws` never probes its native add-ons (default false). */
  wsNoNative?: boolean;
  /** Further packages to leave external. */
  external?: string[];
  /** Further `define`s, esbuild syntax (`{ 'process.env.X': '"1"' }`). */
  define?: Record<string, string>;
  /** A JS footer (e.g. a third-party-notices comment). */
  footer?: string;
}

/** {@link BundleConfig} plus where to resolve from. */
export interface FleetBundleInput extends BundleConfig {
  /** The project root (default `process.cwd()`); zod is resolved from here and esbuild builds here. */
  cwd?: string;
}

/** The esbuild `BuildOptions` subset {@link fleetBundleOptions} sets — structurally assignable to esbuild's type. */
export interface FleetBundleOptions {
  absWorkingDir: string;
  entryPoints: string[];
  bundle: true;
  platform: 'node';
  format: 'esm';
  outfile: string;
  external: string[];
  alias?: Record<string, string>;
  banner?: { js: string };
  footer?: { js: string };
  define?: Record<string, string>;
}

/**
 * The esbuild options for a fleet bundle. Pure apart from resolving `zod/v4`
 * (when the alias is on), which throws a message naming `--no-zod-alias` when
 * the project cannot resolve zod.
 */
export function fleetBundleOptions(input: FleetBundleInput = {}): FleetBundleOptions {
  const cwd = input.cwd ?? process.cwd();
  const external = [...(input.externalDotenv === false ? [] : ['dotenv']), ...(input.external ?? [])];
  const define: Record<string, string> = {
    ...(input.wsNoNative
      ? { 'process.env.WS_NO_BUFFER_UTIL': '"1"', 'process.env.WS_NO_UTF_8_VALIDATE': '"1"' }
      : {}),
    ...(input.define ?? {}),
  };
  const options: FleetBundleOptions = {
    absWorkingDir: cwd,
    entryPoints: [input.entry ?? 'src/index.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: input.outfile ?? 'dist/bundle.js',
    external,
  };
  if (input.zodAlias !== false) options.alias = { 'zod/v4': resolveZodV4Cjs(cwd) };
  if (input.banner !== false) options.banner = { js: input.dirnameShim ? BUNDLE_DIRNAME_BANNER : BUNDLE_BANNER };
  if (input.footer !== undefined) options.footer = { js: input.footer };
  if (Object.keys(define).length > 0) options.define = define;
  return options;
}

function resolveZodV4Cjs(cwd: string): string {
  try {
    // A `require` resolution picks zod's `require` export condition: the CJS build.
    return createRequire(join(cwd, 'package.json')).resolve('zod/v4');
  } catch {
    throw new Error(
      `mcp-utils-bundle: cannot resolve zod/v4 from ${cwd} for the zod/v4 → CommonJS alias. `
        + 'Install zod, or pass --no-zod-alias if this server never imports it.',
    );
  }
}

/** The CLI usage text. */
export const BUNDLE_USAGE = [
  'usage: mcp-utils-bundle [options]',
  '  --entry <file>          entry point (default src/index.ts)',
  '  --outfile <file>        output (default dist/bundle.js)',
  '  --external <pkg>        leave a package external (repeatable)',
  '  --define KEY=VALUE      esbuild define (repeatable)',
  '  --footer <js>           append a JS footer',
  '  --ws-no-native          define WS_NO_BUFFER_UTIL / WS_NO_UTF_8_VALIDATE',
  '  --dirname-shim          also define __filename / __dirname in the banner',
  '  --no-zod-alias          do not alias zod/v4 to its CommonJS build',
  '  --no-banner             do not prepend the createRequire banner',
  '  --no-external-dotenv    inline dotenv instead of leaving it external',
].join('\n');

const FLAGS: Record<string, (c: Required<Omit<BundleConfig, 'footer'>> & BundleConfig) => void> = {
  '--no-zod-alias': (c) => { c.zodAlias = false; },
  '--no-banner': (c) => { c.banner = false; },
  '--no-external-dotenv': (c) => { c.externalDotenv = false; },
  '--dirname-shim': (c) => { c.dirnameShim = true; },
  '--ws-no-native': (c) => { c.wsNoNative = true; },
};
const VALUED = new Set(['--entry', '--outfile', '--external', '--define', '--footer']);

/** Parse `mcp-utils-bundle` arguments into a full {@link BundleConfig}. Throws on anything it does not know. */
export function parseBundleArgs(argv: readonly string[]): BundleConfig & Required<Omit<BundleConfig, 'footer'>> {
  const config: BundleConfig & Required<Omit<BundleConfig, 'footer'>> = {
    entry: 'src/index.ts',
    outfile: 'dist/bundle.js',
    zodAlias: true,
    banner: true,
    dirnameShim: false,
    externalDotenv: true,
    wsNoNative: false,
    external: [],
    define: {},
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.indexOf('=');
    const flag = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
    const flagFn = FLAGS[flag];
    if (flagFn && flag === arg) {
      flagFn(config);
      continue;
    }
    if (!VALUED.has(flag)) throw new Error(`unknown option ${arg}`);
    let value: string | undefined;
    if (flag !== arg) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      i++;
    }
    if (value === undefined || value === '') throw new Error(`${flag} needs a value`);
    switch (flag) {
      case '--entry': config.entry = value; break;
      case '--outfile': config.outfile = value; break;
      case '--footer': config.footer = value; break;
      case '--external': config.external.push(value); break;
      case '--define': {
        const at = value.indexOf('=');
        if (at <= 0) throw new Error(`--define takes KEY=VALUE (got ${value})`);
        config.define[value.slice(0, at)] = value.slice(at + 1);
        break;
      }
    }
  }
  return config;
}

/** Seams for {@link runBundle}. */
export interface RunBundleOptions {
  /** Project root (default `process.cwd()`). */
  cwd?: string;
  /** Where messages go (default `console.error`). */
  log?: (line: string) => void;
}

/**
 * The `mcp-utils-bundle` CLI: parse, resolve the project's own esbuild, build.
 * Returns the exit code — 0 built, 1 build or setup failure, 2 usage error.
 */
export async function runBundle(argv: readonly string[], options: RunBundleOptions = {}): Promise<number> {
  const cwd = options.cwd ?? process.cwd();
  const log = options.log ?? ((line: string) => console.error(line));
  let config;
  try {
    config = parseBundleArgs(argv);
  } catch (err) {
    log(`mcp-utils-bundle: ${(err as Error).message}`);
    log(BUNDLE_USAGE);
    return 2;
  }
  let esbuild: { build: (opts: FleetBundleOptions) => Promise<unknown> };
  try {
    const entry = createRequire(join(cwd, 'package.json')).resolve('esbuild');
    esbuild = (await import(pathToFileURL(entry).href)) as typeof esbuild;
  } catch {
    log(`mcp-utils-bundle: esbuild is not installed in ${cwd} — npm install -D esbuild`);
    return 1;
  }
  try {
    await esbuild.build(fleetBundleOptions({ ...config, cwd }));
    return 0;
  } catch (err) {
    log(`mcp-utils-bundle: ${(err as Error).message}`);
    return 1;
  }
}
