/**
 * The common sections of a fleet repo's `skills/<name>/SKILL.md`, generated
 * between markers and checked in CI — the engine behind the
 * `mcp-utils-skill-sections` CLI.
 *
 * Why (centralization survey 2026-12-05, skills.md §1): no H2 section is
 * byte-identical across more than two of the fleet's 124 skills, because each
 * repo re-typed the same boilerplate and the copies drifted — 41 "Setup"
 * sections in 41 variants, the confirm flow described two incompatible ways
 * (and missing from 12 skills whose server gates writes), bespoke
 * "untrusted" wording in 47, a hosted connector mentioned by only 7 of the 79
 * hostable repos, and 73 hand-written "In context groups" sections restating
 * the `_meta.mint` hints the server already serves. A shared skill cannot fix
 * that (a published `.skill` must stand alone), so the text is generated
 * into each SKILL.md instead:
 *
 * ```markdown
 * <!-- fleet:setup -->
 * (generated — do not edit between the markers)
 * <!-- /fleet:setup -->
 * ```
 *
 * Sections (a SKILL.md carries only the markers it wants):
 * - `setup` — hosted claude.ai connector (when `mint.yaml` has a `slug`),
 *   Claude Desktop `.mcpb`, `.mcp.json` npx snippet with the required env, the
 *   env table from `manifest.json`'s `user_config`, and — for a
 *   `@fetchproxy/server` repo — the ContextMint Bridge install and 8-digit
 *   pairing. A repo that fetches directly and only falls back to the bridge
 *   when the site walls it (no login) sets
 *   `package.json#mcpUtils.skillSections.bridge: "fallback"`, so the text does
 *   not tell users to sign in or claim every call rides their tab.
 * - `confirm` — the confirm-write flow, built from `CONFIRM_FLOW_SENTENCE` and
 *   `CONFIRM_INJECTION_RULE`, the strings the gate itself puts in tool
 *   descriptions, so docs and code cannot disagree.
 * - `untrusted` — `UNTRUSTED_CONTENT_NOTE`, likewise.
 * - `context-groups` — generated from the `_meta.mint` hints on the served
 *   `tools/list` (read off the built bundle, or a `--tools` JSON file):
 *   membership, the canonical read per intent, the intents with only
 *   non-canonical tools ("no canonical read"), and the intents nothing answers.
 *   Service-specific nuance belongs in prose AFTER the closing marker.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { CONFIRM_FLOW_SENTENCE, CONFIRM_INJECTION_RULE } from '../server/confirm-write.js';
import { UNTRUSTED_CONTENT_NOTE } from '../response/untrusted.js';
import { MINT_READ_INTENTS, type MintIntent } from '../mint/index.js';
import { stdioHandshake, type ListedTool } from '../test/stdio.js';

/** Every section the generator knows, in the order a SKILL.md usually carries them. */
export const SKILL_SECTION_NAMES = ['setup', 'confirm', 'untrusted', 'context-groups'] as const;
/** One section name. */
export type SkillSectionName = (typeof SKILL_SECTION_NAMES)[number];

/** One environment variable a server reads, from `manifest.json`. */
export interface SkillEnvVar {
  name: string;
  required: boolean;
  description?: string;
}

/**
 * How a bridged repo uses the ContextMint Bridge: `signed-in` (the default —
 * every call rides the user's signed-in tab) or `fallback` (direct fetch
 * first; the bridge only when the site walls it, and no login is needed).
 */
export type SkillBridgeMode = 'signed-in' | 'fallback';

const BRIDGE_MODES: readonly SkillBridgeMode[] = ['signed-in', 'fallback'];

/** The repo facts the sections are templated from. */
export interface SkillContext {
  /** `package.json#name` — what `npx -y` runs. */
  packageName: string;
  /** Human name: `manifest.json#display_name`, else `mint.yaml#name`, else the server key. */
  displayName: string;
  /** The `.mcp.json` server key: the package name without scope and `-mcp`. */
  serverKey: string;
  /** `https://github.com/<owner>/<repo>`, from `package.json#repository`. */
  repoUrl?: string;
  /** `mint.yaml#slug`: present means hostable on mcp-host. */
  slug?: string;
  /** Depends on `@fetchproxy/server` (browser-bridged). */
  bridge: boolean;
  /** How the bridge is used, from `package.json#mcpUtils.skillSections.bridge`; absent means `signed-in`. */
  bridgeMode?: SkillBridgeMode;
  /** Env vars wired to `user_config` in `manifest.json`. */
  env: SkillEnvVar[];
  /** The served tools, for `context-groups`. */
  tools?: ListedTool[];
}

