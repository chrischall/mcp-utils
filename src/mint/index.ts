/**
 * `@chrischall/mcp-utils/mint` — the `_meta.mint` context-group hints a fleet
 * MCP publishes on each tool for mcp-host (context-groups spec, D4).
 *
 * The hints are bookkeeping: which canonical group a tool belongs to
 * (`domain`), which question it answers (`intent`), whether it is the one
 * read an intent tool may call for that intent (`canonical`), the NAMES
 * of the tool's own subject and date-range arguments (`subject`, `when`), and,
 * on a write that turns a plain device on or off, the names of its device and
 * on/off arguments (`switch`).
 * They never widen what a tool may do. To any other client they are inert: one
 * extra `_meta` key.
 *
 * Consolidates the copy ~79 fleet repos restated in `src/tools/hints.ts`
 * (juggle, ofw, skylight, alexa, redfin, teams, outlook, MAH, insync, …): the
 * `MintIntent` union, the `MintHint` interface and a `<domain>Meta(intent,
 * extra)` factory, plus the DOMAINS / INTENTS / CANONICAL_INTENTS / KEYS
 * tables every `hints.test.ts` re-declared. Those repos restated it "rather
 * than imported" because the contract lives in mcp-host; this package is the
 * neutral place to hold it.
 *
 * The vocabulary matches mcp-host EXACTLY — `packages/core/src/mint-hints.ts`
 * (`MINT_HINT_DOMAINS`, `MINT_HINT_INTENTS`, `mintHintSchema`: aliases ≤ 8,
 * each 1–40 chars and lowercase; `canonical` is `true` or absent; `when` is
 * `{ start, end }`; `switch` is `{ target, state, on?, off? }`) and `packages/gateway/src/intent-tools.ts` (`READ_INTENTS`;
 * a canonical read also needs `readOnlyHint: true`). Change both sides
 * together, never one.
 *
 * Zero dependencies (no zod): it is in the core barrel and on its own
 * `/mint` subpath.
 */

/** The eight canonical groups, in the host's order. */
export const MINT_DOMAINS = ['school', 'home', 'work', 'family', 'health', 'money', 'travel', 'food'] as const;
/** One canonical group. */
export type MintDomain = (typeof MINT_DOMAINS)[number];

/**
 * The questions a tool answers (or the kind of change it makes), in the host's
 * order. `whats-on` is what is planned in a range; `whats-status` is what is
 * on or off right now, so it never takes a `when`.
 */
export const MINT_INTENTS = [
  'whats-new',
  'whats-due',
  'whats-on',
  'whats-status',
  'lookup',
  'turn-on-off',
  'send',
  'change',
  'other',
] as const;
/** One hint intent. */
export type MintIntent = (typeof MINT_INTENTS)[number];

/** The read intents a group's intent tool answers — the only intents `canonical` means anything on. */
export const MINT_READ_INTENTS = ['whats-new', 'whats-due', 'whats-on', 'whats-status'] as const;
/** One read intent. */
export type MintReadIntent = (typeof MINT_READ_INTENTS)[number];

/** Every key the host copies out of `_meta.mint`, in contract order; any other key is dropped. */
export const MINT_HINT_KEYS = ['domain', 'intent', 'canonical', 'subject', 'when', 'aliases', 'switch'] as const;

/** At most this many aliases (host `MAX_MINT_HINT_ALIASES`). */
export const MAX_MINT_ALIASES = 8;
/** Each alias at most this many characters (host `MAX_MINT_HINT_ALIAS_LENGTH`). */
export const MAX_MINT_ALIAS_LENGTH = 40;

/** The names of a tool's arguments taking the start and end of a date range. */
export type MintWhen = { start: string; end: string };

/**
 * How a `turn-on-off` write is called to switch one device, so a host can offer
 * the switch and build the call itself. `target` and `state` are the NAMES of
 * the arguments taking the device and whether it should be on. A boolean state
 * needs no more (`true` is on); one that is an enum of strings also gives the
 * VALUES meaning on and off (`turnOn` / `turnOff`).
 *
 * An author's opt-in, for something harmless and reversible by the same call: a
 * light, a plug, a pump. NEVER put it on a tool that works a lock, a garage
 * door, an alarm or a car door, nor on a set-point (a temperature, a
 * brightness): those keep `turn-on-off` or `change` with no `switch`, and the
 * host does not offer them. The target's enum holds every plain device and no
 * other (a tool that takes both kinds lists only the plain ones); a tool that
 * cannot build that list publishes no enum and no `switch` for that run. No
 * check can tell a lock from a lamp, so this one is on the author.
 */
