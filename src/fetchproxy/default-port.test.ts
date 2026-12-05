/**
 * ~37 fleet MCPs hard-code `port: 37_149` (usually via
 * `readPortEnv('<SVC>_WS_PORT', 37_149)`), which always hands the bridge a
 * number and so silently defeats @fetchproxy/server's own
 * `FETCHPROXY_WS_PORT ?? 37149` default. These helpers must leave the port
 * UNSET when the caller gave none, so that env var applies.
 */
import { describe, expect, it, vi } from 'vitest';
import { FETCHPROXY_DEFAULT_PORT, captureBearerHeader, createFetchproxyTransport } from './index.js';
import { readPortEnv } from '../config/index.js';

function fakeServer() {
  return { role: null, download: vi.fn(), request: vi.fn(), listen: vi.fn(), close: vi.fn(), bridgeHealth: vi.fn() };
}

function forwardedOpts(extra: Record<string, unknown>): Record<string, unknown> {
  const seen = vi.fn();
  createFetchproxyTransport({
    serverName: 'demo-mcp',
    version: '0.0.0-test',
    domains: ['example.com'],
    ...extra,
    createServer: (opts) => {
      seen(opts);
      return fakeServer() as never;
    },
  });
  return seen.mock.calls[0]![0] as Record<string, unknown>;
}

describe('FETCHPROXY_DEFAULT_PORT', () => {
  it("is @fetchproxy/server's own default concentrator port", () => {
    expect(FETCHPROXY_DEFAULT_PORT).toBe(37149);
  });
});

describe('createFetchproxyTransport — port', () => {
  it('forwards no port key when the caller gave none', () => {
    expect(forwardedOpts({})).not.toHaveProperty('port');
  });

  it('drops an explicit `port: undefined` (e.g. an unset readPortEnv) rather than forwarding the key', () => {
    expect(forwardedOpts({ port: undefined })).not.toHaveProperty('port');
  });

  it('forwards an explicit override verbatim', () => {
    expect(forwardedOpts({ port: 41_000 }).port).toBe(41_000);
  });
});

describe('captureBearerHeader — port', () => {
  it('forwards no port key when the caller gave none', async () => {
    const createTransport = vi.fn((_opts: Record<string, unknown>) => ({
      start: async () => {},
      close: async () => {},
      server: { captureRequestHeader: async () => `Bearer ${'x'.repeat(200)}` },
    }));
    await captureBearerHeader({
      captures: [{ host: 'example.com', path: '/api/*', headerName: 'authorization' }],
      windowMs: 30_000,
      serverName: 'demo-mcp',
      version: '0.0.0-test',
      what: 'a token',
      guidance: 'Open the tab.',
      createTransport: createTransport as never,
    });
    expect(createTransport.mock.calls[0]![0]).not.toHaveProperty('port');
  });
});

describe('readPortEnv without a fallback', () => {
  it('returns undefined when unset, so the bridge default (FETCHPROXY_WS_PORT ?? 37149) applies', () => {
    expect(readPortEnv('DEMO_WS_PORT', undefined, { env: {} })).toBeUndefined();
    expect(readPortEnv('DEMO_WS_PORT', undefined, { env: { DEMO_WS_PORT: '${DEMO_WS_PORT}' } })).toBeUndefined();
    expect(readPortEnv('DEMO_WS_PORT', undefined, { env: { DEMO_WS_PORT: 'junk' } })).toBeUndefined();
  });

  it('returns the port when the per-service override is set', () => {
    expect(readPortEnv('DEMO_WS_PORT', undefined, { env: { DEMO_WS_PORT: '41000' } })).toBe(41_000);
  });

  it('feeds createFetchproxyTransport without forwarding a port when unset', () => {
    expect(forwardedOpts({ port: readPortEnv('DEMO_WS_PORT', undefined, { env: {} }) })).not.toHaveProperty('port');
  });
});
