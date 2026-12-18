/**
 * The `view: "brief"` rung — mcp-host's context-groups brief-view contract.
 *
 * A host composing a group answer ("what's on today", "what's new") asks each
 * canonical read for `view: "brief"` and gets one line per item:
 *
 *     title — <YYYY-MM-DD | no date> — <status>
 *
 * at most {@link BRIEF_MAX} (120) characters, as `data: string[]` inside the
 * untrusted-content envelope. A line starting `-- ` is a NOTE, not an item
 * (`-- none`, `-- N of M shown`, `-- more`, `-- error: …`); the gateway drops
 * notes from the item count, then strips ONE leading `\` from every item line —
 * so a title that starts like a note (or with `\`) carries one leading `\`.
 *
 * Consolidates the copies hand-rolled in ~55 fleet repos (centralization
 * survey 2026-12-05, code-B/C/D/E "brief"): signupgenius, office-outlook,
 * jobber, crowntowncompost, microsoft-teams, infinitecampus, juggle, concur,
 * myatriumhealth, eventbrite and many more. They had drifted — status cut
 * off with no ellipsis, no title floor, a bare `--` title left unescaped,
 * control characters left in, "today" computed in UTC. `brief.test.ts` lists
 * every divergence and the behaviour picked.
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { todayIso, type UserTimeZoneOptions } from '../dates/index.js';
import { IsoDate } from '../zod/index.js';
import { UNTRUSTED_CONTENT_RULE, untrustedResult } from './untrusted.js';
import { VIEWS, describeViews, type View } from './view.js';

/** The longest line (item or note) a brief answer carries. */
export const BRIEF_MAX = 120;

/** The shortest a title is cut to before the status gives way too. */
export const BRIEF_TITLE_FLOOR = 24;

/** The single note an empty brief answer carries, so a host reads "nothing" rather than no answer. */
export const BRIEF_NONE = '-- none';

/** The last note of a brief answer when another page exists and no total is known. */
export const BRIEF_MORE = '-- more';

/** The date slot of a line whose item has no date the brief can read. */
export const NO_DATE = 'no date';

/** The `view` value naming this rung. Not one of {@link VIEWS}: brief is a spoken summary, not a projection. */
export const BRIEF_VIEW = 'brief';

/** A `view` value a brief-capable tool accepts. */
export type BriefCapableView = View | typeof BRIEF_VIEW;

/** The sentence a brief-capable `view` parameter appends to its description. */
export const BRIEF_VIEW_NOTE =
  '"brief" returns one line per item, `title — <ISO date or "no date"> — <status>`, at most 120 chars, as `data` in '
  + 'the untrusted-content envelope; a line starting `-- ` is a note (`-- none`, `-- N of M shown`, `-- more`, '
  + '`-- error: …`), and an item whose title starts `-- ` or `\\` carries one leading `\\`.';

/** `true` when a tool's `view` argument asks for the brief rung. */
export function isBriefView(view: string | undefined): boolean {
  return view === BRIEF_VIEW;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]+/g;

/**
 * Third-party text on one line: control characters dropped, whitespace runs
 * (including U+2028/2029) collapsed, trimmed. `undefined` for a non-string or
 * a value that is blank once flattened.
 */
export function briefFlat(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const out = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return out === '' ? undefined : out;
}

/**
 * One leading `\` on a title that would otherwise read as a note (`-- …`, or
 * a bare `--`, which the ` — date` tail turns into `-- — …`) or lose a
 * character to the gateway's backslash strip (`\…`).
 */
export function escapeBriefTitle(title: string): string {
  return `${title} `.startsWith('-- ') || title.startsWith('\\') ? `\\${title}` : title;
}

/**
 * `s` cut to at most `n` UTF-16 units, ending in `…` when cut. Never leaves
 * half a surrogate pair, and drops the whitespace before the ellipsis.
 */
function cut(s: string, n: number): string {
  if (s.length <= n) return s;
  let head = s.slice(0, Math.max(n - 1, 0));
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  return `${head.trimEnd()}…`;
}

/** The three slots of a brief line. */
export interface BriefLineParts {
  /** Third-party text, usually; flattened and escaped. Blank → {@link BriefLineOptions.untitled}. */
  title: string | null | undefined;
  /** A `YYYY-MM-DD` (see {@link briefDate}); absent → {@link NO_DATE}. Never cut unless it alone overflows. */
  date?: string | null | undefined;
  /** The item's state, short; flattened, and cut only once the title is at its floor. */
  status: string;
}

