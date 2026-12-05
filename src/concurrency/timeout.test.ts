import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpToolError } from '../errors/index.js';
import { withTimeout, withTimeoutOr } from './index.js';

afterEach(() => vi.useRealTimers());

describe('withTimeout', () => {
  it('resolves with the promise when it settles first', async () => {
    await expect(withTimeout(Promise.resolve(7), 1000)).resolves.toBe(7);
  });

  it('passes the promise rejection through', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 1000)).rejects.toThrow('boom');
  });

  it('rejects with a timeout McpToolError naming the label', async () => {
    vi.useFakeTimers();
    const p = withTimeout(new Promise(() => {}), 50, { label: 'Key capture' });
    const assertion = expect(p).rejects.toMatchObject({ message: 'Key capture timed out after 50 ms.', kind: 'timeout' });
    await vi.advanceTimersByTimeAsync(50);
    await assertion;
    await p.catch((e: unknown) => expect(e).toBeInstanceOf(McpToolError));
  });

  it('uses a custom error and runs onTimeout once', async () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const p = withTimeout(new Promise(() => {}), 10, { error: () => new Error('custom'), onTimeout });
    const assertion = expect(p).rejects.toThrow('custom');
    await vi.advanceTimersByTimeAsync(10);
    await assertion;
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('clears its timer when the promise wins', async () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    await withTimeout(Promise.resolve(1), 10, { onTimeout });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('does not swallow a late rejection as unhandled after timing out', async () => {
    vi.useFakeTimers();
    let reject!: (e: unknown) => void;
    const inner = new Promise((_, r) => { reject = r; });
    const p = withTimeout(inner, 5);
    const assertion = expect(p).rejects.toMatchObject({ kind: 'timeout' });
    await vi.advanceTimersByTimeAsync(5);
    await assertion;
    reject(new Error('late'));
    await Promise.resolve();
  });

  it('refuses a negative or non-finite timeout', () => {
    expect(() => withTimeout(Promise.resolve(1), -1)).toThrow(RangeError);
    expect(() => withTimeout(Promise.resolve(1), Number.NaN)).toThrow(RangeError);
  });
});

describe('withTimeoutOr', () => {
  it('returns the value when the promise wins', async () => {
    await expect(withTimeoutOr(Promise.resolve('v'), 100, null)).resolves.toBe('v');
  });

  it('returns the fallback on timeout', async () => {
    vi.useFakeTimers();
    const p = withTimeoutOr(new Promise<string>(() => {}), 10, null);
    await vi.advanceTimersByTimeAsync(10);
    await expect(p).resolves.toBeNull();
  });

  it('returns the fallback when the promise rejects', async () => {
    await expect(withTimeoutOr(Promise.reject(new Error('x')), 100, 'fb')).resolves.toBe('fb');
  });
});
