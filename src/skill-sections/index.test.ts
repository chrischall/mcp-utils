import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIRM_FLOW_SENTENCE, CONFIRM_INJECTION_RULE } from '../server/confirm-write.js';
import { UNTRUSTED_CONTENT_NOTE } from '../response/untrusted.js';
import {
  SKILL_SECTION_NAMES,
  applySkillSections,
  findSkillSections,
  loadSkillContext,
  renderSkillSection,
  runSkillSections,
  type SkillContext,
} from './index.js';

const BOOT_FIXTURE = join(import.meta.dirname, '..', 'test', 'boot-fixture.mjs');

const ctx: SkillContext = {
  packageName: '@chrischall/acme-mcp',
  displayName: 'Acme',
  serverKey: 'acme',
  repoUrl: 'https://github.com/chrischall/acme-mcp',
  slug: 'acme',
  bridge: false,
  env: [
    { name: 'ACME_TOKEN', required: true, description: 'Your Acme API token.' },
    { name: 'ACME_DEBUG', required: false, description: 'Log requests to stderr.' },
  ],
};

describe('findSkillSections', () => {
  it('finds each marker pair with its body', () => {
    const text = 'a\n<!-- fleet:setup -->\nold\n<!-- /fleet:setup -->\nb\n<!-- fleet:untrusted -->\n<!-- /fleet:untrusted -->\n';
    expect(findSkillSections(text).map((s) => [s.name, s.body])).toEqual([
      ['setup', '\nold\n'],
      ['untrusted', '\n'],
    ]);
  });

  it('rejects an unknown name, an unclosed or stray end marker, and a duplicate', () => {
    expect(() => findSkillSections('<!-- fleet:nope -->\n<!-- /fleet:nope -->')).toThrow(/unknown section "nope"/);
    expect(() => findSkillSections('<!-- fleet:setup -->\n')).toThrow(/no closing <!-- \/fleet:setup -->/);
    expect(() => findSkillSections('<!-- /fleet:setup -->')).toThrow(/without an opening/);
    expect(() =>
      findSkillSections('<!-- fleet:setup -->\n<!-- /fleet:setup -->\n<!-- fleet:setup -->\n<!-- /fleet:setup -->'),
    ).toThrow(/more than once/);
  });
});