/** Per-call tuning for {@link briefLine}. */
export interface BriefLineOptions {
  /** The line bound. Default {@link BRIEF_MAX}. */
  max?: number;
  /** The shortest the title is cut to before the status gives way. Default {@link BRIEF_TITLE_FLOOR}. */
  titleFloor?: number;
  /** What a blank title reads as. Default `(untitled)`. */
  untitled?: string;
}

/**
 * One item as one brief line, `title — date — status`, at most `max`
 * characters cut as a WHOLE, title first: the title shortens (with `…`) until
 * the line fits; once it is at its floor the status is cut too; the date is
 * never cut, except by a last-resort cut of the whole line that keeps the
 * bound unconditional.
 */
export function briefLine(parts: BriefLineParts, opts: BriefLineOptions = {}): string {
  const max = opts.max ?? BRIEF_MAX;
  const floor = opts.titleFloor ?? BRIEF_TITLE_FLOOR;
  const title = escapeBriefTitle(briefFlat(parts.title) ?? opts.untitled ?? '(untitled)');
  const status = briefFlat(parts.status) ?? '';
  const sep = ` — ${briefFlat(parts.date) ?? NO_DATE} — `;
  const room = max - sep.length;
  if (title.length + status.length <= room) return `${title}${sep}${status}`;
  const shown = cut(title, Math.max(room - status.length, Math.min(title.length, floor)));
  return cut(`${shown}${sep}${cut(status, Math.max(room - shown.length, 1))}`, max);
}

const ISO_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;
const ZONED = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const US_DATE = /(\d{1,2})\/(\d{1,2})\/(\d{4})/;

/** An instant's calendar date in the user's zone, or {@link NO_DATE} for an invalid instant. */
function instantDate(ms: number, opts: UserTimeZoneOptions): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? NO_DATE : todayIso({ ...opts, now: d });
}

/**
 * A brief line's date slot, from whatever the upstream gave:
 *
 * - a `Date`, an epoch number (seconds, or milliseconds when that large), or
 *   an ISO string WITH a zone (`Z`, `+02:00`) is an instant, read as a
 *   calendar date in the **user's** zone — `opts.timeZone` → `MCP_USER_TZ` →
 *   the host zone, exactly like {@link todayIso}. Never UTC by accident: an
 *   evening event in New York is not tomorrow's (signupgenius did that);
 * - a zone-less `YYYY-MM-DD…` keeps the date it names, lexically (re-parsing
 *   it would shift it by the server's offset);
 * - a US `M/D/YYYY` anywhere in the string becomes `YYYY-MM-DD`;
 * - anything else is {@link NO_DATE}, never a guess.
 */
