import { describe, it, expect, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isolateStateDir, createHomeLeakGuard, installHomeLeakGuard } from './index.js';

const fakeHomes: string[] = [];
function fakeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-utils-home-'));
  fakeHomes.push(dir);
  return dir;
}
afterAll(() => {
  for (const d of fakeHomes) if (d.startsWith(tmpdir())) rmSync(d, { recursive: true, force: true });
});

describe('isolateStateDir', () => {
  const realHome = homedir();
  const state = isolateStateDir({
    prefix: 'mcp-utils-iso-',
    env: { DEMO_TOKEN_CACHE: 'false', DEMO_TOKEN_FILE: (dir) => join(dir, 'token.json') },
    home: true,
  });

  it('creates a temp dir and points the env into it before each test', () => {
    expect(state.dir.startsWith(tmpdir())).toBe(true);
    expect(existsSync(state.dir)).toBe(true);
    expect(process.env.DEMO_TOKEN_CACHE).toBe('false');
    expect(process.env.DEMO_TOKEN_FILE).toBe(join(state.dir, 'token.json'));
    process.env.DEMO_TOKEN_CACHE = 'true'; // a test flips it…
  });

  it('re-applies the env for the next test', () => {
    expect(process.env.DEMO_TOKEN_CACHE).toBe('false');
  });

  it('redirects HOME and USERPROFILE into the temp dir when asked', () => {
    expect(process.env.HOME).toBe(join(state.dir, 'home'));
    expect(process.env.USERPROFILE).toBe(join(state.dir, 'home'));
    expect(existsSync(join(state.dir, 'home'))).toBe(true);
    expect(state.realHome).toBe(realHome);
  });
});

describe('createHomeLeakGuard', () => {
  it('passes when the state dir stays absent', () => {
    const home = fakeHome();
    expect(createHomeLeakGuard({ stateDirs: ['.demo-mcp'], home }).check()).toEqual([]);
  });

  it('reports a state dir the suite created, and leaves it unless removeCreated', () => {
    const home = fakeHome();
    const guard = createHomeLeakGuard({ stateDirs: ['.demo-mcp'], home });
    mkdirSync(join(home, '.demo-mcp'));
    writeFileSync(join(home, '.demo-mcp', 'token.json'), '{}');
    expect(guard.check()).toEqual([`A test created ${join(home, '.demo-mcp')}. Left in place; delete it by hand.`]);
    expect(existsSync(join(home, '.demo-mcp'))).toBe(true);

    const removing = createHomeLeakGuard({ stateDirs: ['.other-mcp'], home, removeCreated: true });
    mkdirSync(join(home, '.other-mcp'));
    expect(removing.check()).toEqual([`A test created ${join(home, '.other-mcp')}. Removed it.`]);
    expect(existsSync(join(home, '.other-mcp'))).toBe(false);
  });

  it('reports a write through a pre-existing state dir and never deletes it', () => {
    const home = fakeHome();
    mkdirSync(join(home, '.demo-mcp'));
    writeFileSync(join(home, '.demo-mcp', 'token.json'), '{}');
    utimesSync(join(home, '.demo-mcp', 'token.json'), 1, 1);
    const guard = createHomeLeakGuard({ stateDirs: ['.demo-mcp'], home, removeCreated: true });
    expect(guard.check()).toEqual([]);
    writeFileSync(join(home, '.demo-mcp', 'token.json'), '{"new":1}');
    writeFileSync(join(home, '.demo-mcp', 'extra.json'), '{}');
    expect(guard.check()).toEqual([
      `A test wrote to the existing ${join(home, '.demo-mcp')} (changed: extra.json, token.json). Left in place — it is a real cache.`,
    ]);
    expect(existsSync(join(home, '.demo-mcp', 'token.json'))).toBe(true);
  });

  it('refuses a state dir that escapes the home', () => {
    expect(() => createHomeLeakGuard({ stateDirs: ['../etc'], home: fakeHome() })).toThrow(/must be a path inside the home/);
    expect(() => createHomeLeakGuard({ stateDirs: [''], home: fakeHome() })).toThrow(/must be a path inside the home/);
  });
});

describe('installHomeLeakGuard', () => {
  // Registers the afterAll tripwire over an untouched fake home: it must pass.
  installHomeLeakGuard({ stateDirs: ['.never-created-mcp'], home: fakeHome() });
  it('registers without failing the suite when nothing leaked', () => {
    expect(true).toBe(true);
  });
});
