/**
 * Helpers that were internal-only and are now part of the public surface:
 * consumers were re-implementing them (centralization survey 2026-12-05).
 */
import { describe, expect, it } from 'vitest';
import * as root from './index.js';
import * as cancel from './cancel/index.js';
import * as http from './http/index.js';

describe('public helpers', () => {
  it('exports cancellableSleep from the cancel module and the root barrel', async () => {
    expect(typeof cancel.cancellableSleep).toBe('function');
    expect(root.cancellableSleep).toBe(cancel.cancellableSleep);
    await expect(cancel.cancellableSleep(0)).resolves.toBeUndefined();
  });

  it('cancellableSleep rejects at once inside an already-cancelled call', async () => {
    const ac = new AbortController();
    ac.abort(new Error('gone'));
    await expect(cancel.withCallSignal(ac.signal, () => cancel.cancellableSleep(60_000))).rejects.toThrow('gone');
  });

  it('exports setCookiesOf from the http module and the root barrel', () => {
    expect(typeof http.setCookiesOf).toBe('function');
    expect(root.setCookiesOf).toBe(http.setCookiesOf);
    const h = new Headers();
    h.append('set-cookie', 'a=1; Path=/');
    h.append('set-cookie', 'b=2; Path=/');
    expect(http.setCookiesOf(h)).toEqual(['a=1; Path=/', 'b=2; Path=/']);
    expect(http.setCookiesOf(undefined)).toEqual([]);
  });
});
