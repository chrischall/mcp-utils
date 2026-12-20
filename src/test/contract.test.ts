import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  annotationViolations,
  annotationProblems,
  mintHintReport,
  expectMintHintContract,
  canonicalReadProblems,
  expectCanonicalReadContract,
  listRegisteredTools,
  type ListedTool,
} from './index.js';
import { briefViewParam, briefWindowParams } from '../response/index.js';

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

  it('holds a whats-status read to the same rules, and refuses a when on it', () => {
    const status = (name: string, extra: Record<string, unknown> = {}) =>
      tool(name, { domain: 'home', intent: 'whats-status', canonical: true, ...extra });
    expect(mintHintReport([status('x_status', { subject: 'id' })]).problems).toEqual([]);
    expect(mintHintReport([status('x_a'), status('x_b')]).problems).toEqual([
      'whats-status: 2 canonical tools (x_a, x_b); at most one',
    ]);
    expect(mintHintReport([status('x_status', { when: { start: 'from', end: 'to' } })]).problems).toEqual([
      'x_status: when is not allowed on "whats-status": it answers for now and has no time window',
    ]);
  });

  it('checks a switch against the served schema', () => {
    const light = (properties: Record<string, unknown>) =>
      tool('x_set_light', { domain: 'home', intent: 'turn-on-off', switch: { target: 'light', state: 'on' } }, {
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        inputSchema: { type: 'object', properties },
      });
    const args = { light: { type: 'string' }, on: { type: 'boolean' } };
    expect(mintHintReport([light({ ...args, confirmToken: { type: 'string' } })]).problems).toEqual([]);
    expect(mintHintReport([light(args)]).problems).toEqual([
      'x_set_light: switch needs a confirmToken argument on the tool — the host offers a switch only where the write previews first',
    ]);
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

describe('canonicalReadProblems', () => {
  const VIEW = { type: 'string', enum: ['compact', 'full', 'brief'] };
  const canonical = (
    name: string,
    properties: Record<string, unknown>,
    mint: Record<string, unknown> = {},
    required: string[] = [],
  ): ListedTool => ({
    ...read(name),
    inputSchema: { type: 'object', properties, required },
    _meta: { mint: { domain: 'school', intent: 'whats-due', canonical: true, ...mint } },
  });
  const ranged = canonical('x_due', { from: {}, to: {}, view: VIEW }, { when: { start: 'from', end: 'to' } });
  const standing = canonical('x_unread', { view: VIEW }, { intent: 'whats-new' });

  it('passes a good ranged read and a good standing read, and ignores every other tool', () => {
    const lookup: ListedTool = { ...read('x_get'), _meta: { mint: { domain: 'school', intent: 'lookup' } } };
    expect(canonicalReadProblems([ranged, standing, lookup, read('x_healthcheck')], { x_due: 'ranged', x_unread: 'standing' })).toEqual([]);
  });

  it('fails a canonical read with no recorded decision', () => {
    expect(canonicalReadProblems([ranged, standing], { x_due: 'ranged' })).toEqual([
      'x_unread: no recorded decision; say whether this canonical read is "ranged" or "standing"',
    ]);
  });

  it('fails a read that needs an argument the host cannot fill and offers no brief rung', () => {
    const tool = canonical(
      'x_announcements',
      { contextCodes: { type: 'array' }, view: { type: 'string', enum: ['compact', 'full'] } },
      { intent: 'whats-new' },
      ['contextCodes'],
    );
    expect(canonicalReadProblems([tool], { x_announcements: 'standing' })).toEqual([
      'x_announcements: view must be an enum that offers "brief"',
      'x_announcements: required argument "contextCodes" is one the host cannot fill (it fills only when, subject and view)',
    ]);
  });

  it('lets the arguments the host fills be required', () => {
    const tool = canonical(
      'x_due',
      { from: {}, to: {}, child: {}, view: VIEW },
      { when: { start: 'from', end: 'to' }, subject: 'child' },
      ['from', 'to', 'child', 'view'],
    );
    expect(canonicalReadProblems([tool], { x_due: 'ranged' })).toEqual([]);
  });

  it('holds the decision to the served hint', () => {
    const noWhen = canonical('x_a', { view: VIEW });
    const badWhen = canonical('x_b', { from: {}, view: VIEW }, { when: { start: 'from', end: 'until' } });
    const oneArg = canonical('x_c', { day: {}, view: VIEW }, { when: { start: 'day', end: 'day' } });
    expect(canonicalReadProblems([noWhen, badWhen, oneArg], { x_a: 'ranged', x_b: 'ranged', x_c: 'ranged' })).toEqual([
      'x_a: ranged, but its hint has no when { start, end } naming two input arguments',
      'x_b: ranged, but its hint has no when { start, end } naming two input arguments',
      'x_c: ranged, but its hint has no when { start, end } naming two input arguments',
    ]);
    expect(canonicalReadProblems([ranged], { x_due: 'standing' })).toEqual([
      'x_due: standing, but its hint declares when, so the host treats it as ranged',
    ]);
  });

  it('a whats-status read is standing, never ranged', () => {
    const status = canonical('x_status', { view: VIEW }, { intent: 'whats-status' });
    expect(canonicalReadProblems([status], { x_status: 'standing' })).toEqual([]);
    expect(canonicalReadProblems([status], { x_status: 'ranged' })).toEqual([
      'x_status: ranged, but a whats-status read has no time window; record it as "standing"',
    ]);
  });

  it('reports a decision left behind by a renamed tool, and a read with no view at all', () => {
    expect(canonicalReadProblems([canonical('x_new', {})], { x_new: 'standing', x_old: 'ranged' })).toEqual([
      'x_new: view must be an enum that offers "brief"',
      'x_old: has a recorded decision but is not a canonical read',
    ]);
  });

  it('finds brief in the schemas the shared view parameters serve', async () => {
    const tools = await listRegisteredTools((server) =>
      server.registerTool(
        'x_due',
        {
          description: 'd',
          inputSchema: z.object({ ...briefWindowParams(), view: briefViewParam(['compact', 'full']) }),
          annotations: { readOnlyHint: true, openWorldHint: true },
          _meta: { mint: { domain: 'school', intent: 'whats-due', canonical: true, when: { start: 'start', end: 'end' } } },
        },
        async () => ({ content: [] }),
      ),
    );
    expect(canonicalReadProblems(tools, { x_due: 'ranged' })).toEqual([]);
  });

  it('is opt-in: the mint hint contract says nothing about ranges', () => {
    expect(mintHintReport([standing], { prefix: 'x' }).problems).toEqual([]);
  });

  it('expectCanonicalReadContract fails with the problem list', () => {
    expect(() => expectCanonicalReadContract([standing], {})).toThrow(/x_unread: no recorded decision/);
    expect(() => expectCanonicalReadContract([standing], { x_unread: 'standing' })).not.toThrow();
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
