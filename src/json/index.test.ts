import { describe, expect, it } from 'vitest';
import * as root from '../index.js';
import { asArray, asBoolean, asNumber, asRecord, asString, asStringArray, firstString, isRecord } from './index.js';

describe('isRecord / asRecord', () => {
  it('accepts plain objects only', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord('x')).toBe(false);
    expect(isRecord(undefined)).toBe(false);
  });

  it('asRecord narrows or returns undefined', () => {
    const o = { a: 1 };
    expect(asRecord(o)).toBe(o);
    expect(asRecord([1])).toBeUndefined();
    expect(asRecord(null)).toBeUndefined();
  });
});

describe('asString', () => {
  it('returns non-blank strings as given', () => {
    expect(asString('a')).toBe('a');
    expect(asString(' a ')).toBe(' a ');
  });

  it('blank is absent unless allowEmpty', () => {
    expect(asString('')).toBeUndefined();
    expect(asString('   ')).toBeUndefined();
    expect(asString('', { allowEmpty: true })).toBe('');
  });

  it('trims on request', () => {
    expect(asString('  a  ', { trim: true })).toBe('a');
    expect(asString('   ', { trim: true, allowEmpty: true })).toBe('');
  });

  it('does not coerce non-strings', () => {
    expect(asString(1)).toBeUndefined();
    expect(asString(null)).toBeUndefined();
    expect(asString({})).toBeUndefined();
  });
});

describe('asNumber', () => {
  it('accepts finite numbers only by default', () => {
    expect(asNumber(3)).toBe(3);
    expect(asNumber(0)).toBe(0);
    expect(asNumber(Number.NaN)).toBeUndefined();
    expect(asNumber(Infinity)).toBeUndefined();
    expect(asNumber('3')).toBeUndefined();
  });

  it('numericString accepts a whole numeric string, not a prefix or blank', () => {
    expect(asNumber('3.5', { numericString: true })).toBe(3.5);
    expect(asNumber(' -2 ', { numericString: true })).toBe(-2);
    expect(asNumber('3px', { numericString: true })).toBeUndefined();
    expect(asNumber('', { numericString: true })).toBeUndefined();
    expect(asNumber('0x10', { numericString: true })).toBeUndefined();
    expect(asNumber('1e400', { numericString: true })).toBeUndefined();
  });
});

describe('asBoolean', () => {
  it('accepts booleans only', () => {
    expect(asBoolean(true)).toBe(true);
    expect(asBoolean(false)).toBe(false);
    expect(asBoolean('true')).toBeUndefined();
    expect(asBoolean(1)).toBeUndefined();
  });
});

describe('asArray / asStringArray', () => {
  it('asArray is the array or empty', () => {
    const a = [1, 2];
    expect(asArray(a)).toBe(a);
    expect(asArray({ length: 1 })).toEqual([]);
    expect(asArray(undefined)).toEqual([]);
  });

  it('asStringArray keeps non-blank strings only', () => {
    expect(asStringArray(['a', '', 1, null, ' b'])).toEqual(['a', ' b']);
    expect(asStringArray('a')).toEqual([]);
  });
});

describe('firstString', () => {
  it('returns the first non-blank string', () => {
    expect(firstString(undefined, '', 2, 'x', 'y')).toBe('x');
    expect(firstString(null, ' ')).toBeUndefined();
  });
});

describe('core barrel', () => {
  it('re-exports the JSON helpers', () => {
    expect(root.isRecord).toBe(isRecord);
    expect(root.asString).toBe(asString);
    expect(root.firstString).toBe(firstString);
  });
});
