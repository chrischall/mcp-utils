import { describe, it, expect, afterAll } from 'vitest';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  createTestHarness,
  callConfirmed,
  confirmPreview,
  ELICIT_ACCEPT,
  ELICIT_DECLINE,
  fakeJwt,
  textOf,
  restoreEnvAfterEach,
  CONFIRM_ENV_KEYS,
} from './index.js';
import { confirmWrite, registerConfirmTool } from '../index.js';

const calls: unknown[] = [];

/** A gated write over the real confirm kit. */
function registerSend(server: McpServer): void {
  server.registerTool(
    'x_send',
    { description: 'send', inputSchema: z.object({ to: z.string(), confirmToken: z.string().optional() }) },
    async (args, ctx) => {
      const gate = await confirmWrite(ctx, {
        tool: 'x_send',
        action: 'send',
        summary: `send to ${args.to}`,
        account: undefined,
        target: args.to,
        payload: { to: args.to },
        confirmToken: args.confirmToken,
      });
      if (gate) return gate as never;
      calls.push(args.to);
      return { content: [{ type: 'text', text: JSON.stringify({ sent: args.to }) }] };
    },
  );
}

describe('confirm-flow helpers', () => {
  it('confirmPreview returns phase 1 (token + preview) without acting', async () => {
    const h = await createTestHarness(registerSend);
    calls.length = 0;
    const preview = await confirmPreview(h, 'x_send', { to: 'a' });
    expect(preview.status).toBe('confirmation-required');
    expect(typeof preview.confirmToken).toBe('string');
    expect(calls).toEqual([]);
    await h.close();
  });

  it('callConfirmed runs both phases and returns phase 2', async () => {
    const h = await createTestHarness(registerSend);
    calls.length = 0;
    const result = await callConfirmed(h, 'x_send', { to: 'b' });
    expect(JSON.parse(textOf(result))).toEqual({ sent: 'b' });
    expect(calls).toEqual(['b']);
    await h.close();
  });

  it('confirmPreview throws, quoting the result, when the tool did not stop for confirmation', async () => {
    const h = await createTestHarness((s) => {
      s.registerTool('x_read', { description: 'r' }, async () => ({ content: [{ type: 'text', text: '{"ok":true}' }] }));
    });
    await expect(confirmPreview(h, 'x_read', {})).rejects.toThrow(/expected x_read to stop at confirmation-required.*"ok":true/);
    await h.close();
  });

  it('callConfirmed follows a phase 1 that names a separate confirm tool', async () => {
    const h = await createTestHarness((s) => {
      registerConfirmTool(s, { name: 'x_confirm' });
      s.registerTool(
        'x_big',
        { description: 'big', inputSchema: z.object({ v: z.string(), confirmToken: z.string().optional() }) },
        async (args, ctx) => {
          const gate = await confirmWrite(ctx, {
            tool: 'x_big',
            action: 'big',
            summary: 'big',
            account: undefined,
            target: 't',
            payload: { v: args.v },
            args,
            confirmToken: args.confirmToken,
          });
          if (gate) return gate as never;
          return { content: [{ type: 'text', text: JSON.stringify({ done: args.v }) }] };
        },
      );
    });
    const preview = await confirmPreview(h, 'x_big', { v: 'z' });
    expect(preview.confirmTool).toBe('x_confirm');
    expect(JSON.parse(textOf(await callConfirmed(h, 'x_big', { v: 'z' })))).toEqual({ done: 'z' });
    await h.close();
  });

  it('ELICIT_ACCEPT / ELICIT_DECLINE drive the elicitation rail', async () => {
    calls.length = 0;
    const yes = await createTestHarness(registerSend, ELICIT_ACCEPT);
    expect(JSON.parse(textOf(await yes.callTool('x_send', { to: 'c' })))).toEqual({ sent: 'c' });
    await yes.close();
    const no = await createTestHarness(registerSend, ELICIT_DECLINE);
    await no.callTool('x_send', { to: 'd' });
    await no.close();
    expect(calls).toEqual(['c']);
  });
});

describe('textOf', () => {
  it('joins every text block and skips the rest', () => {
    expect(
      textOf({
        content: [
          { type: 'text', text: 'a' },
          { type: 'image', data: '', mimeType: 'image/png' },
          { type: 'text', text: 'b' },
        ],
      }),
    ).toBe('a\nb');
    expect(textOf({ content: [] })).toBe('');
  });
});

describe('fakeJwt', () => {
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

  it('encodes header.claims.signature as base64url', () => {
    const [h, c, s] = fakeJwt({ sub: 'u1', exp: 123 }).split('.');
    expect(decode(h!)).toEqual({ alg: 'none', typ: 'JWT' });
    expect(decode(c!)).toEqual({ sub: 'u1', exp: 123 });
    expect(s).toBe('sig');
  });

  it('takes an alg, extra header fields and a signature', () => {
    const [h, , s] = fakeJwt({}, { alg: 'RS256', header: { kid: 'k' }, signature: 'xyz' }).split('.');
    expect(decode(h!)).toEqual({ alg: 'RS256', typ: 'JWT', kid: 'k' });
    expect(s).toBe('xyz');
  });
});

describe('restoreEnvAfterEach', () => {
  process.env.MCP_UTILS_T_KEEP = 'orig';
  delete process.env.MCP_UTILS_T_NEW;
  restoreEnvAfterEach(['MCP_UTILS_T_KEEP', 'MCP_UTILS_T_NEW']);
  restoreEnvAfterEach(/^MCP_UTILS_RX_/);

  it('lets a test change the env…', () => {
    process.env.MCP_UTILS_T_KEEP = 'changed';
    process.env.MCP_UTILS_T_NEW = 'added';
    process.env.MCP_UTILS_RX_ONE = 'added';
  });

  it('…and restores it after each test', () => {
    expect(process.env.MCP_UTILS_T_KEEP).toBe('orig');
    expect(process.env.MCP_UTILS_T_NEW).toBeUndefined();
    expect(process.env.MCP_UTILS_RX_ONE).toBeUndefined();
  });

  it('exports the confirm env keys', () => {
    expect(CONFIRM_ENV_KEYS).toContain('MCP_CONFIRM_MODE');
  });

  afterAll(() => {
    delete process.env.MCP_UTILS_T_KEEP;
  });
});
