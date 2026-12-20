import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  MAX_MINT_ALIASES,
  MAX_MINT_ALIAS_LENGTH,
  MINT_DOMAINS,
  MINT_HINT_KEYS,
  MINT_INTENTS,
  MINT_READ_INTENTS,
  mintMeta,
  validateMintHint,
  withMintMeta,
  type MintDomain,
  type MintHint,
  type MintIntent,
  type MintMeta,
  type MintReadIntent,
  type MintSwitch,
} from './index.js';
import * as root from '../index.js';

describe('mint vocabulary', () => {
  // These lists are mcp-host's contract (packages/core/src/mint-hints.ts,
  // MINT_HINT_DOMAINS / MINT_HINT_INTENTS; gateway intent-tools.ts READ_INTENTS).
  // A change here is a change to the host contract — never one-sided.
  it('names exactly the host contract’s domains, intents and read intents, in order', () => {
    expect([...MINT_DOMAINS]).toEqual(['school', 'home', 'work', 'family', 'health', 'money', 'travel', 'food']);
    expect([...MINT_INTENTS]).toEqual([
      'whats-new',
      'whats-due',
      'whats-on',
      'whats-status',
      'lookup',
      'turn-on-off',
      'send',
      'change',
      'other',
    ]);
    expect([...MINT_READ_INTENTS]).toEqual(['whats-new', 'whats-due', 'whats-on', 'whats-status']);
    expect([...MINT_HINT_KEYS]).toEqual(['domain', 'intent', 'canonical', 'subject', 'when', 'aliases', 'switch']);
    expect(MAX_MINT_ALIASES).toBe(8);
    expect(MAX_MINT_ALIAS_LENGTH).toBe(40);
  });

  it('derives the types from the constants', () => {
    expectTypeOf<MintDomain>().toEqualTypeOf<
      'school' | 'home' | 'work' | 'family' | 'health' | 'money' | 'travel' | 'food'
    >();
    expectTypeOf<MintIntent>().toEqualTypeOf<
      'whats-new' | 'whats-due' | 'whats-on' | 'whats-status' | 'lookup' | 'turn-on-off' | 'send' | 'change' | 'other'
    >();
    expectTypeOf<MintReadIntent>().toEqualTypeOf<'whats-new' | 'whats-due' | 'whats-on' | 'whats-status'>();
  });
});

