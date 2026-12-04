/**
 * Every healthcheck result names the server that produced it, on every arm.
 *
 * The motivating failure: a hosted connector's operator could not tell whether
 * 0.35.0 or 0.35.1 was running, because no tool reported the version and the
 * one tool people call when something is wrong — the healthcheck — did not
 * either. A failing healthcheck is exactly when the build matters, so the
 * failure arms carry it too.
 */
import { describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';

import { runCredentialHealthcheck, registerCredentialHealthcheckTool, serverInfoOf } from './index.js';
import type { CredentialHealthcheckResult } from './index.js';
import { createMcpServer } from '../server/index.js';
import { createTestHarness, parseToolResult } from '../test/index.js';

const base = { prefix: 'demo', hostLabel: 'api.demo.com', probePath: '/v1/me' } as const;

async function bootServer(): Promise<McpServer> {
  return createMcpServer({ name: 'demo-mcp', version: '1.2.3', tools: [] });
}

function body(res: { content: { type: 'text'; text: string }[] }): CredentialHealthcheckResult {
  return JSON.parse(res.content[0]!.text) as CredentialHealthcheckResult;
}

describe('credential healthcheck: server name and version', () => {
  it('reads them from a server built by createMcpServer (no consumer change)', async () => {
    const server = await bootServer();
    const r = body(
      await runCredentialHealthcheck({
        ...base,
        server,
        resolveCredential: async () => ({ source: 'env' }),
        probeFn: async () => ({}),
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.server).toEqual({ name: 'demo-mcp', version: '1.2.3' });
  });

  it('carries them on the probe-failure arm', async () => {
    const server = await bootServer();
    const r = body(
      await runCredentialHealthcheck({
        ...base,
        server,
        resolveCredential: async () => ({ source: 'env' }),
        probeFn: async () => {
          throw Object.assign(new Error('nope'), { status: 401 });
        },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.error?.kind).toBe('credential_rejected');
    expect(r.server).toEqual({ name: 'demo-mcp', version: '1.2.3' });
  });

  it('carries them when no credential resolved', async () => {
    const server = await bootServer();
    const r = body(
      await runCredentialHealthcheck({
        ...base,
        server,
        resolveCredential: async () => ({ source: null }),
        probeFn: async () => ({}),
      }),
    );
    expect(r.error?.kind).toBe('no_credential');
    expect(r.server).toEqual({ name: 'demo-mcp', version: '1.2.3' });
  });

  it('carries them when the resolver throws', async () => {
    const server = await bootServer();
    const r = body(
      await runCredentialHealthcheck({
        ...base,
        server,
        resolveCredential: async () => {
          throw new Error('store will not decrypt');
        },
        probeFn: async () => ({}),
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.server).toEqual({ name: 'demo-mcp', version: '1.2.3' });
  });

  it('an explicit serverInfo option wins over what createMcpServer recorded, field by field', async () => {
    const server = await bootServer();
    const r = body(
      await runCredentialHealthcheck({
        ...base,
        server,
        serverInfo: { version: '9.9.9' },
        resolveCredential: async () => ({ source: 'env' }),
        probeFn: async () => ({}),
      }),
    );
    expect(r.server).toEqual({ name: 'demo-mcp', version: '9.9.9' });
  });

  it('a hand-built McpServer reports null rather than guessing, unless the option names it', async () => {
    // The SDK keeps serverInfo in a private field; this module never reads it.
    const bare = new McpServer({ name: 'bare', version: '0.0.1' });
    const unknown = body(
      await runCredentialHealthcheck({
        ...base,
        server: bare,
        resolveCredential: async () => ({ source: 'env' }),
        probeFn: async () => ({}),
      }),
    );
    expect(unknown.server).toEqual({ name: null, version: null });

    const named = body(
      await runCredentialHealthcheck({
        ...base,
        server: bare,
        serverInfo: { name: 'bare', version: '0.0.1' },
        resolveCredential: async () => ({ source: 'env' }),
        probeFn: async () => ({}),
      }),
    );
    expect(named.server).toEqual({ name: 'bare', version: '0.0.1' });
  });

  it('reaches the registered tool result', async () => {
    const h = await createTestHarness((server) =>
      registerCredentialHealthcheckTool({
        ...base,
        server,
        serverInfo: { name: 'demo-mcp', version: '4.5.6' },
        resolveCredential: async () => ({ source: 'env' }),
        probeFn: async () => ({}),
      }),
    );
    const r = parseToolResult<CredentialHealthcheckResult>(await h.callTool('demo_healthcheck'));
    await h.close();
    expect(r.server).toEqual({ name: 'demo-mcp', version: '4.5.6' });
  });

  it('serverInfoOf reads what createMcpServer recorded, and nothing for other servers', async () => {
    expect(serverInfoOf(await bootServer())).toEqual({ name: 'demo-mcp', version: '1.2.3' });
    expect(serverInfoOf(new McpServer({ name: 'x', version: '1' }))).toBeUndefined();
  });
});
