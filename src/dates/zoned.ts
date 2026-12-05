/**
 * Zone-aware wall clock ⇄ instant conversion over `Intl` (the IANA database),
 * so DST is decided per instant rather than per zone.
 *
 * Lifted from `ofw-mcp/src/timestamps.ts`, whose header asked for exactly this
 * ("should collapse into @chrischall/mcp-utils"), and deduplicating the same
 * `formatToParts` offset trick in apple-icloud (`time.ts`), band
 * (`tzOffsetMs`), harristeeter (`pharmacyPickupTime`), myersparkathleticzone,
 * simplepractice and warapp (fleet centralization 2026-12-05, code-A N13,
 * code-B A11, code-D A10).
 *
 * A hosted child runs in UTC, so anything that reads a wall time ("the event
 * starts at 18:00") or prints one for a person must name the zone explicitly.
 * A fixed offset (`-04:00`) is never a zone: it is an hour wrong for half the
 * year, which is why {@link requireIanaZone} refuses one.
 */
import { isValidTimeZone } from './index.js';

/** Wall-clock fields. `month` is 1-12. */
export interface WallParts {
  year: number;
  month: number;
  day: number;
  hour?: number;
  minute?: number;
  second?: number;
  millisecond?: number;
}

/** {@link WallParts} with every field present. */
export type FullWallParts = Required<WallParts>;

// Formatter construction dominates the cost; a listing formats hundreds.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    if (!isValidTimeZone(timeZone)) throw new RangeError(`Invalid IANA time zone: ${timeZone}`);
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      // h23 pins midnight to hour 00; some ICU builds otherwise render 24.
      hourCycle: 'h23',
    });
    formatters.set(timeZone, fmt);
  }
  return fmt;
}

/** The wall clock `instant` shows in `timeZone`. Throws `RangeError` on an unknown zone. */
export function wallPartsInZone(instant: Date, timeZone: string): FullWallParts {
  const out: Record<string, number> = {};
  for (const p of formatterFor(timeZone).formatToParts(instant)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year ?? NaN,
    month: out.month ?? NaN,
    day: out.day ?? NaN,
    hour: out.hour ?? NaN,
    minute: out.minute ?? NaN,
    second: out.second ?? NaN,
    millisecond: instant.getUTCMilliseconds(),
  };
}

function wallAsUtcMs(w: FullWallParts): number {
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second, w.millisecond);
}

