/**
 * `_meta` and annotation overrides on every shared registrar, so no server has
 * to Proxy or patch `registerTool` to attach a `_meta.mint` hint or correct one
 * annotation (fleet centralization 2026-12-05, code-C A3 / code-D A7).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { registerAdaptiveHealthcheckTool, registerBridgeHealthcheckTool } from '../fetchproxy/index.js';
import { registerCredentialHealthcheckTool } from '../healthcheck/index.js';
import { processPendingCalls } from '../server/confirm-pending.js';
import { registerConfirmTool } from '../server/confirm-replay.js';
import { CONFIRM_FLOW_SENTENCE } from '../server/confirm-write.js';
import { defineWrite, registerBatchTool, registerWrite } from '../server/write-batch.js';
import { createSessionRegistry, registerSessionTools } from '../session/index.js';
import { createTestHarness } from '../test/index.js';
import { applyToolOverrides } from './tool-overrides.js';

type Json = Record<string, unknown>;
const json = (r: { content: unknown[] }): Json => JSON.parse((r.content[0] as { text: string }).text) as Json;

const META = { mint: { domain: 'money', intent: 'act' } };

async function listed(register: (server: McpServer) => void) {
  const h = await createTestHarness(register);
  const tools = (await h.client.listTools()).tools;
  await h.close();
  return (name: string) => {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`${name} not registered (have ${tools.map((x) => x.name).join(', ')})`);
    return t as typeof t & { _meta?: Json; annotations?: Json };
  };
}

describe('applyToolOverrides', () => {
  it('returns the config untouched without overrides', () => {
    const config = { annotations: { readOnlyHint: true } };
    expect(applyToolOverrides(config, undefined)).toBe(config);
  });

  it('merges annotations key by key and sets _meta, never mutating the config', () => {
    const config = { description: 'd', annotations: { readOnlyHint: false, destructiveHint: true } };
    const out = applyToolOverrides(config, { _meta: META, annotations: { destructiveHint: false } });
    expect(out).toEqual({ description: 'd', annotations: { readOnlyHint: false, destructiveHint: false }, _meta: META });
    expect(config.annotations.destructiveHint).toBe(true);
    expect('_meta' in config).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// registerWrite / defineWrite
// ---------------------------------------------------------------------------

const executed = vi.fn(async (name: string) => ({ id: 1, name }));
beforeEach(() => {
  executed.mockClear();
  processPendingCalls().clear();
});

const base = {
  description: 'Create a thing.',
  inputSchema: z.object({ name: z.string() }),
  plan: (args: { name: string }) => ({
    gate: { action: 'thing.create', account: undefined, request: { method: 'POST', path: '/things', body: args } },
    state: args.name,
  }),
  execute: (name: string) => executed(name),
};

describe('registerWrite overrides', () => {
  it('passes _meta through and merges annotations over the default', async () => {
    const tool = await listed((s) =>
      registerWrite(s, defineWrite({ ...base, name: 'thing_create', _meta: META, annotations: { destructiveHint: false } })),
    );
    const t = tool('thing_create');
    expect(t._meta).toEqual(META);
    expect(t.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
  });

  it('without overrides registers the default annotations and no _meta', async () => {
    const t = (await listed((s) => registerWrite(s, defineWrite({ ...base, name: 'thing_create' }))))('thing_create');
    expect(t._meta).toBeUndefined();
    expect(t.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
  });

  it('gate: false registers an ungated tool: no confirmToken, no confirm sentence, executes at once', async () => {
    const def = defineWrite({
      ...base,
      name: 'thing_draft',
      gate: false,
      _meta: META,
      annotations: { destructiveHint: false },
    });
    const h = await createTestHarness((s) => {
      registerWrite(s, def);
      registerBatchTool(s, { name: 'thing_batch' });
    });
    const tools = (await h.client.listTools()).tools;
    const t = tools.find((x) => x.name === 'thing_draft')! as (typeof tools)[number] & { _meta?: Json };
    expect(t.description).toBe('Create a thing.');
    expect(t.description).not.toContain(CONFIRM_FLOW_SENTENCE);
    expect(Object.keys((t.inputSchema as { properties: object }).properties)).toEqual(['name']);
    expect(t._meta).toEqual(META);
    expect(t.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });

    const result = await h.callTool("thing_draft", { name: "kettle" }); 
    expect(json(result)).toEqual({ id: 1, name: 'kettle' });
    expect(executed).toHaveBeenCalledTimes(1);

    // Still an op a batch can run, under the batch's one approval.
    const batch = tools.find((x) => x.name === 'thing_batch')!;
    expect(batch.description).toContain('thing_draft');
    const ops = [{ tool: 'thing_draft', args: { name: 'pot' } }];
    const phase1 = json(await h.callTool('thing_batch', { ops }));
    expect(phase1.status).toBe('confirmation-required');
    expect(executed).toHaveBeenCalledTimes(1);
    const done = json(await h.callTool('thing_batch', { ops, confirmToken: phase1.confirmToken as string }));
    expect(done.status).toBe('ok');
    expect(executed).toHaveBeenCalledTimes(2);
    await h.close();
  });
});

// ---------------------------------------------------------------------------
// registerBatchTool / registerConfirmTool
// ---------------------------------------------------------------------------

describe('registerBatchTool and registerConfirmTool overrides', () => {
  it('take _meta and merge annotations', async () => {
    const tool = await listed((s) => {
      registerWrite(s, defineWrite({ ...base, name: 'thing_create' }));
      registerBatchTool(s, { name: 'thing_batch', _meta: META, annotations: { idempotentHint: true } });
      registerConfirmTool(s, { name: 'thing_confirm', _meta: META, annotations: { title: 'Confirm a thing write' } });
    });
    expect(tool('thing_batch')._meta).toEqual(META);
    expect(tool('thing_batch').annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(tool('thing_confirm')._meta).toEqual(META);
    expect(tool('thing_confirm').annotations).toEqual({
      title: 'Confirm a thing write',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    });
  });
});

// ---------------------------------------------------------------------------
// registerSessionTools
// ---------------------------------------------------------------------------

describe('registerSessionTools overrides', () => {
  it('puts _meta on all three tools and merges per-tool annotations', async () => {
    const tool = await listed((s) =>
      registerSessionTools(s, createSessionRegistry(), {
        prefix: 'redfin',
        _meta: META,
        annotations: { register: { destructiveHint: false }, setActive: { destructiveHint: false } },
      }),
    );
    for (const name of ['redfin_register_session', 'redfin_set_active_session', 'redfin_get_session_context']) {
      expect(tool(name)._meta).toEqual(META);
    }
    expect(tool('redfin_register_session').annotations).toMatchObject({
      readOnlyHint: false,
      idempotentHint: true,
      destructiveHint: false,
    });
    expect(tool('redfin_set_active_session').annotations).toMatchObject({ destructiveHint: false });
    expect(tool('redfin_get_session_context').annotations).toEqual({
      title: 'List all registered redfin sessions',
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it('without overrides registers no _meta', async () => {
    const tool = await listed((s) => registerSessionTools(s, createSessionRegistry(), { prefix: 'redfin' }));
    expect(tool('redfin_register_session')._meta).toBeUndefined();
    expect(tool('redfin_register_session').annotations).not.toHaveProperty('destructiveHint');
  });
});

// ---------------------------------------------------------------------------
// Healthcheck registrars
// ---------------------------------------------------------------------------

describe('healthcheck registrar overrides', () => {
  const expected = { title: 'Health', readOnlyHint: true, idempotentHint: true, openWorldHint: false };

  it('registerCredentialHealthcheckTool takes _meta and annotations', async () => {
    const tool = await listed((server) =>
      registerCredentialHealthcheckTool({
        server,
        prefix: 'cred',
        hostLabel: 'api.example.com',
        resolveCredential: async () => ({ source: 'env' }),
        probeFn: async () => undefined,
        _meta: META,
        annotations: { title: 'Health', openWorldHint: false },
      }),
    );
    expect(tool('cred_healthcheck')._meta).toEqual(META);
    expect(tool('cred_healthcheck').annotations).toEqual(expected);
  });

  it('registerBridgeHealthcheckTool takes _meta and annotations', async () => {
    const tool = await listed((server) =>
      registerBridgeHealthcheckTool({
        server,
        prefix: 'br',
        hostLabel: 'example.com',
        probePath: '/',
        transport: {} as never,
        probeFn: async () => '',
        _meta: META,
        annotations: { title: 'Health', openWorldHint: false },
      }),
    );
    expect(tool('br_healthcheck')._meta).toEqual(META);
    expect(tool('br_healthcheck').annotations).toEqual(expected);
  });

  it('registerAdaptiveHealthcheckTool takes _meta and annotations', async () => {
    const tool = await listed((server) =>
      registerAdaptiveHealthcheckTool({
        server,
        prefix: 'ad',
        hostLabel: 'example.com',
        usingBridge: () => false,
        bridge: { probePath: '/', transport: {} as never, probeFn: async () => '' },
        credential: { resolveCredential: async () => ({ source: 'env' }), probeFn: async () => undefined },
        _meta: META,
        annotations: { title: 'Health', openWorldHint: false },
      }),
    );
    expect(tool('ad_healthcheck')._meta).toEqual(META);
    expect(tool('ad_healthcheck').annotations).toEqual(expected);
  });
});
