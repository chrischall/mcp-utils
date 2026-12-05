import { describe, expect, it } from 'vitest';
import * as root from '../index.js';
import { EdgeBlockedError, assertNotEdgeBlocked } from './index.js';

const CLOUDFLARE_BLOCK = `<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title></head>
<body><div id="cf-error-details"><h1>Sorry, you have been blocked</h1></div></body></html>`;

describe('assertNotEdgeBlocked', () => {
  it('throws EdgeBlockedError naming the service, method and path', () => {
    let caught: unknown;
    try {
      assertNotEdgeBlocked({ status: 403, body: CLOUDFLARE_BLOCK }, { service: 'Crown Town', method: 'post', path: '/login' });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(EdgeBlockedError);
    const err = caught as EdgeBlockedError;
    expect(err.status).toBe(403);
    expect(err.vendor).toBe('Cloudflare');
    expect(err.kind).toBe('edge_blocked');
    expect(err.message).toContain('Request to Crown Town (POST /login)');
  });

  it('reads headers (cf-mitigated) as well as the body', () => {
    expect(() =>
      assertNotEdgeBlocked({ status: 403, headers: new Headers({ 'cf-mitigated': 'challenge' }) }, { service: 'X' }),
    ).toThrow(EdgeBlockedError);
    expect(() =>
      assertNotEdgeBlocked({ status: 403, headers: { 'cf-mitigated': 'challenge' } }, { service: 'X' }),
    ).toThrow(EdgeBlockedError);
  });

  it('returns quietly for an ordinary error or success', () => {
    expect(() => assertNotEdgeBlocked({ status: 401, body: '{"error":"bad token"}' }, { service: 'X' })).not.toThrow();
    expect(() => assertNotEdgeBlocked({ status: 200, body: '<html>hello</html>' }, { service: 'X' })).not.toThrow();
    expect(() => assertNotEdgeBlocked({ status: 500 }, { service: 'X' })).not.toThrow();
  });

  it('is exported from the core barrel', () => {
    expect(root.assertNotEdgeBlocked).toBe(assertNotEdgeBlocked);
  });
});