/** `timeZone`'s offset from UTC at `instant`, in whole minutes (`-240` for EDT). */
export function zoneOffsetMinutes(instant: Date, timeZone: string): number {
  // The gap between the zone's wall clock and the instant IS the offset.
  return Math.round((wallAsUtcMs(wallPartsInZone(instant, timeZone)) - instant.getTime()) / 60_000);
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** A minute offset as `±HH:MM` (`-240` → `-04:00`, `0` → `+00:00`). */
export function formatUtcOffset(minutes: number): string {
  const abs = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** `timeZone`'s offset at `instant` as `±HH:MM`. */
export function offsetAt(instant: Date, timeZone: string): string {
  return formatUtcOffset(zoneOffsetMinutes(instant, timeZone));
}

const NAIVE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/;

function parseNaive(wall: string): FullWallParts {
  const m = NAIVE.exec(wall.trim());
  if (!m) {
    throw new RangeError(
      `Wall time ${JSON.stringify(wall)} must be a naive YYYY-MM-DDTHH:mm[:ss[.fff]] with no offset or Z.`,
    );
  }
  const [, y, mo, d, h, mi, s, frac] = m;
  return {
    year: Number(y),
    month: Number(mo),
    day: Number(d),
    hour: Number(h),
    minute: Number(mi),
    second: Number(s ?? '0'),
    millisecond: frac ? Number(frac.padEnd(3, '0').slice(0, 3)) : 0,
  };
}

function fill(p: WallParts): FullWallParts {
  return { hour: 0, minute: 0, second: 0, millisecond: 0, ...p };
}

/** Date.UTC silently rolls over Feb 30 / month 13 — refuse those instead. */
function assertRealWall(w: FullWallParts): void {
  const u = new Date(wallAsUtcMs(w));
  const ok =
    [w.year, w.month, w.day, w.hour, w.minute, w.second, w.millisecond].every(Number.isInteger) &&
    u.getUTCFullYear() === w.year &&
    u.getUTCMonth() === w.month - 1 &&
    u.getUTCDate() === w.day &&
    u.getUTCHours() === w.hour &&
    u.getUTCMinutes() === w.minute &&
    u.getUTCSeconds() === w.second;
  if (!ok) throw new RangeError(`Not a real calendar date/time: ${JSON.stringify(w)}`);
}

/**
 * The instant at which `timeZone`'s wall clock reads `wall` — a naive ISO
 * string (`2026-07-27T23:31:09`, `2026-07-27 18:00`) or {@link WallParts}.
 *
 * There is no closed-form inverse of the zone rules, so it guesses UTC,
 * measures the drift in that zone and corrects; two passes settle a correction
 * that itself crosses a DST change. A wall time that occurs twice (fall back)
 * resolves to one of the two; one that does not exist (spring forward) lands
 * within an hour of it, which beats dropping the value. An impossible date
 * (Feb 30), a string with an offset or `Z`, or an unknown zone throws
 * `RangeError` — rolled-over input would otherwise read as a confident wrong
 * date.
 */
export function zonedWallTimeToInstant(wall: string | WallParts, timeZone: string): Date {
  const w = typeof wall === 'string' ? parseNaive(wall) : fill(wall);
  assertRealWall(w);
  const target = wallAsUtcMs(w);
  let guess = target;
  for (let i = 0; i < 2; i += 1) {
    const drift = target - wallAsUtcMs(wallPartsInZone(new Date(guess), timeZone));
    if (drift === 0) break;
    guess += drift;
  }
  return new Date(guess);
}

/**
 * `instant` as ISO-8601 in `timeZone`'s wall clock WITH its offset
 * (`2026-07-27T23:31:09-04:00`); milliseconds appear only when non-zero.
 */
export function toIsoWithOffset(instant: Date, timeZone: string): string {
  const w = wallPartsInZone(instant, timeZone);
  const frac = w.millisecond ? `.${pad(w.millisecond, 3)}` : '';
  return (
    `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}` +
    `${frac}${formatUtcOffset(Math.round((wallAsUtcMs(w) - instant.getTime()) / 60_000))}`
  );
}

/** `instant`'s calendar date (`yyyy-MM-dd`) in `timeZone` — {@link todayIso} for any instant. */
export function isoDateInZone(instant: Date, timeZone: string): string {
  const w = wallPartsInZone(instant, timeZone);
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
}

const FIXED_OFFSET = /^(?:UTC|GMT)?\s*[+-]\s*\d/i;

/**
 * A caller-supplied zone, validated: trimmed; blank or absent → `fallback`
 * (or a `RangeError` without one); a fixed offset (`-04:00`, `UTC-5`) refused
 * as an hour wrong for half the year; an unknown name refused. Throws rather
 * than falling back on a bad value: the caller named that zone, and answering
 * in another would look right while being wrong.
 */
export function requireIanaZone(timeZone: string | undefined, fallback?: string): string {
  const requested = timeZone?.trim();
  if (!requested) {
    if (fallback === undefined) throw new RangeError('A time zone is required (an IANA name such as America/Chicago).');
    return fallback;
  }
  if (FIXED_OFFSET.test(requested)) {
    throw new RangeError(
      `Time zone "${requested}" is a fixed offset, which is an hour wrong for half the year once DST changes. ` +
        'Pass an IANA zone such as America/Chicago.',
    );
  }
  if (!isValidTimeZone(requested)) {
    throw new RangeError(
      `Time zone "${requested}" is not a recognised IANA zone. Pass one such as America/Chicago or Europe/London.`,
    );
  }
  return requested;
}