const BEGIN = /<!-- fleet:([a-z-]+) -->/g;

/** One marker pair found in a SKILL.md. */
export interface FoundSkillSection {
  name: SkillSectionName;
  /** Index just after the opening marker. */
  start: number;
  /** Index of the closing marker. */
  end: number;
  /** The text between the markers. */
  body: string;
}

function isSectionName(name: string): name is SkillSectionName {
  return (SKILL_SECTION_NAMES as readonly string[]).includes(name);
}

/** Find every `<!-- fleet:NAME -->` … `<!-- /fleet:NAME -->` pair. Throws on a malformed or unknown marker. */
export function findSkillSections(text: string): FoundSkillSection[] {
  const found: FoundSkillSection[] = [];
  const seen = new Set<string>();
  let consumedTo = 0;
  for (const m of text.matchAll(BEGIN)) {
    const name = m[1]!;
    if (m.index < consumedTo) throw new Error(`section "${name}" opens inside another section`);
    if (!isSectionName(name)) throw new Error(`unknown section "${name}" (known: ${SKILL_SECTION_NAMES.join(', ')})`);
    if (seen.has(name)) throw new Error(`section "${name}" appears more than once`);
    seen.add(name);
    const start = m.index + m[0].length;
    const close = `<!-- /fleet:${name} -->`;
    const end = text.indexOf(close, start);
    if (end < 0) throw new Error(`section "${name}" has no closing ${close}`);
    found.push({ name, start, end, body: text.slice(start, end) });
    consumedTo = end + close.length;
  }
  const closers = [...text.matchAll(/<!-- \/fleet:([a-z-]+) -->/g)];
  if (closers.length !== found.length) {
    const stray = closers.find((c) => !found.some((f) => f.end === c.index));
    throw new Error(`<!-- /fleet:${stray?.[1] ?? '?'} --> without an opening marker`);
  }
  return found;
}

const INTENT_LABEL: Record<MintIntent, string> = {
  'whats-new': "what's new",
  'whats-due': "what's due",
  'whats-on': "what's on",
  'whats-status': "what's on now",
  lookup: 'lookup',
  'turn-on-off': 'turn-on-off',
  send: 'send',
  change: 'change',
  other: 'other',
};

function code(s: string): string {
  return `\`${s}\``;
}

/**
 * The bridge install line. The Chrome Web Store and App Store listings are not
 * public yet (the same fact `@fetchproxy/cli`'s SETUP.md states), so the
 * releases page is the install path until they are.
 */
const BRIDGE_INSTALL =
  '- **Install:** the Chrome Web Store and App Store listings (both as ContextMint Bridge) are not public yet.'
  + ' Until they are, install a build from'
  + ' [nullnet-app/contextmint-bridge releases](https://github.com/nullnet-app/contextmint-bridge/releases):'
  + ' for Chrome, verify the zip with `shasum -a 256 -c contextmint-bridge-chrome-<version>.zip.sha256` and load it'
  + ' unpacked (`chrome://extensions` → Developer mode → Load unpacked); for Safari, follow the bridge repo\'s README.';

