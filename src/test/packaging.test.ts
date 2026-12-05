import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkPackaging, checkManifestRoster, checkReleaseFiles, checkManifestSchema, MCPB_MANIFEST_KEYS } from './index.js';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) if (r.startsWith(tmpdir())) rmSync(r, { recursive: true, force: true });
});

type Files = Record<string, unknown>;

/** A healthy fleet repo, with `overrides` replacing (or, with `undefined`, removing) files. */
function repo(overrides: Files = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'mcp-utils-pkg-'));
  roots.push(root);
  const files: Files = {
    'package.json': {
      name: '@chrischall/demo-mcp',
      version: '1.2.3',
      repository: { url: 'git+https://github.com/chrischall/demo-mcp.git' },
      publishConfig: { access: 'public' },
      files: ['dist', 'skills', 'mint.yaml'],
      bin: { 'demo-mcp': 'dist/index.js' },
    },
    'skills/demo/SKILL.md': '# demo',
    'mint.yaml': 'slug: demo\n',
    '.mcp.json': { mcpServers: { demo: { command: 'npx', args: ['-y', '@chrischall/demo-mcp'] } } },
    '.claude-plugin/plugin.json': { version: '1.2.3', mcpServers: './.mcp.json', skills: './skills/' },
    '.claude-plugin/marketplace.json': { metadata: { version: '1.2.3' }, plugins: [{ version: '1.2.3' }] },
    'server.json': {
      $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
      description: 'short',
      version: '1.2.3',
      packages: [{ identifier: '@chrischall/demo-mcp', version: '1.2.3' }],
    },
    'manifest.json': {
      $schema: 'https://raw.githubusercontent.com/anthropics/dxt/main/dist/mcpb-manifest.schema.json',
      manifest_version: '0.3',
      name: 'demo-mcp',
      version: '1.2.3',
      tools: [
        { name: 'demo_list', description: 'List.' },
        { name: 'demo_healthcheck', description: 'Health.' },
      ],
      compatibility: { runtimes: { node: '>=22.5.0' } },
    },
    'release-please-config.json': {
      packages: {
        '.': {
          'package-name': '@chrischall/demo-mcp',
          'initial-version': '0.1.0',
          'extra-files': [
            'src/version.ts',
            { type: 'json', path: 'manifest.json', jsonpath: '$.version' },
            { type: 'json', path: 'server.json', jsonpath: '$.version' },
            { type: 'json', path: 'server.json', jsonpath: '$.packages[*].version' },
            { type: 'json', path: '.claude-plugin/plugin.json', jsonpath: '$.version' },
            { type: 'json', path: '.claude-plugin/marketplace.json', jsonpath: '$.metadata.version' },
            { type: 'json', path: '.claude-plugin/marketplace.json', jsonpath: '$.plugins[*].version' },
          ],
        },
      },
    },
    '.release-please-manifest.json': { '.': '1.2.3' },
    'README.md': '| `demo_list` | lists |\n| `demo_healthcheck` | health |\n',
    ...overrides,
  };
  for (const [path, body] of Object.entries(files)) {
    if (body === undefined) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return root;
}