export type MintSwitch = { target: string; state: string; on?: string; off?: string };

/**
 * One tool's `_meta.mint`. `subject`, `when` and `switch` name THIS tool's own
 * input arguments (the host fills them), never a person's or a device's name. A type alias, not an
 * interface, so it fits the SDK's `_meta: Record<string, unknown>`.
 */
export type MintHint<D extends MintDomain = MintDomain> = {
  domain: D;
  intent: MintIntent;
  /** Present (true) on the one read per intent a group's intent tool may call. */
  canonical?: true;
  /** The name of the argument that takes the person's subject (e.g. a child id). */
  subject?: string;
  /** The names of the arguments taking a date range. Never on `whats-status`, which answers for now. */
  when?: MintWhen;
  /** Words a person might use: lowercase, at most 8, each 1–40 chars. */
  aliases?: string[];
  /** The arguments that switch a plain device. Only on a gated `turn-on-off` write; see {@link MintSwitch}. */
  switch?: MintSwitch;
};

/** The optional fields of a hint — what a `mintMeta` builder takes after the intent. */
export type MintHintExtra = Omit<MintHint, 'domain' | 'intent'>;

/** The `_meta` fragment carrying a hint: `{ mint: MintHint }`. */
export type MintMeta<D extends MintDomain = MintDomain> = { mint: MintHint<D> };

/** A hint builder bound to one domain, as `mintMeta(domain)` returns. */
export type MintMetaBuilder<D extends MintDomain> = (
  intent: MintIntent,
  extra?: { [K in keyof MintHintExtra]?: MintHintExtra[K] | undefined },
) => MintMeta<D>;

/**
 * A `_meta` builder for one domain — the fleet's `familyMeta` / `homeMeta` /
 * `workMeta` in one line:
 *
 * ```ts
 * export const familyMeta = mintMeta('family');
 * server.registerTool('x_list_events', { …, _meta: familyMeta('whats-on', { canonical: true }) }, cb);
 * ```
 *
 * Keys come out in contract order; an extra passed as `undefined` is omitted
 * (never an `undefined` key); `when`, `aliases` and `switch` are copied, so a
 * shared constant cannot be mutated through a hint. It does not validate —
 * run {@link validateMintHint} in a test over `tools/list`.
 */
export function mintMeta<D extends MintDomain>(domain: D): MintMetaBuilder<D> {
  return (intent, extra = {}) => {
    const mint: MintHint<D> = { domain, intent };
    if (extra.canonical !== undefined) mint.canonical = extra.canonical;
    if (extra.subject !== undefined) mint.subject = extra.subject;
    if (extra.when !== undefined) mint.when = { start: extra.when.start, end: extra.when.end };
    if (extra.aliases !== undefined) mint.aliases = [...extra.aliases];
    if (extra.switch !== undefined) {
      const { target, state, on, off } = extra.switch;
      mint.switch = { target, state, ...(on !== undefined ? { on } : {}), ...(off !== undefined ? { off } : {}) };
    }
    return { mint };
  };
}

/**
 * `existing` `_meta` with `hint`'s `mint` key set — for a tool whose `_meta`
 * already carries other keys. Never mutates `existing`; an existing `mint`
 * key is replaced outright (one tool, one hint).
 */
export function withMintMeta(
  existing: Record<string, unknown> | undefined,
  hint: MintMeta,
): Record<string, unknown> & MintMeta {
  return { ...existing, mint: hint.mint };
}