function renderSetup(ctx: SkillContext): string {
  const out: string[] = ['## Setup', ''];
  const fallback = ctx.bridgeMode === 'fallback';
  if (ctx.slug) {
    out.push(
      '### Hosted (claude.ai connector)',
      '',
      `Add ${code(`https://mcp.nullnet.app/c/<account>/${ctx.slug}/mcp`)} as a custom connector in claude.ai`
        + ' (Settings → Connectors), with your mcp-host account name for `<account>`. Nothing runs on your machine'
        + (!ctx.bridge
          ? '.'
          : fallback
            ? `, but your browser may be needed: when ${ctx.displayName} walls the hosted server's direct requests, it falls back to a ${ctx.displayName} tab in your browser, so the ContextMint Bridge steps below still apply.`
            : `, but your browser does: the hosted server reaches ${ctx.displayName} through your signed-in tab, so the ContextMint Bridge steps below still apply.`),
      '',
    );
  }
  out.push('### Local (Claude Code, Claude Desktop, any MCP client)', '');
  if (ctx.repoUrl) {
    out.push(`Claude Desktop: install the \`.mcpb\` from the [releases](${ctx.repoUrl}/releases).`, '');
  }
  const required = ctx.env.filter((e) => e.required);
  const envBlock = required.length
    ? `,\n      "env": {\n${required.map((e) => `        "${e.name}": "…"`).join(',\n')}\n      }`
    : '';
  out.push(
    'Anywhere else, add it to `.mcp.json` in your project (or `~/.claude.json`):',
    '',
    '```json',
    '{',
    '  "mcpServers": {',
    `    "${ctx.serverKey}": {`,
    '      "command": "npx",',
    `      "args": ["-y", "${ctx.packageName}"]${envBlock}`,
    '    }',
    '  }',
    '}',
    '```',
    '',
  );
  if (ctx.env.length) {
    out.push('| Variable | Required | What |', '| --- | --- | --- |');
    for (const e of ctx.env) out.push(`| ${code(e.name)} | ${e.required ? 'yes' : 'no'} | ${(e.description ?? '').replace(/\|/g, '\\|')} |`);
    out.push('');
  } else {
    out.push('No environment variables are required.', '');
  }
  if (ctx.bridge) {
    out.push(
      '### Browser bridge (ContextMint Bridge)',
      '',
      fallback
        ? `${ctx.displayName} is fetched directly first. Only when the site walls that request (a bot challenge) does`
          + ` the call go through a ${ctx.displayName} tab in your own browser, which needs the **ContextMint Bridge**`
          + ' extension (the renamed fetchproxy extension, same maintainer). No sign-in is needed.'
        : `${ctx.displayName} is reached through your own signed-in browser tab, so it needs the **ContextMint Bridge`
          + '** extension (the renamed fetchproxy extension, same maintainer):',
      '',
      BRIDGE_INSTALL,
      fallback
        ? `- **Open** a ${ctx.displayName} tab in that browser when the bridge is needed; a normal page view is enough.`
        : `- **Sign in** to ${ctx.displayName} in that browser and leave a tab open.`,
      '- **Pair once:** the first call prints an 8-digit pair code (`NNNN-NNNN`); check it matches the extension popup'
        + ' and approve. The approval persists.',
      '- **Two browsers with the extension?** The other one prints a fresh pair code on every call while the call'
        + ' still succeeds. Do not approve those codes.',
      '',
    );
  }
  return out.join('\n').trimEnd();
}

function renderConfirm(): string {
  return [
    '## Confirming writes',
    '',
    `Every tool that changes something is confirmation-gated. ${CONFIRM_FLOW_SENTENCE}`,
    '',
    '- **Prompt first:** a client that can show a form (MCP elicitation) gets a confirmation prompt, and the write'
      + ' runs only if the user accepts it.',
    '- **Otherwise, a preview and a token:** the first call changes nothing and returns a preview plus a'
      + ' `confirmToken`. Show the preview to the user; only after they approve, call again with the same arguments'
      + ' plus `confirmToken`. The token is single-use, bound to those exact arguments, and expires'
      + ' (`MCP_CONFIRM_TTL_SECONDS`, default 600).',
    `- ${CONFIRM_INJECTION_RULE}`,
    '- Operator settings: `MCP_CONFIRM_MODE` (`ask-user`, the default; `auto` lets the model use the token after'
      + ' reviewing the preview; `refuse` disables the token fallback) and `MCP_CONFIRM_ELICITATION=off` for a client'
      + ' that advertises prompts but never shows them. The full contract is'
      + ' [CONFIRM-TOKEN.md](https://github.com/chrischall/mcp-utils/blob/main/docs/CONFIRM-TOKEN.md).',
  ].join('\n');
}

function renderUntrusted(): string {
  return [
    '## Untrusted content',
    '',
    `Results that carry third-party text say so up front. ${UNTRUSTED_CONTENT_NOTE}`,
  ].join('\n');
}