describe('checkPackaging', () => {
  it('is clean for a healthy repo', () => {
    expect(checkPackaging({ root: repo() })).toEqual([]);
  });

  it('flags package.json, plugin and .mcp.json drift', () => {
    const root = repo({
      'package.json': {
        name: '@chrischall/demo-mcp',
        version: '1.2.3',
        files: ['dist'],
        bin: { a: 'dist/a.js', b: 'dist/b.js' },
      },
      '.claude-plugin/plugin.json': { version: '1.2.3', mcp: './.mcp.json', mcpServers: './missing.json' },
      '.mcp.json': { mcpServers: { demo: { command: 'node', args: ['dist/index.js'] } } },
    });
    expect(checkPackaging({ root })).toEqual([
      'package.json: repository.url is missing (npm provenance validates it)',
      'package.json: a scoped package needs publishConfig.access "public"',
      'package.json: files must include "skills"',
      'package.json: files must include "mint.yaml"',
      'package.json: expected exactly one bin, found 2',
      '.claude-plugin/plugin.json: has an "mcp" key — Claude Code reads only "mcpServers"',
      '.claude-plugin/plugin.json: mcpServers points at ./missing.json, which does not exist',
      '.mcp.json: server "demo" must launch the published package (npx -y @chrischall/demo-mcp), not node',
      '.mcp.json: server "demo" references dist/, which is gitignored and not installed',
    ]);
  });

  it('flags a long server.json description, a wrong identifier and an old registry schema', () => {
    const root = repo({
      'server.json': {
        $schema: 'https://static.modelcontextprotocol.io/schemas/2025-07-09/server.schema.json',
        description: 'x'.repeat(101),
        version: '1.2.3',
        packages: [{ identifier: 'demo-mcp', version: '1.2.3' }],
      },
    });
    expect(checkPackaging({ root })).toEqual([
      'server.json: description is 101 chars; the registry caps it at 100',
      'server.json: packages[0].identifier "demo-mcp" is not the package name "@chrischall/demo-mcp"',
      'server.json: $schema is the 2025-07-09 registry schema; expected 2025-12-11 or newer',
    ]);
  });

  it('flags a missing server.json $schema and honours a custom schema floor and required files', () => {
    const root = repo({
      'server.json': { description: 'd', version: '1.2.3', packages: [{ identifier: '@chrischall/demo-mcp' }] },
    });
    expect(checkPackaging({ root, minServerSchema: '2026-01-01', requireFiles: ['docs'] })).toEqual([
      'package.json: files must include "docs"',
      'server.json: $schema is missing',
    ]);
  });

  it('runs the manifest schema checks too', () => {
    const root = repo({ 'manifest.json': { manifest_version: '0.2', name: 'x', version: '1.2.3' } });
    expect(checkPackaging({ root })).toContain('manifest.json: $schema is missing');
  });
});

describe('checkManifestSchema', () => {
  const base = {
    $schema: 'https://raw.githubusercontent.com/anthropics/dxt/main/dist/mcpb-manifest.schema.json',
    manifest_version: '0.3',
    compatibility: { runtimes: { node: '>=22.5' } },
  };

  it('is clean for a current manifest', () => {
    expect(checkManifestSchema(base)).toEqual([]);
  });

  it('flags 0.2, a legacy dxt_version, a stray key and a missing $schema', () => {
    expect(checkManifestSchema({ manifest_version: '0.2', dxt_version: '0.1', bogus: 1, compatibility: base.compatibility })).toEqual([
      'manifest.json: $schema is missing',
      'manifest.json: manifest_version "0.2" is out of date; expected "0.3"',
      'manifest.json: dxt_version is the legacy DXT key; drop it (manifest_version replaces it)',
      'manifest.json: top-level key "bogus" is not in the mcpb schema (additionalProperties: false)',
    ]);
  });

  it('flags a missing manifest_version', () => {
    expect(checkManifestSchema({ ...base, manifest_version: undefined })).toContain(
      'manifest.json: manifest_version is missing; expected "0.3"',
    );
  });

  it('flags a missing, unparseable or too-low compatibility node floor', () => {
    expect(checkManifestSchema({ ...base, compatibility: undefined })).toEqual([
      'manifest.json: compatibility.runtimes.node is missing; declare the Node floor (e.g. ">=22.5.0")',
    ]);
    expect(checkManifestSchema({ ...base, compatibility: { runtimes: { node: '22' } } })).toEqual([
      'manifest.json: compatibility.runtimes.node "22" is not a ">=MAJOR[.MINOR[.PATCH]]" floor',
    ]);
    expect(checkManifestSchema({ ...base, compatibility: { runtimes: { node: '>=18.0.0' } } })).toEqual([
      'manifest.json: compatibility.runtimes.node ">=18.0.0" is below the fleet floor (Node 22)',
    ]);
    expect(checkManifestSchema({ ...base, compatibility: { runtimes: { node: '>=22.5' } } }, { minNode: 24 })).toEqual([
      'manifest.json: compatibility.runtimes.node ">=22.5" is below the fleet floor (Node 24)',
    ]);
  });

  it('exports the mcpb top-level key allow-list', () => {
    expect(MCPB_MANIFEST_KEYS.has('user_config')).toBe(true);
    expect(MCPB_MANIFEST_KEYS.has('mcp')).toBe(false);
  });
});