export function briefDate(value: unknown, opts: UserTimeZoneOptions = {}): string {
  if (value instanceof Date) return instantDate(value.getTime(), opts);
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return NO_DATE;
    return instantDate(value < 1e12 ? value * 1000 : value, opts);
  }
  const s = briefFlat(value);
  if (s === undefined) return NO_DATE;
  const iso = ISO_PREFIX.exec(s);
  if (iso) return /T|\d \d/.test(s) && ZONED.test(s) ? instantDate(Date.parse(s), opts) : iso[0];
  const us = US_DATE.exec(s);
  if (us) return `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
  return NO_DATE;
}

/** The two arguments {@link briefWindowParams} returns. */
export type BriefWindowParams = {
  start: z.ZodOptional<typeof IsoDate>;
  end: z.ZodOptional<typeof IsoDate>;
};

/**
 * The date range of a RANGED canonical read: two optional `YYYY-MM-DD` days,
 * both inclusive, in the caller's zone — what a host sends for "this week".
 * Spread them into the input schema and name them in the hint, or rename them
 * on the way in:
 *
 * ```ts
 * inputSchema: z.object({ ...briefWindowParams(), view: briefViewParam(['compact', 'full']) }),
 * _meta: familyMeta('whats-on', { canonical: true, when: { start: 'start', end: 'end' } }),
 * ```
 *
 * A STANDING read (everything open, unread or upcoming, whatever the window)
 * takes neither and declares no `when`.
 */
export function briefWindowParams(): BriefWindowParams {
  return {
    start: IsoDate.optional().describe('First day of the range, YYYY-MM-DD, inclusive, in your time zone. Omit for no lower bound.'),
    end: IsoDate.optional().describe('Last day of the range, YYYY-MM-DD, inclusive, in your time zone. Omit for no upper bound.'),
  };
}

/**
 * Whether an item belongs in a window of inclusive `YYYY-MM-DD` days, for a
 * read that filters in its own brief view. Pass the SAME {@link briefDate}
 * value the line prints, so the two can never disagree about the day; an
 * omitted end is open.
 *
 * An undated item ({@link NO_DATE}, blank, unreadable) is in no window: it is
 * `true` only when neither end was given. Count the undated open items a
 * window leaves out in a note ({@link briefNote}) rather than dropping them
 * silently — and filter every page the range needs, or say `-- N of M shown`.
 */
export function inBriefWindow(date: string | null | undefined, start?: string, end?: string): boolean {
  const day = briefDate(date);
  if (day === NO_DATE) return start === undefined && end === undefined;
  return (start === undefined || day >= start) && (end === undefined || day <= end);
}

/**
 * A note line: `-- ` (unless the text already starts with it) + the text
 * flattened, cut to {@link BRIEF_MAX}. Notes are never escaped — they are the
 * thing an item's escape protects.
 */
export function briefNote(text: string, max = BRIEF_MAX): string {
  const flat = briefFlat(text) ?? '';
  return cut(flat.startsWith('-- ') ? flat : `-- ${flat}`, max);
}

/** What {@link briefNotes} adds around the item lines. */
export interface BriefNotesOptions {
  /** Notes that lead the answer (e.g. `patient: Sam`, naming whose chart was read). */
  header?: readonly string[];
  /** How many items the upstream holds in all; more than shown adds `-- N of M shown`. */
  total?: number;
  /** How many items this page shows, when not every one became a line. Default: the line count. */
  shown?: number;
  /** Another page exists. Adds `-- more` when no `total` is known. */
  more?: boolean;
  /** One `-- error: …` note per part of the answer that could not be read. */
  errors?: readonly string[];
}

/**
 * The item lines with the contract's notes: header notes first; then the
 * items, or `-- none` when there are none AND nothing failed (a failed read
 * cannot know there is nothing); then `-- N of M shown` (a known total) or
 * `-- more`; then one `-- error:` note per failure.
 */
export function briefNotes(items: readonly string[], opts: BriefNotesOptions = {}): string[] {
  const errors = opts.errors ?? [];
  const out = (opts.header ?? []).map((h) => briefNote(h));
  out.push(...items);
  if (items.length === 0 && errors.length === 0) out.push(BRIEF_NONE);
  const shown = opts.shown ?? items.length;
  if (opts.total !== undefined && opts.total > shown) out.push(`-- ${shown} of ${opts.total} shown`);
  else if (opts.more) out.push(BRIEF_MORE);
  for (const e of errors) out.push(briefNote(`error: ${e}`));
  return out;
}

/** Options for {@link briefResult}: the notes, and who wrote the lines' text. */
export interface BriefResultOptions extends BriefNotesOptions {
  /**
   * Who writes the text the lines carry, as a sentence (`Event names are
   * written by the organizers.`); the envelope's note becomes it followed by
   * {@link UNTRUSTED_CONTENT_RULE}. Omit for the default untrusted note.
   */
  whoWrote?: string;
}

/**
 * A brief answer: {@link briefNotes} over the lines, inside the untrusted
 * envelope as `{ untrusted_content: true, note, data: string[] }`, minified.
 * Always wrapped, even for lines this server wrote itself — one shape for the
 * gateway to read.
 */
export function briefResult(lines: readonly string[], opts: BriefResultOptions = {}): CallToolResult {
  const data = briefNotes(lines, opts);
  return opts.whoWrote !== undefined
    ? untrustedResult(data, { note: `${opts.whoWrote} ${UNTRUSTED_CONTENT_RULE}` })
    : untrustedResult(data);
}

/**
 * The `view` parameter of a canonical read that offers the brief rung: the
 * tool's own rungs plus `brief`, described with {@link BRIEF_VIEW_NOTE} and the
 * tool's `note`. The default stays `compact` when offered, else the first rung
 * offered (a tool whose rungs are `full` and `brief`). Absent still means the
 * default — a host asks for `brief` explicitly.
 */
export function briefViewParam(
  rungs: readonly View[],
  note?: string,
): z.ZodOptional<z.ZodEnum<Record<string, string>>> {
  const ordered = VIEWS.filter((v) => rungs.includes(v));
  if (ordered.length === 0) throw new Error('briefViewParam needs at least one projection rung beside "brief"');
  const values = [...ordered, BRIEF_VIEW];
  const sentence = `${describeViews(ordered)} ${BRIEF_VIEW_NOTE}`;
  return z
    .enum(Object.fromEntries(values.map((v) => [v, v])))
    .optional()
    .describe(note ? `${sentence} ${note}` : sentence);
}
