/**
 * The bridge and adaptive healthchecks name the running server and its
 * version on every arm, in the same `server` block the credential arm uses.
 * See `../healthcheck/server-info.test.ts` for why.
 */
import { describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';

import {
  registerAdaptiveHealthcheckTool,
  registerBridgeHealthcheckTool,
  runBridgeHealthcheck,
  type BridgeHealthcheckResult,
  type BridgeProbeResult,
  type FetchproxyTransport,
} from './index.js';
import { createMcpServer } from '../server/index.js';
import { createTestHarness, parseToolResult } from '../test/index.js';

function fakeTransport(probeResult: BridgeProbeResult): Pick<FetchproxyTransport, 'runProbe' | 'status'> {
  return {
    async runProbe(fetchFn, probePath) {
      try {
        await fetchFn(probePath);
      } catch {
        /* classified into probeResult.error by the real runProbe */
      }
      return probeResult;
    },
    status() {
      // Only the fields the healthcheck reads; the rest of BridgeHealth is not exercised.
      return ({
        role: probeResult.bridge.role,
        port: probeResult.bridge.port,
        serverVersion: probeResult.bridge.server_version,
        fetchTimeoutMs: probeResult.bridge.fetch_timeout_ms,
        bridgeReviveDelayMs: 2000,
        lastSuccessAt: probeResult.bridge.last_success_at,
        lastFailureAt: probeResult.bridge.last_failure_at,
        lastFailureReason: probeResult.bridge.last_failure_reason,
        consecutiveFailures: probeResult.bridge.consecutive_failures,
        lastExtensionMessageAt: null,
        keepAlive: { enabled: true, intervalMs: 20000, maxIdleMs: 300000, lastPingAt: null, totalPings: 0, idleSinceMs: null },
        swEviction: { lazyReviveAttempts: 0, lazyReviveSuccesses: 0, lastEvictionDetectedAt: null },
      }) as unknown as ReturnType<FetchproxyTransport['status']>;
    },
  };
}

const bridgeBlock = {
  role: 'host',
  port: 37149,
  server_version: '1.2.3',
  fetch_timeout_ms: 30000,
  last_success_at: null,
  last_failure_at: null,
  last_failure_reason: null,
  consecutive_failures: 0,
} as unknown as BridgeProbeResult['bridge'];
const okProbe: BridgeProbeResult = { ok: true, elapsed_ms: 3, bridge: bridgeBlock };
const timedOut: BridgeProbeResult = {
  ok: false,
  elapsed_ms: 5,
  bridge: { ...bridgeBlock, last_failure_reason: 'timeout', consecutive_failures: 1 },
  error: { kind: 'timeout', message: 'probe timeout' },
};

const bridgeArgs = { prefix: 'demo', probePath: '/robots.txt', hostLabel: 'demo.com' } as const;

function body(res: { content: { type: 'text'; text: string }[] }): BridgeHealthcheckResult {
  return JSON.parse(res.content[0]!.text) as BridgeHealthcheckResult;
}

describe('bridge healthcheck: server name and version', () => {
  it('reads them from a server built by createMcpServer, on the ok arm', async () => {
    const server = await createMcpServer({ name: 'demo-mcp', version: '1.2.3', tools: [] });
    const r = body(
      await runBridgeHealthcheck({ ...bridgeArgs, server, transport: fakeTransport(okProbe), probeFn: async () => 'ok' }),
    );
    expect(r.ok).toBe(true);
    expect(r.server).toEqual({ name: 'demo-mcp', version: '1.2.3' });
  });

  it('carries them on a failure arm', async () => {
    const server = await createMcpServer({ name: 'demo-mcp', version: '1.2.3', tools: [] });
    const r = body(
      await runBridgeHealthcheck({
        ...bridgeArgs,
        server,
        transport: fakeTransport(timedOut),
        probeFn: async () => {
          throw new Error('timed out');
        },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.server).toEqual({ name: 'demo-mcp', version: '1.2.3' });
  });

  it('carries them on the direct leg of a path-aware consumer, where no bridge exists', async () => {
    const server = await createMcpServer({ name: 'demo-mcp', version: '1.2.3', tools: [] });
    const r = body(
      await runBridgeHealthcheck({
        ...bridgeArgs,
        server,
        transport: () => undefined,
        path: () => ({ transport: 'direct' }),
        probeFn: async () => {
          throw new Error('fetch failed');
        },
      }),
    );
    expect(r.bridge).toBeUndefined();
    expect(r.server).toEqual({ name: 'demo-mcp', version: '1.2.3' });
  });

  it('keeps bridge.server_version untouched beside the new block', async () => {
    const server = await createMcpServer({ name: 'demo-mcp', version: '2.0.0', tools: [] });
    const r = body(
      await runBridgeHealthcheck({ ...bridgeArgs, server, transport: fakeTransport(okProbe), probeFn: async () => 'ok' }),
    );
    expect(r.bridge?.server_version).toBe('1.2.3');
    expect(r.server.version).toBe('2.0.0');
  });

  it('the serverInfo option names a hand-built server, and its absence reports null', async () => {
    const bare = new McpServer({ name: 'bare', version: '0.0.1' });
    const unknown = body(
      await runBridgeHealthcheck({ ...bridgeArgs, server: bare, transport: fakeTransport(okProbe), probeFn: async () => 'ok' }),
    );
    expect(unknown.server).toEqual({ name: null, version: null });

    const h = await createTestHarness((server) =>
      registerBridgeHealthcheckTool({
        ...bridgeArgs,
        server,
        serverInfo: { name: 'demo-mcp', version: '7.0.0' },
        transport: fakeTransport(okProbe),
        probeFn: async () => 'ok',
      }),
    );
    const r = parseToolResult<BridgeHealthcheckResult>(await h.callTool('demo_healthcheck'));
    await h.close();
    expect(r.server).toEqual({ name: 'demo-mcp', version: '7.0.0' });
  });
});

describe('adaptive healthcheck: server name and version', () => {
  for (const usingBridge of [true, false]) {
    it(`reports them on the ${usingBridge ? 'bridge' : 'credential'} arm, from the top-level option`, async () => {
      const h = await createTestHarness((server) =>
        registerAdaptiveHealthcheckTool({
          server,
          prefix: 'demo',
          hostLabel: 'demo.com',
          serverInfo: { name: 'demo-mcp', version: '3.1.4' },
          usingBridge: () => usingBridge,
          bridge: { probePath: '/robots.txt', transport: fakeTransport(timedOut), probeFn: async () => 'ok' },
          credential: {
            resolveCredential: async () => ({ source: null }),
            probeFn: async () => ({}),
          },
        }),
      );
      const r = parseToolResult<{ ok: boolean; server: unknown }>(await h.callTool('demo_healthcheck'));
      await h.close();
      expect(r.ok).toBe(false);
      expect(r.server).toEqual({ name: 'demo-mcp', version: '3.1.4' });
    });
  }
});
