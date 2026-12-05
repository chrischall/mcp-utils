import { describe, it, expect, afterAll } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stdioHandshake, listBundleTools, ensureBuilt, defineServerBootSuite } from './index.js';

const FIXTURE = fileURLToPath(new URL('./boot-fixture.mjs', import.meta.url));
const roots: string[] = [];

/** A fake repo root whose dist/ holds the fixture as both bin and bundle. */
function fakeRoot(withDist = true): string {
  const root = mkdtempSync(join(tmpdir(), 'mcp-utils-boot-'));
  roots.push(root);
  if (withDist) {
    mkdirSync(join(root, 'dist'));
    copyFileSync(FIXTURE, join(root, 'dist', 'index.js'));
    copyFileSync(FIXTURE, join(root, 'dist', 'bundle.js'));
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  }
  return root;
}

afterAll(() => {
  for (const r of roots) if (r.startsWith(tmpdir())) rmSync(r, { recursive: true, force: true });
});

describe('stdioHandshake', () => {
  it('initializes, lists every tool across pages, and returns the instructions and stderr', async () => {
    const out = await stdioHandshake(FIXTURE, {
      env: { FIXTURE_TOOLS: '5', FIXTURE_PAGE: '2', FIXTURE_INSTRUCTIONS: 'be nice' },
    });
    expect(out.names).toEqual(['fx_healthcheck', 'fx_tool_0', 'fx_tool_1', 'fx_tool_2', 'fx_tool_3']);
    expect(out.tools[1]).toMatchObject({ name: 'fx_tool_0', annotations: { readOnlyHint: true } });
    expect(out.instructions).toBe('be nice');
    expect(out.serverInfo).toEqual({ name: 'fixture', version: '0.0.0' });
    expect(out.protocolVersion).toBe('2025-11-25');
    expect(out.stderr).toContain('fixture listening');
  });

  it('announces the protocol version it is given', async () => {
    const out = await stdioHandshake(FIXTURE, { protocolVersion: '2025-06-18' });
    expect(out.protocolVersion).toBe('2025-06-18');
  });

  it('rejects with the server stderr when the process exits before answering', async () => {
    await expect(stdioHandshake(FIXTURE, { env: { FIXTURE_MODE: 'crash' } })).rejects.toThrow(
      /exited \(code 3\)[\s\S]*boom: fixture crashed/,
    );
  });

  it('rejects on a JSON-RPC error', async () => {
    await expect(stdioHandshake(FIXTURE, { env: { FIXTURE_MODE: 'error' } })).rejects.toThrow(/fixture refuses/);
  });

  it('rejects on a timeout, naming the stage', async () => {
    await expect(stdioHandshake(FIXTURE, { env: { FIXTURE_MODE: 'hang' }, timeoutMs: 300 })).rejects.toThrow(
      /timed out after 300ms waiting for initialize/,
    );
  });

  it('rejects when the entry cannot be spawned', async () => {
    await expect(stdioHandshake(FIXTURE, { command: '/nonexistent/node-binary' })).rejects.toThrow();
  });
});

describe('ensureBuilt', () => {
  it('runs the build command only when an artifact is missing', () => {
    const root = fakeRoot(false);
    const cmd = `node -e "require('fs').mkdirSync('dist');require('fs').writeFileSync('dist/index.js','')"`;
    expect(ensureBuilt(root, { artifacts: ['dist/index.js'], command: cmd })).toBe(true);
    expect(existsSync(join(root, 'dist', 'index.js'))).toBe(true);
    // Second call: nothing missing, so the (now failing) command never runs.
    expect(ensureBuilt(root, { artifacts: ['dist/index.js'], command: 'exit 1' })).toBe(false);
  });

  it('throws when the build leaves an artifact missing', () => {
    const root = fakeRoot(false);
    expect(() => ensureBuilt(root, { artifacts: ['dist/bundle.js'], command: 'node -e ""' })).toThrow(
      /still missing: dist\/bundle\.js/,
    );
  });
});

describe('listBundleTools', () => {
  it('returns the full tools/list of the built bundle', async () => {
    const root = fakeRoot();
    const tools = await listBundleTools({ root, env: { FIXTURE_TOOLS: '2' } });
    expect(tools.map((t) => t.name)).toEqual(['fx_healthcheck', 'fx_tool_0']);
    expect(tools[0]?.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
  });
});

describe('defineServerBootSuite', () => {
  // A root whose built artifacts already exist.
  defineServerBootSuite({
    root: fakeRoot(),
    minTools: 3,
    mustInclude: ['fx_healthcheck'],
    blankEnv: ['FIXTURE_SECRET'],
    env: { FIXTURE_TOOLS: '4' },
  });

  // A root with no dist/: the suite builds it first.
  const unbuilt = fakeRoot(false);
  defineServerBootSuite({
    root: unbuilt,
    minTools: 1,
    instructions: 'hello',
    env: { FIXTURE_INSTRUCTIONS: 'hello' },
    build: {
      command: `node -e "const f=require('fs');f.mkdirSync('dist');f.copyFileSync('${FIXTURE}','dist/index.js');f.copyFileSync('${FIXTURE}','dist/bundle.js')"`,
    },
    bundle: 'dist/bundle.js',
  });

  // No bundle: only the bin case is registered, and a missing build skips.
  defineServerBootSuite({ root: fakeRoot(false), minTools: 1, bundle: false, build: 'skip-if-missing' });
});

describe('defineServerBootSuite env handling', () => {
  it('blanks every blankEnv key even when it is set in the parent env', async () => {
    process.env.FIXTURE_SECRET = 'leak';
    try {
      const root = fakeRoot();
      // listBundleTools passes blankEnv through the same path the suite uses.
      await expect(listBundleTools({ root, blankEnv: ['FIXTURE_SECRET'] })).resolves.toHaveLength(3);
      await expect(listBundleTools({ root })).rejects.toThrow(/FIXTURE_SECRET was not blanked/);
    } finally {
      delete process.env.FIXTURE_SECRET;
    }
  });
});
