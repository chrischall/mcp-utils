import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEnvSessionCache, credentialBinding, reportCacheWriteFailure } from './index.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'env-cache-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const validate = (raw: unknown): { token: string } | null =>
  raw !== null && typeof raw === 'object' && typeof (raw as { token?: unknown }).token === 'string'
    ? (raw as { token: string })
    : null;

describe('credentialBinding', () => {
  it('NUL-joins the kind and parts, case-folding and trimming the first part', () => {
    expect(credentialBinding('login', '  Alice@Example.com ', 'Pa ss')).toBe('login\u0000alice@example.com\u0000Pa ss');
  });

  it('is null when any part is missing or blank', () => {
    expect(credentialBinding('login', 'alice', undefined)).toBeNull();
    expect(credentialBinding('login', null, 'pw')).toBeNull();
    expect(credentialBinding('login', 'alice', '')).toBeNull();
  });

  it('keeps later parts verbatim (a password may have spaces)', () => {
    expect(credentialBinding('cookie', 'a=1', ' b ')).toBe('cookie\u0000a=1\u0000 b ');
  });

  it('a kind with no parts is just the kind', () => {
    expect(credentialBinding('static')).toBe('static');
  });
});

describe('createEnvSessionCache', () => {
  const env = () => ({ SVC_SESSION_FILE: join(dir, 'session.json') });

  it('round-trips a record at <PREFIX>_SESSION_FILE', () => {
    const cache = createEnvSessionCache({ envPrefix: 'SVC', subdir: '.svc-mcp', boundTo: 'login\u0000alice\u0000hunter2', validate, env: env() })!;
    expect(cache).not.toBeNull();
    expect(cache.load()).toBeNull();
    cache.save({ token: 't' });
    expect(cache.load()).toEqual({ token: 't' });
    expect(readFileSync(join(dir, 'session.json'), 'utf8')).not.toContain('hunter2');
  });

  it('a different binding discards the record', () => {
    createEnvSessionCache({ envPrefix: 'SVC', subdir: '.svc-mcp', boundTo: 'login\u0000alice\u0000hunter2', validate, env: env() })!.save({ token: 't' });
    const other = createEnvSessionCache({ envPrefix: 'SVC', subdir: '.svc-mcp', boundTo: 'b2', validate, env: env() })!;
    expect(other.load()).toBeNull();
  });

  it('is null when <PREFIX>_SESSION_CACHE is off', () => {
    for (const v of ['false', '0', 'off', 'no']) {
      expect(
        createEnvSessionCache({ envPrefix: 'SVC', subdir: '.svc-mcp', boundTo: 'b', validate, env: { ...env(), SVC_SESSION_CACHE: v } }),
      ).toBeNull();
    }
  });

  it('is null when there is nothing to bind to', () => {
    expect(createEnvSessionCache({ envPrefix: 'SVC', subdir: '.svc-mcp', boundTo: null, validate, env: env() })).toBeNull();
  });

  it('defaults to <MCP_DATA_DIR>/<subdir>/session.json, with a custom fileName', () => {
    const e = { MCP_DATA_DIR: dir };
    createEnvSessionCache({ envPrefix: 'SVC', subdir: '.svc-mcp', boundTo: 'b', validate, env: e })!.save({ token: 'x' });
    expect(existsSync(join(dir, '.svc-mcp', 'session.json'))).toBe(true);
    createEnvSessionCache({ envPrefix: 'SVC', subdir: '.svc-mcp', fileName: 'tok.json', boundTo: 'b', validate, env: e })!.save({ token: 'y' });
    expect(existsSync(join(dir, '.svc-mcp', 'tok.json'))).toBe(true);
  });

  it('rejects a record the validator refuses', () => {
    const cache = createEnvSessionCache({ envPrefix: 'SVC', subdir: '.svc-mcp', boundTo: 'b', validate, env: env() })!;
    (cache.save as (v: unknown) => void)({ nope: 1 });
    expect(cache.load()).toBeNull();
  });

  it('rejects an env prefix that is not an env-var stem', () => {
    expect(() => createEnvSessionCache({ envPrefix: 'svc-x', subdir: '.s', boundTo: 'b', validate, env: env() })).toThrow(/envPrefix/);
  });
});

describe('reportCacheWriteFailure', () => {
  afterEach(() => vi.restoreAllMocks());

  it('writes one stderr line naming the server, the cause and the consequence', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportCacheWriteFailure('svc-mcp')(new Error('EROFS: read-only'));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toBe(
      '[svc-mcp] could not cache the session (EROFS: read-only); continuing without the cache — every restart will sign in again until this is fixed.',
    );
  });

  it('takes the cached thing, the consequence, and a non-Error cause', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportCacheWriteFailure('resy-mcp', { what: 'the auth token', consequence: 'mint a new token' })('disk full');
    expect(spy.mock.calls[0]![0]).toBe(
      '[resy-mcp] could not cache the auth token (disk full); continuing without the cache — every restart will mint a new token until this is fixed.',
    );
  });

  it('redacts a credential that leaked into the error text', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportCacheWriteFailure('svc-mcp')(new Error('write failed for Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123'));
    expect(spy.mock.calls[0]![0]).not.toContain('abcdefghijklmnopqrstuvwxyz0123');
  });
});