/** What {@link validateMintHint} may check beyond the hint itself. */
export interface ValidateMintHintOptions {
  /**
   * The tool's `inputSchema.properties`: `subject`, `when.*`, `switch.target`
   * and `switch.state` must name one of them, and a `switch` is checked against
   * its state argument's schema and needs a `confirmToken` beside it.
   */
  inputProperties?: Record<string, unknown>;
  /** The tool's `annotations.readOnlyHint`: a canonical hint on a non-read-only tool is refused by the host, and a `switch` is never a read. */
  readOnly?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isArgName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * What a state argument's JSON Schema takes: whether it accepts a boolean, and
 * the strings its `enum` / `const` offers — `anyOf` / `oneOf` branches included,
 * so a nullable argument reads as what it wraps.
 */
function stateValues(schema: unknown): { boolean: boolean; strings: string[] } {
  if (!isPlainObject(schema)) return { boolean: false, strings: [] };
  const types: unknown[] = Array.isArray(schema.type) ? schema.type : [schema.type];
  const offered: unknown[] = [...(Array.isArray(schema.enum) ? schema.enum : []), ...('const' in schema ? [schema.const] : [])];
  const branches = [schema.anyOf, schema.oneOf].flatMap((b) => (Array.isArray(b) ? b.map(stateValues) : []));
  return {
    boolean: types.includes('boolean') || offered.some((v) => typeof v === 'boolean') || branches.some((b) => b.boolean),
    strings: [...offered.filter((v): v is string => typeof v === 'string'), ...branches.flatMap((b) => b.strings)],
  };
}

/**
 * Every way `hint` (a tool's `_meta.mint` value) falls short of the host
 * contract, as human-readable lines; `[]` when it is valid. The host drops an
 * invalid field alone and silently, so a hint test asserting
 * `validateMintHint(t._meta?.mint, …)` equals `[]` is the only place the
 * mistake surfaces. Stricter than the host's projection where a field would
 * be pointless: `domain` and `intent` are required (a hint without them joins
 * no group), an empty `aliases` array is reported, and so is a `when` on
 * `whats-status`, which has no time window. A `switch` the host could not use
 * is reported too: on another intent or a read, naming `confirmToken` or the
 * subject's argument as its target or state (the host fills each argument
 * once), or (given `inputProperties`) with on/off values its state argument
 * does not take, or no `confirmToken`.
 */
export function validateMintHint(hint: unknown, options: ValidateMintHintOptions = {}): string[] {
  if (!isPlainObject(hint)) return ['mint hint must be an object'];
  const problems: string[] = [];
  const { inputProperties, readOnly } = options;
  const names = (list: readonly string[]) => list.join(', ');

  for (const key of Object.keys(hint)) {
    if (!(MINT_HINT_KEYS as readonly string[]).includes(key)) problems.push(`unknown key "${key}" (the host ignores it)`);
  }

  if (hint.domain === undefined) problems.push(`domain is missing (one of ${names(MINT_DOMAINS)})`);
  else if (!(MINT_DOMAINS as readonly unknown[]).includes(hint.domain)) {
    problems.push(`domain ${JSON.stringify(hint.domain)} is not one of ${names(MINT_DOMAINS)}`);
  }

  const intentValid = (MINT_INTENTS as readonly unknown[]).includes(hint.intent);
  if (hint.intent === undefined) problems.push(`intent is missing (one of ${names(MINT_INTENTS)})`);
  else if (!intentValid) problems.push(`intent ${JSON.stringify(hint.intent)} is not one of ${names(MINT_INTENTS)}`);

  if ('canonical' in hint) {
    if (hint.canonical !== true) problems.push('canonical must be true or absent');
    else {
      if (intentValid && !(MINT_READ_INTENTS as readonly unknown[]).includes(hint.intent)) {
        problems.push(
          `canonical is only meaningful on a read intent (${names(MINT_READ_INTENTS)}), not ${JSON.stringify(hint.intent)}`,
        );
      }
      if (readOnly === false) {
        problems.push('canonical needs readOnlyHint: true — the host never lets an intent tool call a write');
      }
    }
  }

  const checkArg = (label: string, value: unknown) => {
    if (!isArgName(value)) problems.push(`${label} must be a non-empty string (an argument name)`);
    else if (inputProperties && !Object.hasOwn(inputProperties, value)) {
      problems.push(`${label} ${JSON.stringify(value)} is not an input argument`);
    }
  };

  if ('subject' in hint) checkArg('subject', hint.subject);

  if ('when' in hint && hint.intent === 'whats-status') {
    problems.push('when is not allowed on "whats-status": it answers for now and has no time window');
  } else if ('when' in hint) {
    const when = hint.when;
    if (!isPlainObject(when)) problems.push('when must be { start, end } (argument names)');
    else {
      checkArg('when.start', when.start);
      checkArg('when.end', when.end);
      for (const key of Object.keys(when)) {
        if (key !== 'start' && key !== 'end') problems.push(`when has unknown key "${key}" (the host ignores it)`);
      }
    }
  }

  if ('aliases' in hint) {
    const aliases = hint.aliases;
    if (!Array.isArray(aliases)) problems.push('aliases must be an array of strings');
    else if (aliases.length === 0) problems.push('aliases is empty — omit it instead');
    else {
      if (aliases.length > MAX_MINT_ALIASES) {
        problems.push(`aliases has ${aliases.length} entries; at most ${MAX_MINT_ALIASES}`);
      }
      aliases.forEach((alias: unknown, i) => {
        if (typeof alias !== 'string') problems.push(`aliases[${i}] must be a string`);
        else if (alias.length < 1 || alias.length > MAX_MINT_ALIAS_LENGTH) {
          problems.push(`alias ${JSON.stringify(alias)} must be 1–${MAX_MINT_ALIAS_LENGTH} characters`);
        } else if (alias !== alias.toLowerCase()) problems.push(`alias ${JSON.stringify(alias)} must be lowercase`);
      });
    }
  }

  if ('switch' in hint && intentValid && hint.intent !== 'turn-on-off') {
    problems.push(`switch is only allowed on "turn-on-off", not ${JSON.stringify(hint.intent)}`);
  } else if ('switch' in hint) {
    const sw = hint.switch;
    if (!isPlainObject(sw)) {
      problems.push(
        'switch must be { target, state, on?, off? } (argument names, and the two values of a state that is not a boolean)',
      );
    } else {
      if (readOnly === true) {
        problems.push('switch is not allowed with readOnlyHint: true — turning something on or off is a write');
      }
      checkArg('switch.target', sw.target);
      checkArg('switch.state', sw.state);
      if (isArgName(sw.target) && sw.target === sw.state) {
        problems.push('switch.target and switch.state must name two different arguments');
      }
      for (const key of ['target', 'state'] as const) {
        if (sw[key] === 'confirmToken') {
          problems.push(`switch.${key} must not be confirmToken — the host fills that argument itself`);
        }
        if (isArgName(sw[key]) && isArgName(hint.subject) && sw[key] === hint.subject) {
          problems.push(`switch.${key} ${JSON.stringify(sw[key])} is also the subject: the host fills each argument once`);
        }
      }

      const { on, off } = sw;
      const given = [on, off].filter((v) => v !== undefined).length;
      if (given === 1) problems.push('switch.on and switch.off come together: give both or neither');
      else if (given === 2) {
        for (const [key, value] of [['on', on], ['off', off]] as const) {
          if (!isArgName(value)) problems.push(`switch.${key} must be a non-empty string (a value of the state argument)`);
        }
        if (isArgName(on) && on === off) problems.push('switch.on and switch.off must differ');
      }

      if (inputProperties && isArgName(sw.state) && Object.hasOwn(inputProperties, sw.state)) {
        const state = JSON.stringify(sw.state);
        const takes = stateValues(inputProperties[sw.state]);
        if (takes.boolean) {
          if (given > 0) problems.push(`switch.state ${state} is a boolean, so switch.on and switch.off must be absent`);
        } else if (takes.strings.length === 0) {
          problems.push(`switch.state ${state} must be a boolean or an enum of strings`);
        } else if (given === 0) {
          problems.push(`switch.state ${state} is an enum of strings, so switch.on and switch.off are required`);
        } else {
          for (const [key, value] of [['on', on], ['off', off]] as const) {
            if (isArgName(value) && !takes.strings.includes(value)) {
              problems.push(`switch.${key} ${JSON.stringify(value)} is not one of the values of ${state} (${names(takes.strings)})`);
            }
          }
        }
      }
      if (inputProperties && !Object.hasOwn(inputProperties, 'confirmToken')) {
        problems.push(
          'switch needs a confirmToken argument on the tool — the host offers a switch only where the write previews first',
        );
      }
      for (const key of Object.keys(sw)) {
        if (!['target', 'state', 'on', 'off'].includes(key)) {
          problems.push(`switch has unknown key "${key}" (the host ignores it)`);
        }
      }
    }
  }

  return problems;
}