describe('mintMeta', () => {
  const familyMeta = mintMeta('family');

  it('builds a { mint } object with the bound domain', () => {
    expect(familyMeta('lookup')).toEqual({ mint: { domain: 'family', intent: 'lookup' } });
  });

  it('carries the optional fields, in contract key order', () => {
    const meta = familyMeta('whats-on', {
      aliases: ['calendar', 'schedule'],
      when: { start: 'startDate', end: 'endDate' },
      subject: 'childId',
      canonical: true,
    });
    expect(meta).toEqual({
      mint: {
        domain: 'family',
        intent: 'whats-on',
        canonical: true,
        subject: 'childId',
        when: { start: 'startDate', end: 'endDate' },
        aliases: ['calendar', 'schedule'],
      },
    });
    expect(Object.keys(meta.mint)).toEqual(['domain', 'intent', 'canonical', 'subject', 'when', 'aliases']);
  });

  it('omits fields passed as undefined rather than emitting undefined keys', () => {
    const meta = familyMeta('lookup', { aliases: undefined, subject: undefined });
    expect(Object.keys(meta.mint)).toEqual(['domain', 'intent']);
  });

  it('copies aliases and when, so a shared constant cannot be mutated through a hint', () => {
    const ALIASES = ['saved homes'];
    const WHEN = { start: 'since', end: 'until' };
    const meta = mintMeta('home')('lookup', { aliases: ALIASES, when: WHEN });
    meta.mint.aliases!.push('x');
    meta.mint.when!.start = 'y';
    expect(ALIASES).toEqual(['saved homes']);
    expect(WHEN).toEqual({ start: 'since', end: 'until' });
  });

  it('carries switch after the other keys, as a copy without undefined or extra fields', () => {
    const SWITCH = { target: 'device', state: 'action', on: 'turnOn', off: 'turnOff' };
    const meta = mintMeta('home')('turn-on-off', { switch: SWITCH, aliases: ['lights'] });
    expect(Object.keys(meta.mint)).toEqual(['domain', 'intent', 'aliases', 'switch']);
    expect(meta.mint.switch).toEqual(SWITCH);
    meta.mint.switch!.target = 'x';
    expect(SWITCH.target).toBe('device');

    const bool = mintMeta('home')('turn-on-off', { switch: { target: 'device', state: 'on', on: undefined, off: undefined } });
    expect(Object.keys(bool.mint.switch!)).toEqual(['target', 'state']);
    expect(Object.keys(mintMeta('home')('turn-on-off', { switch: undefined }).mint)).toEqual(['domain', 'intent']);
    expectTypeOf(bool.mint.switch).toEqualTypeOf<MintSwitch | undefined>();
    // @ts-expect-error — a switch names its state argument too
    mintMeta('home')('turn-on-off', { switch: { target: 'device' } });
  });

  it('types the domain narrowly and fits the SDK’s _meta: Record<string, unknown>', () => {
    const meta = mintMeta('home')('lookup');
    expectTypeOf(meta).toEqualTypeOf<MintMeta<'home'>>();
    expectTypeOf(meta.mint.domain).toEqualTypeOf<'home'>();
    expectTypeOf(meta).toMatchTypeOf<Record<string, unknown>>();
    // @ts-expect-error — not a contract domain
    mintMeta('garden');
    // @ts-expect-error — not a contract intent
    mintMeta('home')('teleport');
    // @ts-expect-error — canonical is `true` or absent
    mintMeta('home')('whats-new', { canonical: false });
  });

  it('produces hints validateMintHint accepts', () => {
    const meta = mintMeta('school')('whats-due', {
      canonical: true,
      subject: 'observeeId',
      when: { start: 'startDate', end: 'endDate' },
      aliases: ['homework'],
    });
    expect(validateMintHint(meta.mint)).toEqual([]);
  });
});

describe('withMintMeta', () => {
  const hint = mintMeta('work')('send');

  it('returns the hint alone when there is no existing _meta', () => {
    expect(withMintMeta(undefined, hint)).toEqual({ mint: { domain: 'work', intent: 'send' } });
  });

  it('keeps the other _meta keys and does not mutate the input', () => {
    const existing = { 'ui/resourceUri': 'ui://x', other: 1 };
    const merged = withMintMeta(existing, hint);
    expect(merged).toEqual({ 'ui/resourceUri': 'ui://x', other: 1, mint: { domain: 'work', intent: 'send' } });
    expect(existing).toEqual({ 'ui/resourceUri': 'ui://x', other: 1 });
  });

  it('replaces an existing mint key outright (one tool, one hint)', () => {
    const merged = withMintMeta({ mint: { domain: 'home', intent: 'lookup', aliases: ['a'] } }, hint);
    expect(merged.mint).toEqual({ domain: 'work', intent: 'send' });
  });
});