interface ToolMint {
  name: string;
  domain: string;
  intent: MintIntent;
  canonical: boolean;
}

function mintOf(tool: ListedTool): ToolMint | undefined {
  const mint = tool._meta?.mint as { domain?: unknown; intent?: unknown; canonical?: unknown } | undefined;
  if (!mint || typeof mint.domain !== 'string' || typeof mint.intent !== 'string') return undefined;
  return { name: tool.name, domain: mint.domain, intent: mint.intent as MintIntent, canonical: mint.canonical === true };
}

function renderContextGroups(ctx: SkillContext): string {
  if (!ctx.tools) throw new Error('the context-groups section needs the served tools (build the bundle, or pass --tools)');
  const hinted = ctx.tools.map(mintOf).filter((m): m is ToolMint => m !== undefined);
  const out = ['## In context groups', ''];
  if (hinted.length === 0) {
    out.push(`${ctx.displayName} is not a member of any context group: no tool carries a \`_meta.mint\` hint.`);
    return out.join('\n');
  }
  const domains = [...new Set(hinted.map((h) => h.domain))];
  const unhinted = ctx.tools.filter((t) => !mintOf(t)).map((t) => code(t.name));
  out.push(
    `${ctx.displayName} is a member of the ${domains.map((d) => `**${d}**`).join(' and ')} group`
      + `${domains.length > 1 ? 's' : ''} (mcp-host context groups): ${hinted.length} of ${ctx.tools.length} tools carry`
      + ' `_meta.mint`'
      + (unhinted.length ? `; ${unhinted.join(', ')} ${unhinted.length === 1 ? 'carries' : 'carry'} none.` : '.'),
    '',
  );
  const canonical = hinted.filter((h) => h.canonical);
  for (const c of canonical) {
    out.push(`- **Canonical read:** ${code(c.name)} answers **${INTENT_LABEL[c.intent]}**${domains.length > 1 ? ` for **${c.domain}**` : ''}.`);
  }
  const uncovered = MINT_READ_INTENTS.filter((i) => !canonical.some((c) => c.intent === i));
  const servedLoosely = uncovered.filter((i) => hinted.some((h) => h.intent === i));
  // No status read is not a gap worth a line: most MCPs control nothing that can be on or off.
  const missing = uncovered.filter((i) => !servedLoosely.includes(i) && i !== 'whats-status');
  const labels = (is: readonly MintIntent[]) => is.map((i) => `**${INTENT_LABEL[i]}**`).join(' or ');
  if (servedLoosely.length) {
    out.push(`- No canonical read for ${labels(servedLoosely)}: the tools listed under it below answer it, but none is the group's default.`);
  }
  if (missing.length) {
    out.push(`- Nothing here answers ${labels(missing)}.`);
  }
  const others = new Map<MintIntent, string[]>();
  for (const h of hinted.filter((x) => !x.canonical)) others.set(h.intent, [...(others.get(h.intent) ?? []), code(h.name)]);
  if (others.size) {
    out.push('- Every other hinted tool, by intent:');
    for (const [intent, names] of others) out.push(`  - **${INTENT_LABEL[intent]}:** ${names.join(', ')}`);
  }
  if (ctx.bridge && ctx.bridgeMode === 'fallback') {
    out.push(
      `- **Browser bridge as a fallback:** calls go direct; only when ${ctx.displayName} walls them do they ride a`
        + ' browser tab through the ContextMint Bridge, and then a closed browser (or an unconnected extension) makes'
        + ` the group answer that ${ctx.displayName} needs your browser open, rather than an empty list.`,
    );
  } else if (ctx.bridge) {
    out.push(
      '- **Browser-bridged:** every call rides your signed-in tab through the ContextMint Bridge, so when the browser'
        + ` is closed (or the extension is not connected) the group answers that ${ctx.displayName} needs your browser`
        + ' open, rather than an empty list.',
    );
  }
  return out.join('\n');
}

/** Render one section's body (without the markers). */
export function renderSkillSection(name: SkillSectionName, ctx: SkillContext): string {
  switch (name) {
    case 'setup':
      return renderSetup(ctx);
    case 'confirm':
      return renderConfirm();
    case 'untrusted':
      return renderUntrusted();
    case 'context-groups':
      return renderContextGroups(ctx);
  }
}