describe('renderSkillSection', () => {
  it('setup: hosted connector URL, npx .mcp.json with the required env, the env table and releases', () => {
    const out = renderSkillSection('setup', ctx);
    expect(out).toMatch(/^## Setup\n/);
    expect(out).toContain('https://mcp.nullnet.app/c/<account>/acme/mcp');
    expect(out).toContain('"args": ["-y", "@chrischall/acme-mcp"]');
    expect(out).toContain('"ACME_TOKEN": "…"');
    expect(out).not.toContain('"ACME_DEBUG"');
    expect(out).toContain('| `ACME_DEBUG` | no | Log requests to stderr. |');
    expect(out).toContain('https://github.com/chrischall/acme-mcp/releases');
    expect(out).not.toContain('ContextMint Bridge');
  });

  it('setup: no hosted part without a mint.yaml slug; a bridge part with the 8-digit pair code', () => {
    const out = renderSkillSection('setup', { ...ctx, slug: undefined, bridge: true, env: [] });
    expect(out).not.toContain('mcp.nullnet.app');
    expect(out).toContain('ContextMint Bridge');
    expect(out).toContain('nullnet-app/contextmint-bridge/releases');
    expect(out).toMatch(/8-digit/);
    expect(out).not.toMatch(/6-digit/);
    expect(out).toContain('No environment variables are required.');
  });

  it('setup: never claims the store listings are public (they are not yet)', () => {
    const out = renderSkillSection('setup', { ...ctx, bridge: true });
    expect(out).not.toMatch(/from the Chrome Web Store/);
    expect(out).toMatch(/Chrome Web Store and App Store listings[^.]*not public yet/);
    expect(out).toContain('https://github.com/nullnet-app/contextmint-bridge/releases');
  });

  it('setup: a fallback bridge (direct first, no login) says so instead of "sign in"', () => {
    const out = renderSkillSection('setup', { ...ctx, bridge: true, bridgeMode: 'fallback' });
    expect(out).not.toMatch(/Sign in/i);
    expect(out).not.toMatch(/signed-in tab/);
    expect(out).toMatch(/No sign-in is needed/);
    expect(out).toMatch(/directly first/);
    expect(out).toContain('ContextMint Bridge');
  });

  it('context-groups: a fallback bridge does not say every call rides the tab', () => {
    const out = renderSkillSection('context-groups', {
      ...ctx,
      bridge: true,
      bridgeMode: 'fallback',
      tools: [{ name: 'acme_list', _meta: { mint: { domain: 'home', intent: 'whats-new', canonical: true } } }],
    });
    expect(out).not.toMatch(/every call rides/);
    expect(out).toMatch(/only when Acme walls/);
  });

  it('context-groups: an intent served only by non-canonical tools has no canonical read, not "nothing answers"', () => {
    const out = renderSkillSection('context-groups', {
      ...ctx,
      tools: [
        { name: 'acme_new', _meta: { mint: { domain: 'events', intent: 'whats-new', canonical: true } } },
        { name: 'acme_events', _meta: { mint: { domain: 'events', intent: 'whats-on' } } },
      ],
    });
    expect(out).toContain("No canonical read for **what's on**");
    expect(out).toContain("Nothing here answers **what's due**.");
    expect(out).not.toMatch(/Nothing here answers[^\n]*what's on/);
  });

  it("context-groups: a whats-status read answers what's on now, and its absence is not reported", () => {
    const render = (mint: Record<string, unknown>) =>
      renderSkillSection('context-groups', { ...ctx, tools: [{ name: 'acme_status', _meta: { mint: { domain: 'home', ...mint } } }] });
    expect(render({ intent: 'whats-status', canonical: true })).toContain("`acme_status` answers **what's on now**.");
    expect(render({ intent: 'whats-status' })).toContain("No canonical read for **what's on now**");
    // Most MCPs control nothing that can be on or off, so a missing status read is no gap.
    expect(render({ intent: 'lookup' })).toContain("- Nothing here answers **what's new** or **what's due** or **what's on**.\n");
  });

  it('confirm and untrusted are built from the same constants the code uses', () => {
    const confirm = renderSkillSection('confirm', ctx);
    expect(confirm).toContain(CONFIRM_FLOW_SENTENCE);
    expect(confirm).toContain(CONFIRM_INJECTION_RULE);
    expect(confirm).toContain('MCP_CONFIRM_MODE');
    expect(renderSkillSection('untrusted', ctx)).toContain(UNTRUSTED_CONTENT_NOTE);
  });

  it('context-groups: domain membership, canonical reads, the intents nobody answers', () => {
    const out = renderSkillSection('context-groups', {
      ...ctx,
      bridge: true,
      tools: [
        { name: 'acme_healthcheck' },
        { name: 'acme_list_new', _meta: { mint: { domain: 'home', intent: 'whats-new', canonical: true } } },
        { name: 'acme_get', _meta: { mint: { domain: 'home', intent: 'lookup' } } },
        { name: 'acme_set', _meta: { mint: { domain: 'home', intent: 'change' } } },
      ],
    });
    expect(out).toMatch(/^## In context groups\n/);
    expect(out).toContain('member of the **home** group');
    expect(out).toContain('3 of 4 tools');
    expect(out).toContain('`acme_healthcheck`');
    expect(out).toContain('`acme_list_new` answers **what\'s new**');
    expect(out).toContain("Nothing here answers **what's due** or **what's on**");
    expect(out).not.toContain('No canonical read');
    expect(out).toContain('**lookup:** `acme_get`');
    expect(out).toContain('needs your browser open');
  });

  it('context-groups: says so when no tool carries a hint, and needs tools', () => {
    expect(renderSkillSection('context-groups', { ...ctx, tools: [{ name: 'acme_x' }] })).toMatch(/not a member of any context group/);
    expect(() => renderSkillSection('context-groups', ctx)).toThrow(/tools/);
  });
});

describe('applySkillSections', () => {
  it('replaces each body and is idempotent', () => {
    const text = '# Acme\n\n<!-- fleet:untrusted -->\nstale\n<!-- /fleet:untrusted -->\n\n## Tools\n';
    const once = applySkillSections(text, ctx);
    expect(once).toContain(UNTRUSTED_CONTENT_NOTE);
    expect(once).not.toContain('stale');
    expect(once.startsWith('# Acme\n\n<!-- fleet:untrusted -->\n')).toBe(true);
    expect(once.endsWith('<!-- /fleet:untrusted -->\n\n## Tools\n')).toBe(true);
    expect(applySkillSections(once, ctx)).toBe(once);
  });
});

describe('loadSkillContext + runSkillSections', () => {
  let dir: string;
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  beforeEach(() => {
    lines.length = 0;
    dir = mkdtempSync(join(tmpdir(), 'mcpu-skills-'));
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'acme-mcp',
        repository: { url: 'git+https://github.com/chrischall/acme-mcp.git' },
        dependencies: { '@fetchproxy/server': '^3.0.0' },
      }),
    );
    writeFileSync(
      join(dir, 'manifest.json'),
      JSON.stringify({
        display_name: 'Acme',
        server: { mcp_config: { env: { ACME_TOKEN: '${user_config.acme_token}', FIXED: 'x' } } },
        user_config: { acme_token: { type: 'string', description: 'Your token.', required: true, sensitive: true } },
      }),
    );
    writeFileSync(join(dir, 'mint.yaml'), 'version: 1\nname: Acme\nslug: acme-home\nsummary: >-\n  x\n');
    mkdirSync(join(dir, 'skills', 'acme'), { recursive: true });
    writeFileSync(join(dir, 'skills', 'acme', 'SKILL.md'), '# Acme\n\n<!-- fleet:setup -->\n<!-- /fleet:setup -->\n');
    mkdirSync(join(dir, 'skills', 'plain'), { recursive: true });
    writeFileSync(join(dir, 'skills', 'plain', 'SKILL.md'), '# no markers\n');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads package.json, manifest.json and mint.yaml', () => {
    expect(loadSkillContext(dir)).toEqual({
      packageName: 'acme-mcp',
      displayName: 'Acme',
      serverKey: 'acme',
      repoUrl: 'https://github.com/chrischall/acme-mcp',
      slug: 'acme-home',
      bridge: true,
      env: [{ name: 'ACME_TOKEN', required: true, description: 'Your token.' }],
    });
  });

  it('reads the bridge mode from package.json#mcpUtils.skillSections.bridge, and rejects an unknown one', () => {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, mcpUtils: { skillSections: { bridge: 'fallback' } } }));
    expect(loadSkillContext(dir).bridgeMode).toBe('fallback');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, mcpUtils: { skillSections: { bridge: 'sometimes' } } }));
    expect(() => loadSkillContext(dir)).toThrow(/bridge.*"sometimes"/);
  });

  it('--check fails on a stale file, --write fixes it, then --check passes', async () => {
    expect(await runSkillSections(['--check'], { cwd: dir, log })).toBe(1);
    expect(lines.join('\n')).toMatch(/skills\/acme\/SKILL\.md: section "setup" is out of date/);
    expect(await runSkillSections(['--write'], { cwd: dir, log })).toBe(0);
    expect(readFileSync(join(dir, 'skills', 'acme', 'SKILL.md'), 'utf8')).toContain('mcp.nullnet.app/c/<account>/acme-home/mcp');
    expect(readFileSync(join(dir, 'skills', 'plain', 'SKILL.md'), 'utf8')).toBe('# no markers\n');
    expect(await runSkillSections(['--check'], { cwd: dir, log })).toBe(0);
  });

  it('--print renders one section; usage errors exit 2', async () => {
    const out: string[] = [];
    expect(await runSkillSections(['--print', 'untrusted'], { cwd: dir, log, out: (s) => out.push(s) })).toBe(0);
    expect(out.join('')).toContain('<!-- fleet:untrusted -->');
    expect(await runSkillSections([], { cwd: dir, log })).toBe(2);
    expect(await runSkillSections(['--print', 'nope'], { cwd: dir, log })).toBe(2);
  });

  it('context-groups reads tools/list off the built bundle', async () => {
    writeFileSync(join(dir, 'skills', 'acme', 'SKILL.md'), '<!-- fleet:context-groups -->\n<!-- /fleet:context-groups -->\n');
    expect(
      await runSkillSections(['--write', '--bundle', BOOT_FIXTURE], { cwd: dir, log }),
    ).toBe(0);
    expect(readFileSync(join(dir, 'skills', 'acme', 'SKILL.md'), 'utf8')).toMatch(/## In context groups/);
  });

  it('context-groups reads a --tools JSON file, and names the build when the bundle is missing', async () => {
    writeFileSync(join(dir, 'skills', 'acme', 'SKILL.md'), '<!-- fleet:context-groups -->\n<!-- /fleet:context-groups -->\n');
    writeFileSync(
      join(dir, 'tools.json'),
      JSON.stringify({ tools: [{ name: 'acme_new', _meta: { mint: { domain: 'work', intent: 'whats-new', canonical: true } } }] }),
    );
    expect(await runSkillSections(['--write', '--tools', 'tools.json'], { cwd: dir, log })).toBe(0);
    expect(readFileSync(join(dir, 'skills', 'acme', 'SKILL.md'), 'utf8')).toContain('**work** group');
    expect(await runSkillSections(['--check'], { cwd: dir, log })).toBe(1);
    expect(lines.join('\n')).toMatch(/npm run build/);
  });

  it('lists every section name', () => {
    expect(SKILL_SECTION_NAMES).toEqual(['setup', 'confirm', 'untrusted', 'context-groups']);
  });
});
