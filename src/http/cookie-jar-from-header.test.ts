import { describe, expect, it } from 'vitest';
import { CookieJar } from './index.js';

describe('CookieJar.fromHeader', () => {
  it('rebuilds a jar from a rendered Cookie header, round-tripping header()', () => {
    const jar = new CookieJar();
    jar.absorb(['SESSION=abc; Path=/; HttpOnly', 'csrf=t0k=en; Secure', 'pref=1']);
    const rebuilt = CookieJar.fromHeader(jar.header());
    expect(rebuilt).toBeInstanceOf(CookieJar);
    expect(rebuilt.header()).toBe(jar.header());
    expect(rebuilt.get('csrf')).toBe('t0k=en');
    expect(rebuilt.size).toBe(3);
  });

  it('tolerates stray separators and whitespace', () => {
    const jar = CookieJar.fromHeader(' a=1 ;; b=2; ');
    expect(jar.header()).toBe('a=1; b=2');
  });

  it('an empty header is an empty jar', () => {
    expect(CookieJar.fromHeader('').size).toBe(0);
    expect(CookieJar.fromHeader('  ;  ').size).toBe(0);
  });

  it('reads every pair as a cookie: nothing in a Cookie header is an attribute or a deletion', () => {
    const jar = CookieJar.fromHeader('a=1; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    expect(jar.get('a')).toBe('1');
    expect(jar.get('Max-Age')).toBe('0');
    expect(jar.get('Expires')).toBe('Thu, 01 Jan 1970 00:00:00 GMT');
  });

  it('skips a pair with no name or an empty value, as absorb does', () => {
    expect(CookieJar.fromHeader('=x; a=; b=2').header()).toBe('b=2');
  });
});