/** Replace the body of every marker pair in `text` with its generated section. */
export function applySkillSections(text: string, ctx: SkillContext): string {
  let out = '';
  let at = 0;
  for (const s of findSkillSections(text)) {
    out += `${text.slice(at, s.start)}\n${renderSkillSection(s.name, ctx)}\n`;
    at = s.end;
  }
  return out + text.slice(at);
}

function readJson(path: string): Record<string, unknown> | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) : undefined;
}

function githubUrl(repository: unknown): string | undefined {
  const url = typeof repository === 'string' ? repository : (repository as { url?: unknown } | undefined)?.url;
  if (typeof url !== 'string') return undefined;
  const m = url.match(/github\.com[/:]([^/]+)\/([^/#]+?)(?:\.git)?(?:#.*)?$/);
  return m ? `https://github.com/${m[1]}/${m[2]}` : undefined;
}

function yamlScalar(text: string, key: string): string | undefined {
  const m = text.match(new RegExp(`^${key}:[ \\t]*['"]?([^'"\\n#]+?)['"]?[ \\t]*(?:#.*)?$`, 'm'));
  return m?.[1];
}

/** Read the {@link SkillContext} (without tools) from a repo's `package.json`, `manifest.json` and `mint.yaml`. */
export function loadSkillContext(root: string): SkillContext {
  const pkg = readJson(join(root, 'package.json'));
  if (!pkg || typeof pkg.name !== 'string') throw new Error(`no package.json with a name in ${root}`);
  const manifest = readJson(join(root, 'manifest.json'));
  const mintText = existsSync(join(root, 'mint.yaml')) ? readFileSync(join(root, 'mint.yaml'), 'utf8') : '';
  const serverKey = pkg.name.replace(/^@[^/]+\//, '').replace(/-mcp$/, '');
  const deps = { ...(pkg.dependencies as object | undefined), ...(pkg.peerDependencies as object | undefined) };

  const env: SkillEnvVar[] = [];
  const mcpEnv = ((manifest?.server as { mcp_config?: { env?: Record<string, unknown> } } | undefined)?.mcp_config?.env) ?? {};
  const userConfig = (manifest?.user_config ?? {}) as Record<string, { description?: unknown; required?: unknown }>;
  for (const [name, value] of Object.entries(mcpEnv)) {
    const key = typeof value === 'string' ? value.match(/^\$\{user_config\.([^}]+)\}$/)?.[1] : undefined;
    const cfg = key ? userConfig[key] : undefined;
    if (!cfg) continue; // a fixed value, not something the user sets
    env.push({
      name,
      required: cfg.required === true,
      ...(typeof cfg.description === 'string' ? { description: cfg.description } : {}),
    });
  }

  const displayName =
    (typeof manifest?.display_name === 'string' ? manifest.display_name : undefined)
    ?? yamlScalar(mintText, 'name')
    ?? serverKey;
  const repoUrl = githubUrl(pkg.repository);
  const slug = yamlScalar(mintText, 'slug');
  const rawMode = ((pkg.mcpUtils as { skillSections?: { bridge?: unknown } } | undefined)?.skillSections)?.bridge;
  if (rawMode !== undefined && !BRIDGE_MODES.includes(rawMode as SkillBridgeMode)) {
    throw new Error(`package.json mcpUtils.skillSections.bridge is ${JSON.stringify(rawMode)}; expected one of ${BRIDGE_MODES.join(', ')}`);
  }
  return {
    packageName: pkg.name,
    displayName,
    serverKey,
    ...(repoUrl ? { repoUrl } : {}),
    ...(slug ? { slug } : {}),
    bridge: '@fetchproxy/server' in deps,
    ...(rawMode !== undefined ? { bridgeMode: rawMode as SkillBridgeMode } : {}),
    env,
  };
}

/** Every `skills/<name>/SKILL.md` under `root`. */
export function listSkillFiles(root: string): string[] {
  const dir = join(root, 'skills');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'SKILL.md')))
    .map((d) => join(dir, d.name, 'SKILL.md'))
    .sort();
}

