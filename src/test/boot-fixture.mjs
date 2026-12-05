#!/usr/bin/env node
// A dependency-free, line-delimited JSON-RPC MCP server for the stdio boot
// kit's own tests (src/test/boot.test.ts). It needs no node_modules, so it
// boots from a copied temp dir exactly like a fleet `dist/bundle.js` does.
//
// Knobs (env): FIXTURE_TOOLS (count), FIXTURE_PAGE (tools/list page size),
// FIXTURE_MODE ('crash' | 'hang' | 'error'), FIXTURE_INSTRUCTIONS,
// FIXTURE_SECRET (non-empty → refuse to boot, for the blankEnv test).
import { createInterface } from 'node:readline';

const count = Number(process.env.FIXTURE_TOOLS ?? 3);
const page = Number(process.env.FIXTURE_PAGE ?? 0) || count + 1;
const mode = process.env.FIXTURE_MODE ?? '';

if (mode === 'crash' || (process.env.FIXTURE_SECRET ?? '') !== '') {
  process.stderr.write(mode === 'crash' ? 'boom: fixture crashed\n' : 'boom: FIXTURE_SECRET was not blanked\n');
  process.exit(3);
}
process.stderr.write('fixture listening on stdio\n');

const tools = [
  { name: 'fx_healthcheck', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, openWorldHint: true } },
  ...Array.from({ length: Math.max(0, count - 1) }, (_, i) => ({
    name: `fx_tool_${i}`,
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    annotations: { readOnlyHint: true, openWorldHint: true },
  })),
];

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim() || mode === 'hang') return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (mode === 'error') return send({ id: msg.id, error: { code: -32603, message: 'fixture refuses' } });
  if (msg.method === 'initialize') {
    return send({
      id: msg.id,
      result: {
        protocolVersion: msg.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '0.0.0' },
        ...(process.env.FIXTURE_INSTRUCTIONS ? { instructions: process.env.FIXTURE_INSTRUCTIONS } : {}),
      },
    });
  }
  if (msg.method === 'tools/list') {
    const start = Number(msg.params?.cursor ?? 0);
    const slice = tools.slice(start, start + page);
    const next = start + page < tools.length ? String(start + page) : undefined;
    return send({ id: msg.id, result: { tools: slice, ...(next ? { nextCursor: next } : {}) } });
  }
  send({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
});