describe('validateMintHint', () => {
  const FULL: MintHint = {
    domain: 'school',
    intent: 'whats-due',
    canonical: true,
    subject: 'observeeId',
    when: { start: 'startDate', end: 'endDate' },
    aliases: ['homework', 'assignments'],
  };

  it('accepts the full contract shape and the minimal one', () => {
    expect(validateMintHint(FULL)).toEqual([]);
    expect(validateMintHint({ domain: 'home', intent: 'other' })).toEqual([]);
  });

  it('refuses a non-object', () => {
    for (const raw of [undefined, null, 'school', 7, [], ['school']]) {
      expect(validateMintHint(raw), JSON.stringify(raw)).toEqual(['mint hint must be an object']);
    }
  });

  it('requires a contract domain and intent', () => {
    expect(validateMintHint({})).toEqual([
      'domain is missing (one of school, home, work, family, health, money, travel, food)',
      'intent is missing (one of whats-new, whats-due, whats-on, whats-status, lookup, turn-on-off, send, change, other)',
    ]);
    expect(validateMintHint({ domain: 'garden', intent: 'teleport' })).toEqual([
      'domain "garden" is not one of school, home, work, family, health, money, travel, food',
      'intent "teleport" is not one of whats-new, whats-due, whats-on, whats-status, lookup, turn-on-off, send, change, other',
    ]);
  });

  it('flags keys the contract does not name (the host never copies them)', () => {
    expect(validateMintHint({ domain: 'food', intent: 'lookup', vendor: 'x', group: 'y' })).toEqual([
      'unknown key "vendor" (the host ignores it)',
      'unknown key "group" (the host ignores it)',
    ]);
  });

  it('canonical is true or absent, and only on a read intent', () => {
    expect(validateMintHint({ domain: 'home', intent: 'whats-new', canonical: false })).toEqual([
      'canonical must be true or absent',
    ]);
    expect(validateMintHint({ domain: 'home', intent: 'lookup', canonical: true })).toEqual([
      'canonical is only meaningful on a read intent (whats-new, whats-due, whats-on, whats-status), not "lookup"',
    ]);
  });

  it('canonical needs a read-only tool when the caller says what the tool is', () => {
    const hint = { domain: 'home', intent: 'whats-new', canonical: true };
    expect(validateMintHint(hint, { readOnly: true })).toEqual([]);
    expect(validateMintHint(hint, { readOnly: false })).toEqual([
      'canonical needs readOnlyHint: true — the host never lets an intent tool call a write',
    ]);
  });

  it('subject is a non-empty string', () => {
    expect(validateMintHint({ domain: 'home', intent: 'lookup', subject: '' })).toEqual([
      'subject must be a non-empty string (an argument name)',
    ]);
    expect(validateMintHint({ domain: 'home', intent: 'lookup', subject: 7 })).toEqual([
      'subject must be a non-empty string (an argument name)',
    ]);
  });

  it('when is exactly { start, end }, both non-empty strings', () => {
    expect(validateMintHint({ domain: 'home', intent: 'lookup', when: 'since' })).toEqual([
      'when must be { start, end } (argument names)',
    ]);
    expect(validateMintHint({ domain: 'home', intent: 'lookup', when: { start: 'since' } })).toEqual([
      'when.end must be a non-empty string (an argument name)',
    ]);
    expect(validateMintHint({ domain: 'home', intent: 'lookup', when: { start: 1, end: 'b', tz: 'UTC' } })).toEqual([
      'when.start must be a non-empty string (an argument name)',
      'when has unknown key "tz" (the host ignores it)',
    ]);
  });

  it('whats-status is canonical-capable, with a subject', () => {
    const { mint } = mintMeta('home')('whats-status', { canonical: true, subject: 'system', aliases: ['hot tub'] });
    expect(validateMintHint(mint, { readOnly: true, inputProperties: { system: {}, view: {} } })).toEqual([]);
  });

  it('refuses any when on whats-status, canonical or not, as one problem', () => {
    const refusal = 'when is not allowed on "whats-status": it answers for now and has no time window';
    const when = { start: 'from', end: 'to' };
    expect(validateMintHint({ domain: 'home', intent: 'whats-status', canonical: true, when })).toEqual([refusal]);
    expect(validateMintHint({ domain: 'home', intent: 'whats-status', when }, { inputProperties: {} })).toEqual([refusal]);
    expect(validateMintHint({ domain: 'home', intent: 'whats-status', when: 'now' })).toEqual([refusal]);
  });

  it('subject and when must name real input properties when the caller passes them', () => {
    const props = { observeeId: {}, startDate: {}, endDate: {} };
    expect(validateMintHint(FULL, { inputProperties: props })).toEqual([]);
    expect(
      validateMintHint(
        { domain: 'school', intent: 'whats-due', subject: 'kid', when: { start: 'from', end: 'endDate' } },
        { inputProperties: props },
      ),
    ).toEqual([
      'subject "kid" is not an input argument',
      'when.start "from" is not an input argument',
    ]);
  });

  it('aliases: a non-empty array of at most 8 lowercase strings, each 1–40 chars', () => {
    expect(validateMintHint({ domain: 'home', intent: 'lookup', aliases: 'homes' })).toEqual([
      'aliases must be an array of strings',
    ]);
    expect(validateMintHint({ domain: 'home', intent: 'lookup', aliases: [] })).toEqual([
      'aliases is empty — omit it instead',
    ]);
    expect(
      validateMintHint({ domain: 'home', intent: 'lookup', aliases: Array.from({ length: 9 }, (_, i) => `a${i}`) }),
    ).toEqual(['aliases has 9 entries; at most 8']);
    expect(
      validateMintHint({ domain: 'home', intent: 'lookup', aliases: ['Homes', '', 'x'.repeat(41), 3] }),
    ).toEqual([
      'alias "Homes" must be lowercase',
      'alias "" must be 1–40 characters',
      `alias "${'x'.repeat(41)}" must be 1–40 characters`,
      'aliases[3] must be a string',
    ]);
  });

  describe('switch', () => {
    const hint = (sw: unknown, extra: Record<string, unknown> = {}) => ({
      domain: 'home',
      intent: 'turn-on-off',
      switch: sw,
      ...extra,
    });
    const BOOL = { target: 'device', state: 'on' };
    const ENUM = { target: 'device', state: 'action', on: 'turnOn', off: 'turnOff' };
    const device = { type: 'string', enum: ['Hot tub', 'Porch light'] };
    const confirmToken = { type: 'string' };
    const boolProps = { device, on: { type: 'boolean' }, confirmToken };
    const enumProps = { device, action: { type: 'string', enum: ['turnOn', 'turnOff', 'toggle'] }, confirmToken };

    it('accepts a boolean state and an enum state on a gated write', () => {
      expect(validateMintHint(hint(BOOL), { readOnly: false, inputProperties: boolProps })).toEqual([]);
      expect(validateMintHint(hint(ENUM), { readOnly: false, inputProperties: enumProps })).toEqual([]);
      expect(validateMintHint(hint(BOOL))).toEqual([]);
      expect(validateMintHint(hint(ENUM))).toEqual([]);
    });

    it('reads through a nullable state schema', () => {
      const nullable = (s: unknown) => ({ anyOf: [s, { type: 'null' }] });
      expect(validateMintHint(hint(BOOL), { inputProperties: { ...boolProps, on: nullable(boolProps.on) } })).toEqual([]);
      expect(validateMintHint(hint(BOOL), { inputProperties: { ...boolProps, on: { type: ['boolean', 'null'] } } })).toEqual([]);
      expect(
        validateMintHint(hint(ENUM), { inputProperties: { ...enumProps, action: nullable(enumProps.action) } }),
      ).toEqual([]);
    });

    it('is an object naming two different arguments, with no other key', () => {
      for (const raw of ['device', null, ['device', 'on'], true]) {
        expect(validateMintHint(hint(raw)), JSON.stringify(raw)).toEqual([
          'switch must be { target, state, on?, off? } (argument names, and the two values of a state that is not a boolean)',
        ]);
      }
      expect(validateMintHint(hint({ target: '' }))).toEqual([
        'switch.target must be a non-empty string (an argument name)',
        'switch.state must be a non-empty string (an argument name)',
      ]);
      expect(validateMintHint(hint({ target: 'on', state: 'on' }))).toEqual([
        'switch.target and switch.state must name two different arguments',
      ]);
      expect(validateMintHint(hint({ ...BOOL, toggle: 'x' }))).toEqual([
        'switch has unknown key "toggle" (the host ignores it)',
      ]);
    });

    it('target and state must name real input properties when the caller passes them', () => {
      expect(validateMintHint(hint({ target: 'name', state: 'power' }), { inputProperties: boolProps })).toEqual([
        'switch.target "name" is not an input argument',
        'switch.state "power" is not an input argument',
      ]);
    });

    it('is refused as one problem on any intent but turn-on-off', () => {
      for (const intent of ['whats-status', 'lookup', 'change']) {
        expect(validateMintHint({ domain: 'home', intent, switch: { target: 1 } })).toEqual([
          `switch is only allowed on "turn-on-off", not "${intent}"`,
        ]);
      }
      // A missing or unknown intent is its own problem already.
      expect(validateMintHint({ domain: 'home', intent: 'teleport', switch: BOOL })).toHaveLength(1);
    });

    it('is refused on a read-only tool', () => {
      expect(validateMintHint(hint(BOOL), { readOnly: true, inputProperties: boolProps })).toEqual([
        'switch is not allowed with readOnlyHint: true — turning something on or off is a write',
      ]);
    });

    it('on and off come together, are non-empty strings, and differ', () => {
      const together = 'switch.on and switch.off come together: give both or neither';
      expect(validateMintHint(hint({ ...BOOL, on: 'turnOn' }))).toEqual([together]);
      expect(validateMintHint(hint({ ...BOOL, off: 'turnOff' }))).toEqual([together]);
      expect(validateMintHint(hint({ ...ENUM, on: '', off: true }))).toEqual([
        'switch.on must be a non-empty string (a value of the state argument)',
        'switch.off must be a non-empty string (a value of the state argument)',
      ]);
      expect(validateMintHint(hint({ ...ENUM, off: 'turnOn' }))).toEqual(['switch.on and switch.off must differ']);
    });

    it('a boolean state takes no on/off', () => {
      const props = { ...boolProps, action: { type: 'boolean' } };
      expect(validateMintHint(hint(ENUM), { inputProperties: props })).toEqual([
        'switch.state "action" is a boolean, so switch.on and switch.off must be absent',
      ]);
    });

    it('an enum state requires on/off, and both must be in it', () => {
      const bare = { target: 'device', state: 'action' };
      expect(validateMintHint(hint(bare), { inputProperties: enumProps })).toEqual([
        'switch.state "action" is an enum of strings, so switch.on and switch.off are required',
      ]);
      expect(validateMintHint(hint({ ...bare, on: 'on', off: 'turnOff' }), { inputProperties: enumProps })).toEqual([
        'switch.on "on" is not one of the values of "action" (turnOn, turnOff, toggle)',
      ]);
    });

    it('refuses a state whose schema is neither a boolean nor an enum of strings', () => {
      for (const action of [{ type: 'string' }, { type: 'number' }, {}]) {
        expect(validateMintHint(hint(ENUM), { inputProperties: { ...enumProps, action } })).toEqual([
          'switch.state "action" must be a boolean or an enum of strings',
        ]);
      }
    });

    it('needs a confirmToken argument', () => {
      expect(validateMintHint(hint(BOOL), { inputProperties: { device, on: { type: 'boolean' } } })).toEqual([
        'switch needs a confirmToken argument on the tool — the host offers a switch only where the write previews first',
      ]);
    });

    it('never names confirmToken as its target or state: the host fills that one itself', () => {
      const fills = (key: string) => `switch.${key} must not be confirmToken — the host fills that argument itself`;
      expect(validateMintHint(hint({ target: 'confirmToken', state: 'on' }), { inputProperties: boolProps })).toEqual([
        fills('target'),
      ]);
      expect(validateMintHint(hint({ target: 'device', state: 'confirmToken' }))).toEqual([fills('state')]);
    });

    it('never names the subject argument as its target or state: the host fills each argument once', () => {
      expect(validateMintHint(hint(BOOL, { subject: 'on' }), { readOnly: false, inputProperties: boolProps })).toEqual([
        'switch.state "on" is also the subject: the host fills each argument once',
      ]);
      expect(validateMintHint(hint(ENUM, { subject: 'device' }), { readOnly: false, inputProperties: enumProps })).toEqual([
        'switch.target "device" is also the subject: the host fills each argument once',
      ]);
    });
  });

  it('agrees with the host’s rule that a bad field is reported alone', () => {
    expect(validateMintHint({ domain: 'home', intent: 'teleport', aliases: ['ok'] })).toEqual([
      'intent "teleport" is not one of whats-new, whats-due, whats-on, whats-status, lookup, turn-on-off, send, change, other',
    ]);
  });
});

describe('packaging', () => {
  it('is published as the ./mint subpath and re-exported from the zero-dep core barrel', () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as {
      exports: Record<string, { import: string; types: string }>;
    };
    expect(pkg.exports['./mint']).toEqual({ import: './dist/mint/index.js', types: './dist/mint/index.d.ts' });
    expect(root.mintMeta).toBe(mintMeta);
    expect(root.validateMintHint).toBe(validateMintHint);
    expect(root.withMintMeta).toBe(withMintMeta);
    expect(root.MINT_DOMAINS).toBe(MINT_DOMAINS);
  });

  it('imports nothing outside the module (dependency-free)', () => {
    const src = readFileSync(join(import.meta.dirname, 'index.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*import\s/m);
  });
});