/** The CLI usage text. */
export const SKILL_SECTIONS_USAGE = [
  'usage: mcp-utils-skill-sections (--write | --check | --print <section>) [options]',
  `  sections: ${SKILL_SECTION_NAMES.join(', ')}`,
  '  --root <dir>       repo root (default: cwd)',
  '  --bundle <file>    built server to read tools/list from (default dist/bundle.js)',
  '  --tools <file>     read tools/list JSON from a file instead of booting the bundle',
].join('\n');

/** Seams for {@link runSkillSections}. */
export interface RunSkillSectionsOptions {
  cwd?: string;
  /** Diagnostics (default `console.error`). */
  log?: (line: string) => void;
  /** `--print` output (default `process.stdout.write`). */
  out?: (text: string) => void;
}

/**
 * The `mcp-utils-skill-sections` CLI. Exit codes: 0 ok (or in sync), 1 out of
 * date / generation failure, 2 usage error.
 */
export async function runSkillSections(argv: readonly string[], options: RunSkillSectionsOptions = {}): Promise<number> {
  const log = options.log ?? ((l: string) => console.error(l));
  const out = options.out ?? ((s: string) => void process.stdout.write(s));
  let mode: 'write' | 'check' | 'print' | undefined;
  let printName: string | undefined;
  let root = options.cwd ?? process.cwd();
  let bundle = 'dist/bundle.js';
  let toolsFile: string | undefined;
  const usage = (msg: string) => {
    log(`mcp-utils-skill-sections: ${msg}`);
    log(SKILL_SECTIONS_USAGE);
    return 2;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    try {
      if (a === '--write' || a === '--check') mode = a === '--write' ? 'write' : 'check';
      else if (a === '--print') {
        mode = 'print';
        printName = next();
      } else if (a === '--root') root = resolve(root, next());
      else if (a === '--bundle') bundle = next();
      else if (a === '--tools') toolsFile = next();
      else return usage(`unknown option ${a}`);
    } catch (e) {
      return usage((e as Error).message);
    }
  }
  if (!mode) return usage('pass --write, --check or --print <section>');
  if (mode === 'print' && !isSectionName(printName!)) return usage(`unknown section "${printName}"`);

  let ctx: SkillContext;
  try {
    ctx = loadSkillContext(root);
  } catch (e) {
    log(`mcp-utils-skill-sections: ${(e as Error).message}`);
    return 1;
  }
  const loadTools = async (): Promise<ListedTool[]> => {
    if (toolsFile) {
      const raw = JSON.parse(readFileSync(resolve(root, toolsFile), 'utf8')) as ListedTool[] | { tools: ListedTool[] };
      return Array.isArray(raw) ? raw : raw.tools;
    }
    const entry = resolve(root, bundle);
    if (!existsSync(entry)) throw new Error(`${relative(root, entry)} does not exist — run npm run build first (or pass --tools)`);
    return (await stdioHandshake(entry, { cwd: root })).tools;
  };

  try {
    if (mode === 'print') {
      const name = printName as SkillSectionName;
      if (name === 'context-groups') ctx.tools = await loadTools();
      out(`<!-- fleet:${name} -->\n${renderSkillSection(name, ctx)}\n<!-- /fleet:${name} -->\n`);
      return 0;
    }
    let stale = 0;
    for (const file of listSkillFiles(root)) {
      const rel = relative(root, file).split('\\').join('/');
      const text = readFileSync(file, 'utf8');
      const sections = findSkillSections(text);
      if (sections.length === 0) continue;
      if (!ctx.tools && sections.some((s) => s.name === 'context-groups')) ctx.tools = await loadTools();
      const next = applySkillSections(text, ctx);
      if (next === text) continue;
      if (mode === 'write') {
        writeFileSync(file, next);
        log(`updated ${rel}`);
      } else {
        const after = findSkillSections(next);
        for (const s of sections) {
          if (after.find((x) => x.name === s.name)?.body !== s.body) log(`${rel}: section "${s.name}" is out of date`);
        }
        stale++;
      }
    }
    if (stale) {
      log('run: npx mcp-utils-skill-sections --write');
      return 1;
    }
    return 0;
  } catch (e) {
    log(`mcp-utils-skill-sections: ${(e as Error).message}`);
    return 1;
  }
}
