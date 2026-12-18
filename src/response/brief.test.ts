import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as root from '../index.js';
import {
  BRIEF_MAX,
  BRIEF_MORE,
  BRIEF_NONE,
  BRIEF_TITLE_FLOOR,
  BRIEF_VIEW,
  BRIEF_VIEW_NOTE,
  NO_DATE,
  briefDate,
  briefFlat,
  briefLine,
  briefNote,
  briefNotes,
  briefResult,
  briefViewParam,
  briefWindowParams,
  escapeBriefTitle,
  inBriefWindow,
  isBriefView,
} from './brief.js';
import { createViewKit } from './view.js';
import { UNTRUSTED_CONTENT_NOTE, UNTRUSTED_CONTENT_RULE } from './untrusted.js';

/*
 * The mcp-host `view: "brief"` contract, hand-rolled in ~55 fleet repos
 * (centralization survey 2026-12-05, code-B/C/D/E "brief"). Copies read for
 * this kit: signupgenius `tools/brief.ts`, office-outlook `tools/_hints.ts`,
 * jobber `brief.ts`, crowntowncompost `brief.ts`, microsoft-teams
 * `tools/changes.ts`, infinitecampus `view.ts`, juggle `tools/hints.ts`,
 * concur `tools/hints.ts`, myatriumhealth `brief.ts`, eventbrite `brief.ts`.
 *
 * Divergences between the copies, and which behaviour this kit picked:
 *
 * 1. Cutting. concur and microsoft-teams cut ONLY the title (teams has no title
 *    floor, so a long status pushes the title to nothing; concur then slices
 *    the whole line with no ellipsis, so the STATUS is silently truncated);
 *    MHLB / hellofresh `.slice(0, 120)` the whole line with no ellipsis.
 *    infinitecampus cuts the whole tail (date included) once the title hits
 *    its floor. PICKED: the signupgenius / outlook / juggle / jobber / MAH rule
 *    — title first down to a 24-char floor, then the status, every cut ending
 *    in `…`, the date never cut, and a final whole-line cut only as a last
 *    resort (a pathological date string) so the 120 bound is unconditional.
 * 2. Escaping. Most copies escape a title starting `-- ` or `\`. signupgenius
 *    and eventbrite also escape a bare `--` title (the ` — date` tail would
 *    turn it into `-- — …`, which reads as a note); the others do not.
 *    PICKED: escape the bare `--` too.
 * 3. Flattening. Most copies collapse `\s+`; concur also strips control
 *    characters (`\x00-\x1f\x7f`); crowntown, jobber, infinitecampus and MAH
 *    flatten nothing, so a title with a newline breaks the one-line rule.
 *    PICKED: strip control characters AND collapse whitespace, on the title,
 *    the status and every note.
 * 4. Blank titles. `(untitled)` (juggle, teams, MAH, signupgenius),
 *    `(no subject)` (outlook), or nothing at all (crowntown, jobber, concur:
 *    the line starts ` — `). PICKED: `(untitled)`, overridable.
 * 5. Dates. signupgenius computed "today" and epoch dates in UTC
 *    (`toISOString().slice(0, 10)`), so an evening event in the US read as the
 *    next day. PICKED: an instant (epoch, Date, ISO with a zone) is read in
 *    the USER's zone via `todayIso` (MCP_USER_TZ → host zone); a zone-less
 *    `YYYY-MM-DD…` keeps the date it names (re-parsing it would shift it);
 *    US `M/D/YYYY` is converted (MAH, insync); anything else is `no date`.
 * 6. `-- none` beside errors. concur emits `-- none` AND the `-- error:` notes
 *    when every read failed; teams emits only the errors. PICKED: teams —
 *    `-- none` claims there is nothing, which a failed read cannot know.
 * 7. Paging notes. `-- N of M shown` (crowntown, juggle, ofw), `-- more`
 *    (outlook, which has no total). PICKED: both; a known total wins.
 * 8. Envelope. crowntown answers bare newline-joined text for lines it wrote
 *    itself; every other copy wraps the lines in the untrusted envelope as
 *    `data: string[]`. PICKED: always wrap — one shape for the gateway.
 * 9. Note length. Only concur cut a note to 120. PICKED: every note is cut.
 */

