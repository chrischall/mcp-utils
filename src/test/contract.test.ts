import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  annotationViolations,
  annotationProblems,
  mintHintReport,
  expectMintHintContract,
  listRegisteredTools,
  type ListedTool,
} from './index.js';

const read = (name: string, extra: Partial<ListedTool> = {}): ListedTool => ({
  name,
  annotations: { readOnlyHint: true, openWorldHint: true },
  ...extra,
});

describe('annotationViolations', () => {
  it('is clean for a well-annotated surface', () => {
    const tools = [
      read('x_list'),
      { name: 'x_add', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } },
    ];
    expect(annotationViolations(tools)).toEqual({
      missingReadOnly: [],
      missingOpenWorld: [],
      undeclaredDestructive: [],
      destructiveReads: [],
      nonIdempotentReads: [],
      nonBooleanHints: [],
    });
    expect(annotationProblems(tools)).toEqual([]);
  });

  it('flags a missing readOnlyHint, and (the !== true rule) also demands destructiveHint on it', () => {
    // The '=== false' variant some repos used would miss the second finding:
    // an undefined readOnlyHint is a write per the spec default.
    const v = annotationViolations([{ name: 'x_mystery', annotations: { openWorldHint: true } }]);
    expect(v.missingReadOnly).toEqual(['x_mystery']);
    expect(v.undeclaredDestructive).toEqual(['x_mystery']);
  });

  it('flags a tool with no annotations at all on every rule that applies', () => {
    const v = annotationViolations([{ name: 'bare' }]);
    expect(v.missingReadOnly).toEqual(['bare']);
    expect(v.missingOpenWorld).toEqual(['bare']);
    expect(v.undeclaredDestructive).toEqual(['bare']);
  });

  it('flags a write without destructiveHint, a destructive read and a non-idempotent read', () => {
    const v = annotationViolations([
      { name: 'w', annotations: { readOnlyHint: false, openWorldHint: true } },
      { name: 'r1', annotations: { readOnlyHint: true, destructiveHint: true, openWorldHint: true } },
      { name: 'r2', annotations: { readOnlyHint: true, idempotentHint: false, openWorldHint: false } },
    ]);
    expect(v.undeclaredDestructive).toEqual(['w']);
    expect(v.destructiveReads).toEqual(['r1']);
    expect(v.nonIdempotentReads).toEqual(['r2']);
  });

  it('flags a hint that is present but not a boolean', () => {
    const v = annotationViolations([
      { name: 's', annotations: { readOnlyHint: 'true', openWorldHint: true, idempotentHint: 1 } },
    ]);
    expect(v.nonBooleanHints).toEqual(['s.readOnlyHint', 's.idempotentHint']);
    expect(v.missingReadOnly).toEqual(['s']);
  });

  it('can waive the openWorld rule and exempt named tools', () => {
    const tools = [{ name: 'a', annotations: { readOnlyHint: true } }, { name: 'b' }];
    const v = annotationViolations(tools, { requireOpenWorld: false, exempt: ['b'] });
    expect(v.missingOpenWorld).toEqual([]);
    expect(v.missingReadOnly).toEqual([]);
  });

  it('annotationProblems renders one line per finding', () => {
    expect(annotationProblems([{ name: 'bare' }])).toEqual([
      'bare: readOnlyHint must be an explicit boolean',
      'bare: openWorldHint must be an explicit boolean',
      'bare: a write (readOnlyHint !== true) must declare a boolean destructiveHint',
    ]);
  });
});

describe('mintHintReport', () => {
  const tool = (name: string, mint?: Record<string, unknown>, extra: Partial<ListedTool> = {}): ListedTool => ({
    ...read(name),
    inputSchema: { type: 'object', properties: { from: {}, to: {}, id: {} } },
    ...(mint ? { _meta: { mint } } : {}),
    ...extra,
  });

  it('passes a valid surface and groups tools by intent', () => {
    const report = mintHintReport(
      [
        tool('x_list', { domain: 'food', intent: 'whats-on', canonical: true, when: { start: 'from', end: 'to' }, aliases: ['plans'] }),
        tool('x_get', { domain: 'food', intent: 'lookup', subject: 'id' }),
        tool('x_healthcheck'),
      ],
      { prefix: 'x', domain: 'food' },
    );
    expect(report.problems).toEqual([]);
    expect(report.byIntent).toEqual({ 'whats-on': ['x_list'], lookup: ['x_get'] });
    expect(report.canonical).toEqual(['x_list']);
    expect(report.missing).toEqual([]);
  });

  it('reports validateMintHint findings, a wrong domain, prefixed aliases and missing hints', () => {
    const report = mintHintReport(
      [
        tool('x_a', { domain: 'home', intent: 'lookup', subject: 'nope', aliases: ['x_thing'] }),
        tool('x_b'),
        tool('x_w', { domain: 'food', intent: 'whats-new', canonical: true }, {
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        }),
      ],
      { prefix: 'x', domain: 'food' },
    );
    expect(report.missing).toEqual(['x_b']);
    expect(report.problems).toEqual([
      'x_a: subject "nope" is not an input argument',
      'x_a: domain "home" is not the server\'s domain "food"',
      'x_a: alias "x_thing" starts with the tool prefix "x_"',
      'x_b: no _meta.mint hint (every tool but the healthcheck joins a group)',
      'x_w: canonical needs readOnlyHint: true — the host never lets an intent tool call a write',
    ]);
  });

  it('allows at most one canonical tool per read intent', () => {
    const report = mintHintReport([
      tool('x_a', { domain: 'food', intent: 'whats-new', canonical: true }),
      tool('x_b', { domain: 'food', intent: 'whats-new', canonical: true }),
    ]);
    expect(report.problems).toEqual(['whats-new: 2 canonical tools (x_a, x_b); at most one']);
  });

  it('honours exempt, requireOnEvery:false and a custom healthcheck name', () => {
    const report = mintHintReport([tool('a'), tool('b'), tool('probe')], {
      exempt: ['a'],
      healthcheck: 'probe',
      requireOnEvery: false,
    });
    expect(report.problems).toEqual([]);
    expect(report.missing).toEqual([]);
  });

  it('expectMintHintContract fails with the problem list', () => {
    expect(() => expectMintHintContract([tool('x_b')], { prefix: 'x' })).toThrow(/no _meta\.mint hint/);
    expect(() => expectMintHintContract([tool('x_healthcheck')], { prefix: 'x' })).not.toThrow();
  });
});

describe('listRegisteredTools', () => {
  it('returns the full tools/list (annotations, inputSchema, _meta) of one or more registrars', async () => {
    const one = (server: McpServer) =>
      server.registerTool(
        'one',
        {
          description: 'd',
          inputSchema: z.object({ id: z.string() }),
          annotations: { readOnlyHint: true, openWorldHint: false },
          _meta: { mint: { domain: 'home', intent: 'lookup' } },
        },
        async () => ({ content: [] }),
      );
    const two = (server: McpServer) =>
      server.registerTool('two', { description: 'e' }, async () => ({ content: [] }));
    const tools = await listRegisteredTools([one, two]);
    expect(tools.map((t) => t.name)).toEqual(['one', 'two']);
    expect(tools[0]).toMatchObject({
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { mint: { domain: 'home', intent: 'lookup' } },
      inputSchema: { properties: { id: { type: 'string' } } },
    });
  });
});
