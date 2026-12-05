import { describe, expect, it } from 'vitest';
import { McpToolError } from '../errors/index.js';
import { deferredEnv } from './index.js';

describe('deferredEnv', () => {
  it('a set variable is configured and get() returns it', () => {
    const k = deferredEnv('SVC_TOKEN', { env: { SVC_TOKEN: '  tok  ' } });
    expect(k.configured).toBe(true);
    expect(k.error).toBeNull();
    expect(k.get()).toBe('tok');
    expect(k.value).toBe('tok');
  });

  it('trim:false keeps a secret verbatim', () => {
    expect(deferredEnv('SVC_PW', { env: { SVC_PW: ' p w ' }, trim: false }).get()).toBe(' p w ');
  });

  it('an unset variable does not throw at construction; get() throws a no_credential McpToolError with the hint', () => {
    const k = deferredEnv('SVC_TOKEN', { env: {}, hint: 'Create one at example.com/settings.' });
    expect(k.configured).toBe(false);
    expect(k.value).toBeUndefined();
    expect(k.error).toBeInstanceOf(McpToolError);
    expect(k.error!.kind).toBe('no_credential');
    expect(k.error!.hint).toBe('Create one at example.com/settings.');
    expect(k.error!.message).toBe('SVC_TOKEN is not set.');
    expect(() => k.get()).toThrow(k.error!);
  });

  it('treats placeholder and sentinel values as unset', () => {
    for (const v of ['${SVC_TOKEN}', 'null', 'undefined', '   ']) {
      expect(deferredEnv('SVC_TOKEN', { env: { SVC_TOKEN: v } }).configured).toBe(false);
    }
  });

  it('takes a custom message', () => {
    const k = deferredEnv('SVC_TOKEN', { env: {}, message: 'SVC_TOKEN environment variable is required' });
    expect(() => k.get()).toThrow('SVC_TOKEN environment variable is required');
  });

  it('reads once at construction (later env changes do not apply)', () => {
    const env: Record<string, string | undefined> = {};
    const k = deferredEnv('SVC_TOKEN', { env });
    env.SVC_TOKEN = 'late';
    expect(k.configured).toBe(false);
  });

  it('get is safe to pass detached, e.g. as getToken', () => {
    const { get } = deferredEnv('SVC_TOKEN', { env: { SVC_TOKEN: 'x' } });
    expect(get()).toBe('x');
  });

  it('defaults to process.env', () => {
    process.env.__DEFERRED_ENV_TEST = 'v';
    try {
      expect(deferredEnv('__DEFERRED_ENV_TEST').get()).toBe('v');
    } finally {
      delete process.env.__DEFERRED_ENV_TEST;
    }
  });
});