const parse = (r: { content: Array<{ type: string; text?: string }> }): unknown => JSON.parse(r.content[0]!.text!);

describe('constants', () => {
  it('pins the contract values', () => {
    expect(BRIEF_MAX).toBe(120);
    expect(BRIEF_TITLE_FLOOR).toBe(24);
    expect(BRIEF_NONE).toBe('-- none');
    expect(BRIEF_MORE).toBe('-- more');
    expect(NO_DATE).toBe('no date');
    expect(BRIEF_VIEW).toBe('brief');
  });

  it('is exported from the root barrel', () => {
    expect(root.briefLine).toBe(briefLine);
    expect(root.briefResult).toBe(briefResult);
    expect(root.BRIEF_MAX).toBe(120);
  });
});

describe('briefFlat', () => {
  it('collapses whitespace and strips control characters', () => {
    expect(briefFlat('  a\n\tb\u0000c d  ')).toBe('a b c d');
  });
  it('is undefined for blank or non-string input', () => {
    expect(briefFlat('  \n ')).toBeUndefined();
    expect(briefFlat(undefined)).toBeUndefined();
    expect(briefFlat(42)).toBeUndefined();
  });
});

describe('escapeBriefTitle', () => {
  it('escapes a title that starts like a note, a bare --, or a backslash', () => {
    expect(escapeBriefTitle('-- none')).toBe('\\-- none');
    expect(escapeBriefTitle('--')).toBe('\\--');
    expect(escapeBriefTitle('\\x')).toBe('\\\\x');
  });
  it('leaves everything else alone', () => {
    expect(escapeBriefTitle('--x')).toBe('--x');
    expect(escapeBriefTitle('a -- b')).toBe('a -- b');
  });
});