describe('checkManifestRoster', () => {
  it('is clean when manifest.json and the README name exactly the registered tools', () => {
    const root = repo();
    expect(checkManifestRoster({ root, registered: ['demo_list', 'demo_healthcheck'], readme: true, prefix: 'demo' })).toEqual([]);
  });

  it('accepts ListedTool objects and flags both directions, duplicates and blank descriptions', () => {
    const root = repo({
      'manifest.json': {
        tools: [
          { name: 'demo_list', description: ' ' },
          { name: 'demo_list', description: 'again' },
          { name: 'demo_stale', description: 'gone' },
        ],
      },
      'README.md': '`demo_list` and `demo_ghost`',
    });
    expect(
      checkManifestRoster({ root, registered: [{ name: 'demo_list' }, { name: 'demo_new' }], readme: true, prefix: 'demo' }),
    ).toEqual([
      'manifest.json: demo_new is registered but not listed in tools[]',
      'manifest.json: demo_stale is listed in tools[] but not registered',
      'manifest.json: demo_list is listed more than once',
      'manifest.json: demo_list has a blank description',
      'README.md: demo_new is registered but not named (as `demo_new`)',
      'README.md: names demo_ghost, which is not registered',
    ]);
  });

  it('reports a manifest with no tools array', () => {
    const root = repo({ 'manifest.json': { name: 'x' } });
    expect(checkManifestRoster({ root, registered: [] })).toEqual(['manifest.json: has no tools[] array']);
  });
});

describe('checkReleaseFiles', () => {
  it('is clean when every version-bearing file agrees and is registered', () => {
    expect(checkReleaseFiles({ root: repo(), versionFiles: ['src/version.ts'] })).toEqual([]);
  });

  it('flags a drifted version, an unregistered jsonpath, a missing extra file and a bad initial-version', () => {
    const root = repo({
      'manifest.json': { version: '1.2.2' },
      '.release-please-manifest.json': { '.': '1.2.0' },
      'release-please-config.json': {
        packages: {
          '.': {
            'package-name': 'demo',
            'initial-version': '1.0.0',
            'extra-files': [
              { type: 'json', path: 'manifest.json', jsonpath: '$.version' },
              { type: 'json', path: 'server.json', jsonpath: '$.version' },
              { type: 'json', path: 'server.json', jsonpath: '$.packages[*].version' },
              { type: 'json', path: '.claude-plugin/plugin.json', jsonpath: '$.version' },
              { type: 'json', path: '.claude-plugin/marketplace.json', jsonpath: '$.metadata.version' },
            ],
          },
        },
      },
    });
    expect(checkReleaseFiles({ root, versionFiles: ['src/version.ts'] })).toEqual([
      'manifest.json#$.version is 1.2.2 (expected 1.2.3)',
      '.claude-plugin/marketplace.json#$.plugins[*].version is not registered in release-please extra-files',
      '.release-please-manifest.json#["."] is 1.2.0 (expected 1.2.3)',
      'src/version.ts is not registered in release-please extra-files',
      'release-please-config.json: package-name "demo" is not the package name "@chrischall/demo-mcp"',
      'release-please-config.json: initial-version is "1.0.0"; a fleet package starts at "0.1.0"',
    ]);
  });

  it('does not require an initial-version once one is dropped', () => {
    const root = repo({
      'release-please-config.json': {
        packages: { '.': { 'extra-files': [] } },
      },
      'manifest.json': undefined,
      'server.json': undefined,
      '.claude-plugin/plugin.json': undefined,
      '.claude-plugin/marketplace.json': undefined,
    });
    expect(checkReleaseFiles({ root })).toEqual([]);
  });

  it('reports a missing release-please config', () => {
    const root = repo({ 'release-please-config.json': undefined });
    expect(checkReleaseFiles({ root })).toEqual(['release-please-config.json: missing, or has no packages["."]']);
  });

  it('flags every entry of an array jsonpath that drifts', () => {
    const root = repo({
      'server.json': { version: '1.2.3', packages: [{ version: '1.2.3' }, { version: '0.9.0' }] },
    });
    expect(checkReleaseFiles({ root })).toEqual(['server.json#$.packages[1].version is 0.9.0 (expected 1.2.3)']);
  });
});
