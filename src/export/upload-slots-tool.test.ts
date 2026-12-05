import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestHarness, parseToolResult } from '../test/index.js';
import { createBlobStore } from './blob.js';
import { MAX_UPLOAD_FILES, registerUploadSlotsTool } from './index.js';

const store = () => createBlobStore({ baseUrl: 'https://mcp.example.com/b/reg-1', signingKey: 'k-0123456789abcdef' });

afterEach(() => vi.unstubAllEnvs());

async function harness(opts: Parameters<typeof registerUploadSlotsTool>[1]) {
  return createTestHarness((server) => registerUploadSlotsTool(server, opts));
}

describe('registerUploadSlotsTool', () => {
  it('registers <name> with read-only/open-world annotations and a description naming the consumers', async () => {
    const h = await harness({ name: 'svc_upload_slots', consumers: 'svc_send (`blobKey`)', store });
    const tools = await h.client.listTools();
    const t = tools.tools.find((x) => x.name === 'svc_upload_slots')!;
    expect(t).toBeDefined();
    expect(t.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true, destructiveHint: false });
    expect(t.description).toContain('svc_send (`blobKey`)');
    expect(t.description).toContain('30 minutes');
    await h.close();
  });

  it('mints one slot per file', async () => {
    const h = await harness({ name: 'svc_upload_slots', consumers: 'svc_send', store, maxBytes: 1024 });
    const res = await h.callTool('svc_upload_slots', { files: [{ filename: 'a.png' }, { filename: 'b.pdf' }] });
    expect(res.isError).toBeFalsy();
    const out = parseToolResult<{ slots: Array<{ filename: string; mimeType: string; blobKey: string; uploadUrl: string }>; maxBytes: number }>(res);
    expect(out.slots.map((s) => s.mimeType)).toEqual(['image/png', 'application/pdf']);
    expect(out.slots[0]!.blobKey).toMatch(/^uploads\//);
    expect(out.slots[0]!.uploadUrl).toContain('https://mcp.example.com/b/reg-1/');
    expect(out.maxBytes).toBe(1024);
    await h.close();
  });

  it('refuses a type outside allowedMime, naming it and what is accepted', async () => {
    const h = await harness({ name: 'svc_upload_slots', consumers: 'svc_send', store, allowedMime: ['image/png'] });
    const res = await h.callTool('svc_upload_slots', { files: [{ filename: 'a.pdf' }] });
    expect(res.isError).toBe(true);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('application/pdf');
    expect(text).toContain('image/png');
    await h.close();
  });

  it('with no blob store, refuses with the no-store hint', async () => {
    const h = await harness({ name: 'svc_upload_slots', consumers: 'svc_send', store: () => undefined, noStoreHint: 'Pass `path` instead.' });
    const res = await h.callTool('svc_upload_slots', { files: [{ filename: 'a.png' }] });
    expect(res.isError).toBe(true);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('blob store');
    expect(text).toContain('Pass `path` instead.');
    await h.close();
  });

  it('defaults to blobStoreFromEnv()', async () => {
    vi.stubEnv('MCP_BLOB_BASE_URL', 'https://mcp.example.com/b/reg-2');
    vi.stubEnv('MCP_BLOB_SIGNING_KEY', 'k-0123456789abcdef');
    const h = await harness({ name: 'svc_upload_slots', consumers: 'svc_send' });
    const res = await h.callTool('svc_upload_slots', { files: [{ filename: 'a.png' }] });
    expect(parseToolResult<{ slots: Array<{ uploadUrl: string }> }>(res).slots[0]!.uploadUrl).toContain('/b/reg-2/');
    await h.close();
  });

  it('caps the batch at MAX_UPLOAD_FILES and refuses an empty one', async () => {
    const h = await harness({ name: 'svc_upload_slots', consumers: 'svc_send', store });
    const many = Array.from({ length: MAX_UPLOAD_FILES + 1 }, (_, i) => ({ filename: `f${i}.png` }));
    expect((await h.callTool('svc_upload_slots', { files: many })).isError).toBe(true);
    expect((await h.callTool('svc_upload_slots', { files: [] })).isError).toBe(true);
    await h.close();
  });

  it('applies _meta and annotation overrides', async () => {
    const h = await harness({
      name: 'svc_upload_slots',
      consumers: 'svc_send',
      store,
      _meta: { mint: { group: 'files' } },
      annotations: { title: 'Get upload slots' },
    });
    const t = (await h.client.listTools()).tools.find((x) => x.name === 'svc_upload_slots')!;
    expect(t._meta).toEqual({ mint: { group: 'files' } });
    expect(t.annotations).toMatchObject({ title: 'Get upload slots', readOnlyHint: true });
    await h.close();
  });

  it('refuses a name that is not a tool name', () => {
    expect(() => registerUploadSlotsTool({} as never, { name: 'bad name', consumers: 'x' })).toThrow(/name/);
  });
});
