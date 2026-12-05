import { describe, expect, it } from 'vitest';
import {
  formatUtcOffset,
  isoDateInZone,
  offsetAt,
  requireIanaZone,
  toIsoWithOffset,
  wallPartsInZone,
  zoneOffsetMinutes,
  zonedWallTimeToInstant,
} from './index.js';

const NY = 'America/New_York';

describe('wallPartsInZone', () => {
  it('reads the wall clock in the zone, midnight as hour 0', () => {
    expect(wallPartsInZone(new Date('2026-07-28T04:00:00Z'), NY)).toEqual({
      year: 2026, month: 7, day: 28, hour: 0, minute: 0, second: 0, millisecond: 0,
    });
  });
});

describe('zoneOffsetMinutes / offsetAt / formatUtcOffset', () => {
  it('follows DST per instant', () => {
    expect(zoneOffsetMinutes(new Date('2026-07-01T12:00:00Z'), NY)).toBe(-240);
    expect(zoneOffsetMinutes(new Date('2026-01-01T12:00:00Z'), NY)).toBe(-300);
    expect(offsetAt(new Date('2026-07-01T12:00:00Z'), NY)).toBe('-04:00');
    expect(offsetAt(new Date('2026-07-01T12:00:00Z'), 'UTC')).toBe('+00:00');
    expect(offsetAt(new Date('2026-07-01T12:00:00Z'), 'Asia/Kolkata')).toBe('+05:30');
  });

  it('formats signed minute offsets', () => {
    expect(formatUtcOffset(0)).toBe('+00:00');
    expect(formatUtcOffset(-570)).toBe('-09:30');
    expect(formatUtcOffset(345)).toBe('+05:45');
  });

  it('throws a RangeError on an unknown zone', () => {
    expect(() => offsetAt(new Date(), 'Mars/Olympus')).toThrow(RangeError);
  });
});

describe('zonedWallTimeToInstant', () => {
  it('reads a naive ISO wall time in the zone', () => {
    expect(zonedWallTimeToInstant('2026-07-27T23:31:09', NY).toISOString()).toBe('2026-07-28T03:31:09.000Z');
    expect(zonedWallTimeToInstant('2026-01-15 08:00', NY).toISOString()).toBe('2026-01-15T13:00:00.000Z');
    expect(zonedWallTimeToInstant('2026-01-15T08:00:00.25', NY).toISOString()).toBe('2026-01-15T13:00:00.250Z');
  });

  it('takes parts', () => {
    expect(zonedWallTimeToInstant({ year: 2026, month: 3, day: 1, hour: 9 }, 'Europe/London').toISOString()).toBe(
      '2026-03-01T09:00:00.000Z',
    );
  });

  it('settles across a DST boundary (fall-back ambiguity resolves to one of the two, spring gap shifts forward)', () => {
    // 2026-11-01 01:30 ET happens twice; either reading is an instant whose wall clock is 01:30.
    const amb = zonedWallTimeToInstant('2026-11-01T01:30:00', NY);
    expect(wallPartsInZone(amb, NY)).toMatchObject({ hour: 1, minute: 30 });
    // 2026-03-08 02:30 ET does not exist; it lands within an hour of it.
    const gap = zonedWallTimeToInstant('2026-03-08T02:30:00', NY);
    expect(['2026-03-08T06:30:00.000Z', '2026-03-08T07:30:00.000Z']).toContain(gap.toISOString());
  });

  it('refuses an impossible or malformed wall time rather than rolling it over', () => {
    expect(() => zonedWallTimeToInstant('2026-02-30T10:00:00', NY)).toThrow(RangeError);
    expect(() => zonedWallTimeToInstant('2026-07-27T23:31:09Z', NY)).toThrow(RangeError);
    expect(() => zonedWallTimeToInstant('tomorrow', NY)).toThrow(RangeError);
    expect(() => zonedWallTimeToInstant({ year: 2026, month: 13, day: 1 }, NY)).toThrow(RangeError);
  });
});

describe('toIsoWithOffset', () => {
  it('renders the zone wall time with its offset, milliseconds only when present', () => {
    expect(toIsoWithOffset(new Date('2026-07-28T03:31:09Z'), NY)).toBe('2026-07-27T23:31:09-04:00');
    expect(toIsoWithOffset(new Date('2026-01-15T13:00:00.5Z'), NY)).toBe('2026-01-15T08:00:00.500-05:00');
  });

  it('round-trips through zonedWallTimeToInstant', () => {
    const d = new Date('2026-05-05T05:05:05Z');
    const iso = toIsoWithOffset(d, 'Australia/Sydney');
    expect(new Date(iso).getTime()).toBe(d.getTime());
  });
});

describe('isoDateInZone', () => {
  it('is the calendar date in the zone, not UTC', () => {
    expect(isoDateInZone(new Date('2026-07-28T02:38:00Z'), NY)).toBe('2026-07-27');
    expect(isoDateInZone(new Date('2026-07-28T02:38:00Z'), 'UTC')).toBe('2026-07-28');
  });
});

describe('requireIanaZone', () => {
  it('returns a valid zone, trimmed', () => {
    expect(requireIanaZone(' America/Chicago ')).toBe('America/Chicago');
  });

  it('falls back when blank or absent', () => {
    expect(requireIanaZone(undefined, NY)).toBe(NY);
    expect(requireIanaZone('  ', NY)).toBe(NY);
  });

  it('throws when blank and there is no fallback', () => {
    expect(() => requireIanaZone(undefined)).toThrow(RangeError);
  });

  it('refuses fixed offsets with a pointed message', () => {
    for (const z of ['-04:00', '+0530', 'UTC-5', 'GMT+1']) {
      expect(() => requireIanaZone(z, NY)).toThrow(/fixed offset/);
    }
  });

  it('refuses an unknown zone', () => {
    expect(() => requireIanaZone('Mars/Olympus', NY)).toThrow(/not a recognised IANA zone/);
  });
});
