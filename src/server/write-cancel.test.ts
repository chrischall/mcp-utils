// mcp-utils#468: the SDK runs a cancelled call's handler to completion and only drops its reply, so a single write
// whose cancel lands after its plan's reads (warapp-mcp#1062: one queued behind a blocked main thread) must be refused
// before `execute`, gated or not. The refusal is a `not_sent` WriteCancelledError: nothing left, nothing changed.
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createTestHarness } from '../test/index.js';
import { currentCallSignal, refuseIfWriteCancelled, withCallSignal } from '../cancel/index.js';
import { MCP_TOOL_ERROR_KINDS, WriteCancelledError, errorKindOf } from '../errors/index.js';
import { defineWrite, registerWrite } from './write-batch.js';

/** A write whose plan aborts `controller` when `cancel` is set, the shape of a cancel landing after the reads. */
function cancellingWrite(name: string, controller: AbortController, executed: () => void, gate: boolean) {
  return defineWrite({
    name,
    description: 'x',
    inputSchema: z.object({ cancel: z.boolean() }),
    ...(gate ? {} : { gate: false as const }),
    plan: async (args) => {
      if (args.cancel) {
        controller.abort(new Error('caller went away'));
        await vi.waitFor(() => expect(currentCallSignal()?.aborted).toBe(true));
      }
      return { gate: { action: `${name}.do`, account: undefined, payload: { x: 1 } }, state: args };
    },
    execute: async () => {
      executed();
      return { done: true };
    },
  });
}

describe('mcp-utils#468: a cancelled single write never executes', () => {
  it('an ungated write cancelled during its plan does not execute', async () => {
    const controller = new AbortController();
    const executed = vi.fn();
    const h = await createTestHarness((s) => registerWrite(s, cancellingWrite('thing_mark', controller, executed, false)));
    const call = h.client.callTool({ name: 'thing_mark', arguments: { cancel: true } }, { signal: controller.signal });
    await expect(call).rejects.toThrow(/caller went away/);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(executed).not.toHaveBeenCalled();
    await h.close();
  });

  it('a gated write whose confirming call is cancelled during its plan does not execute', async () => {
    const preview = new AbortController();
    const confirm = new AbortController();
    const executed = vi.fn();
    let controller = preview;
    const h = await createTestHarness((s) =>
      registerWrite(
        s,
        defineWrite({
          name: 'thing_send',
          description: 'x',
          inputSchema: z.object({ n: z.number() }),
          plan: async (args) => {
            if (controller === confirm) {
              confirm.abort(new Error('caller went away'));
              await vi.waitFor(() => expect(currentCallSignal()?.aborted).toBe(true));
            }
            return { gate: { action: 'thing.send', account: undefined, payload: args }, state: args };
          },
          execute: async () => {
            executed();
            return { done: true };
          },
        }),
      ),
    );
    const first = JSON.parse(((await h.callTool('thing_send', { n: 1 })).content[0] as { text: string }).text) as { confirmToken: string };
    expect(first.confirmToken).toEqual(expect.any(String));
    controller = confirm;
    const call = h.client.callTool({ name: 'thing_send', arguments: { n: 1, confirmToken: first.confirmToken } }, { signal: confirm.signal });
    await expect(call).rejects.toThrow(/caller went away/);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(executed).not.toHaveBeenCalled();
    await h.close();
  });

  it('a write not cancelled executes as before', async () => {
    const executed = vi.fn();
    const h = await createTestHarness((s) => registerWrite(s, cancellingWrite('thing_mark', new AbortController(), executed, false)));
    await h.callTool('thing_mark', { cancel: false });
    expect(executed).toHaveBeenCalledTimes(1);
    await h.close();
  });
});

describe('refuseIfWriteCancelled and the not_sent kind', () => {
  it('throws a not_sent WriteCancelledError saying nothing was sent, only when the call is cancelled', () => {
    const c = new AbortController();
    expect(() => withCallSignal(c.signal, () => refuseIfWriteCancelled())).not.toThrow();
    expect(() => refuseIfWriteCancelled()).not.toThrow();
    c.abort();
    let thrown: unknown;
    try {
      withCallSignal(c.signal, () => refuseIfWriteCancelled());
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(WriteCancelledError);
    expect(errorKindOf(thrown)).toBe('not_sent');
    expect((thrown as Error).message).toMatch(/cancelled before anything was sent, so nothing changed/);
  });

  it('not_sent is a known kind', () => {
    expect(MCP_TOOL_ERROR_KINDS.has('not_sent')).toBe(true);
  });
});