describe('briefLine', () => {
  it('builds `title — date — status`', () => {
    expect(briefLine({ title: 'Dentist', date: '2026-12-05', status: 'confirmed' })).toBe(
      'Dentist — 2026-12-05 — confirmed',
    );
  });

  it('writes "no date" for a missing date and (untitled) for a blank title', () => {
    expect(briefLine({ title: '  ', date: null, status: 'open' })).toBe('(untitled) — no date — open');
    expect(briefLine({ title: undefined, status: 'open' }, { untitled: '(no subject)' })).toBe(
      '(no subject) — no date — open',
    );
  });

  it('flattens the title and the status onto one line', () => {
    expect(briefLine({ title: 'a\nb', date: '2026-01-01', status: 'x\ty' })).toBe('a b — 2026-01-01 — x y');
  });

  it('escapes a title that would read as a note (divergence 2)', () => {
    expect(briefLine({ title: '-- none', status: 's' })).toBe('\\-- none — no date — s');
    expect(briefLine({ title: '--', status: 's' })).toBe('\\-- — no date — s');
  });

  it('cuts the title first, with an ellipsis, keeping the status whole (divergence 1)', () => {
    const line = briefLine({ title: 'T'.repeat(200), date: '2026-12-05', status: 'confirmed' });
    expect(line).toHaveLength(BRIEF_MAX);
    expect(line.endsWith(' — 2026-12-05 — confirmed')).toBe(true);
    expect(line).toContain('…');
  });

  it('stops the title at its floor and then cuts the status', () => {
    const line = briefLine({ title: 'T'.repeat(200), date: '2026-12-05', status: 'S'.repeat(200) });
    expect(line).toHaveLength(BRIEF_MAX);
    const [title, date, status] = line.split(' — ');
    expect(title).toHaveLength(BRIEF_TITLE_FLOOR);
    expect(title!.endsWith('…')).toBe(true);
    expect(date).toBe('2026-12-05');
    expect(status!.endsWith('…')).toBe(true);
  });

  it('keeps a short title whole when only the status is long', () => {
    const line = briefLine({ title: 'Short', date: '2026-12-05', status: 'S'.repeat(200) });
    expect(line.startsWith('Short — 2026-12-05 — S')).toBe(true);
    expect(line).toHaveLength(BRIEF_MAX);
  });

  it('keeps the escape when an escaped title is cut', () => {
    const line = briefLine({ title: `-- ${'x'.repeat(200)}`, status: 'ok' });
    expect(line.startsWith('\\-- x')).toBe(true);
    expect(line).toHaveLength(BRIEF_MAX);
  });

  it('honours a custom max and title floor', () => {
    const line = briefLine({ title: 'T'.repeat(50), status: 'S'.repeat(50) }, { max: 60, titleFloor: 10 });
    expect(line).toHaveLength(60);
    expect(line.split(' — ')[0]).toHaveLength(10);
  });

  it('never exceeds max, even with a pathological date', () => {
    const line = briefLine({ title: 'T', date: 'D'.repeat(300), status: 's' });
    expect(line).toHaveLength(BRIEF_MAX);
    expect(line.endsWith('…')).toBe(true);
  });

  it('does not split a surrogate pair when cutting', () => {
    const line = briefLine({ title: '😀'.repeat(100), status: 'ok' });
    expect(line.length).toBeLessThanOrEqual(BRIEF_MAX);
    expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
});

describe('briefDate', () => {
  it('keeps the date a zone-less ISO string names', () => {
    expect(briefDate('2026-11-08')).toBe('2026-11-08');
    expect(briefDate('2026-11-08 23:30:00')).toBe('2026-11-08');
    expect(briefDate('2026-11-08T23:30')).toBe('2026-11-08');
  });

  it('reads an instant in the USER time zone, not UTC (signupgenius bug, divergence 5)', () => {
    // 02:00 UTC on the 9th is still the evening of the 8th in New York.
    const tz = { timeZone: 'America/New_York' };
    expect(briefDate('2026-11-09T02:00:00Z', tz)).toBe('2026-11-08');
    expect(briefDate('2026-11-09T02:00:00+00:00', tz)).toBe('2026-11-08');
    expect(briefDate(Date.UTC(2026, 10, 9, 2) / 1000, tz)).toBe('2026-11-08'); // epoch seconds
    expect(briefDate(Date.UTC(2026, 10, 9, 2), tz)).toBe('2026-11-08'); // epoch ms
    expect(briefDate(new Date(Date.UTC(2026, 10, 9, 2)), tz)).toBe('2026-11-08');
  });

  it('reads MCP_USER_TZ when no zone is passed', () => {
    expect(briefDate('2026-11-09T02:00:00Z', { env: { MCP_USER_TZ: 'America/Los_Angeles' } })).toBe('2026-11-08');
    expect(briefDate('2026-11-09T02:00:00Z', { env: { MCP_USER_TZ: 'Asia/Tokyo' } })).toBe('2026-11-09');
  });

  it('converts a US M/D/YYYY date', () => {
    expect(briefDate('3/7/2026')).toBe('2026-03-07');
    expect(briefDate('Due 12/25/2026 at noon')).toBe('2026-12-25');
  });

  it('is "no date" for anything it cannot read', () => {
    expect(briefDate(undefined)).toBe(NO_DATE);
    expect(briefDate(null)).toBe(NO_DATE);
    expect(briefDate('')).toBe(NO_DATE);
    expect(briefDate('soon')).toBe(NO_DATE);
    expect(briefDate(0)).toBe(NO_DATE);
    expect(briefDate(Number.NaN)).toBe(NO_DATE);
    expect(briefDate(new Date('nope'))).toBe(NO_DATE);
    expect(briefDate('2026-13-45T99:00:00Z')).toBe(NO_DATE);
    expect(briefDate({})).toBe(NO_DATE);
  });
});

describe('briefNote', () => {
  it('prefixes, flattens and cuts a note', () => {
    expect(briefNote('error: bad\nthing')).toBe('-- error: bad thing');
    const long = briefNote('x'.repeat(300));
    expect(long).toHaveLength(BRIEF_MAX);
    expect(long.startsWith('-- x')).toBe(true);
    expect(long.endsWith('…')).toBe(true);
  });
  it('does not double the prefix', () => {
    expect(briefNote('-- more')).toBe('-- more');
  });
});

describe('briefNotes', () => {
  it('answers an empty list with -- none', () => {
    expect(briefNotes([])).toEqual([BRIEF_NONE]);
  });

  it('passes items through with nothing to add', () => {
    expect(briefNotes(['a', 'b'])).toEqual(['a', 'b']);
  });

  it('adds -- N of M shown for a partial page', () => {
    expect(briefNotes(['a', 'b'], { total: 5 })).toEqual(['a', 'b', '-- 2 of 5 shown']);
    expect(briefNotes(['a', 'b'], { total: 2 })).toEqual(['a', 'b']);
    expect(briefNotes(['a'], { shown: 3, total: 10 })).toEqual(['a', '-- 3 of 10 shown']);
  });

  it('adds -- more when there is another page with no total (and a total wins)', () => {
    expect(briefNotes(['a'], { more: true })).toEqual(['a', BRIEF_MORE]);
    expect(briefNotes(['a'], { more: true, total: 4 })).toEqual(['a', '-- 1 of 4 shown']);
  });

  it('adds one -- error: note per failure, and no -- none beside them (divergence 6)', () => {
    expect(briefNotes([], { errors: ['inbox could not be read'] })).toEqual(['-- error: inbox could not be read']);
    expect(briefNotes(['a'], { errors: ['x\ny'] })).toEqual(['a', '-- error: x y']);
  });

  it('puts leading notes (a header such as -- patient:) first', () => {
    expect(briefNotes([], { header: ['patient: Sam'] })).toEqual(['-- patient: Sam', BRIEF_NONE]);
  });
});

describe('briefResult', () => {
  it('wraps the lines in the untrusted envelope as data, minified', () => {
    const r = briefResult(['a — no date — s'], { whoWrote: 'Titles are written by organizers.' });
    expect(r.content[0]!.text).not.toContain('\n');
    expect(parse(r)).toEqual({
      untrusted_content: true,
      note: `Titles are written by organizers. ${UNTRUSTED_CONTENT_RULE}`,
      data: ['a — no date — s'],
    });
  });

  it('uses the default note without whoWrote, and applies the notes', () => {
    expect(parse(briefResult([], {}))).toEqual({ untrusted_content: true, note: UNTRUSTED_CONTENT_NOTE, data: [BRIEF_NONE] });
    expect((parse(briefResult(['a'], { more: true })) as { data: string[] }).data).toEqual(['a', BRIEF_MORE]);
    expect((parse(briefResult(['a'])) as { data: string[] }).data).toEqual(['a']);
  });
});

describe('briefViewParam', () => {
  it('adds brief to the rungs, compact staying the default', () => {
    const p = briefViewParam(['compact', 'full']);
    expect(p.parse(undefined)).toBeUndefined();
    expect(p.parse('brief')).toBe('brief');
    expect(p.parse('full')).toBe('full');
    expect(() => p.parse('raw')).toThrow();
    expect(p.description).toContain('"compact" (default)');
    expect(p.description).toContain(BRIEF_VIEW_NOTE);
  });

  it('appends the tool note', () => {
    expect(briefViewParam(['compact', 'full'], 'Items are visits.').description).toMatch(/Items are visits\.$/);
  });

  it('accepts a tool whose only other rung is full (remind, signupgenius)', () => {
    const p = briefViewParam(['full']);
    expect(p.parse('brief')).toBe('brief');
    expect(() => p.parse('compact')).toThrow();
    expect(p.description).toContain('"full" (default)');
  });

  it('rejects an empty rung list', () => {
    expect(() => briefViewParam([])).toThrow();
  });

  it('isBriefView', () => {
    expect(isBriefView('brief')).toBe(true);
    expect(isBriefView('compact')).toBe(false);
    expect(isBriefView(undefined)).toBe(false);
  });
});

describe('briefWindowParams', () => {
  const schema = z.object(briefWindowParams());

  it('is two optional ISO dates', () => {
    expect(schema.parse({})).toEqual({});
    expect(schema.parse({ start: '2026-12-01', end: '2026-12-31' })).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(() => schema.parse({ start: '12/01/2026' })).toThrow();
    expect(() => schema.parse({ end: '2026-02-30' })).toThrow();
  });

  it("says both ends are inclusive days in the caller's zone, on the wrapper a host reads", () => {
    const { start, end } = briefWindowParams();
    for (const p of [start, end]) {
      expect(p.description).toMatch(/inclusive/);
      expect(p.description).toMatch(/your time zone/);
      expect(p.description).toContain('YYYY-MM-DD');
    }
  });
});

describe('inBriefWindow', () => {
  const inWeek = (date: string | null | undefined) => inBriefWindow(date, '2026-12-14', '2026-12-20');

  it('includes both ends and nothing beyond them', () => {
    expect(['2026-12-13', '2026-12-14', '2026-12-17', '2026-12-20', '2026-12-21'].map(inWeek)).toEqual([
      false, true, true, true, false,
    ]);
    expect(inBriefWindow('2026-12-14', '2026-12-14', '2026-12-14')).toBe(true);
  });

  it('leaves an omitted end open', () => {
    expect(inBriefWindow('2026-12-13', '2026-12-14')).toBe(false);
    expect(inBriefWindow('2030-01-01', '2026-12-14')).toBe(true);
    expect(inBriefWindow('2020-01-01', undefined, '2026-12-20')).toBe(true);
    expect(inBriefWindow('2026-12-21', undefined, '2026-12-20')).toBe(false);
  });

  it('keeps an undated item only when no window was asked for', () => {
    for (const undated of [NO_DATE, undefined, null, '']) {
      expect(inWeek(undated)).toBe(false);
      expect(inBriefWindow(undated, '2026-12-14')).toBe(false);
      expect(inBriefWindow(undated)).toBe(true);
    }
  });

  it('judges the date the line prints: a late evening is still its own day', () => {
    // 2026-12-21T01:30Z is 20 December in New York.
    const printed = briefDate('2026-12-21T01:30:00Z', { timeZone: 'America/New_York' });
    expect(inWeek(printed)).toBe(true);
    expect(briefLine({ title: 'Concert', date: printed, status: 'going' })).toContain('2026-12-20');
  });
});

describe('createViewKit brief rung (opt-in)', () => {
  it('leaves a kit that does not opt in unchanged', () => {
    const kit = createViewKit(['compact', 'full']);
    expect(() => kit.viewArg().parse('brief')).toThrow();
    expect(kit.isBrief('brief')).toBe(false);
    expect(kit.views).toEqual(['compact', 'full']);
  });

  it('adds brief to viewArg and binds whoWrote when opted in', () => {
    const kit = createViewKit(['compact', 'full'], { brief: { whoWrote: 'Subjects are written by senders.' } });
    expect(kit.viewArg().parse('brief')).toBe('brief');
    expect(kit.viewArg('Lists messages.').description).toContain(BRIEF_VIEW_NOTE);
    expect(kit.isBrief('brief')).toBe(true);
    expect(kit.views).toEqual(['compact', 'full']);
    expect(parse(kit.briefResult([], { more: false }))).toEqual({
      untrusted_content: true,
      note: `Subjects are written by senders. ${UNTRUSTED_CONTENT_RULE}`,
      data: [BRIEF_NONE],
    });
  });

  it('accepts brief: true with the default note', () => {
    const kit = createViewKit(['compact', 'full'], { brief: true });
    expect(kit.isBrief('brief')).toBe(true);
    expect((parse(kit.briefResult(['a'])) as { note: string }).note).toBe(UNTRUSTED_CONTENT_NOTE);
  });

  it('viewResponse still answers compact for brief (the tool branches on isBrief first)', () => {
    const kit = createViewKit(['compact', 'full'], { brief: true });
    expect(parse(kit.viewResponse('brief', { a: 1 }))).toEqual({ a: 1 });
  });
});
