import { describe, expect, it } from 'vitest';
import { COORDINATE_HELP, formatPoint, parseLatLng } from './coordinates';

describe('parseLatLng', () => {
  it('reads latitude then longitude, split by a comma, spaces or a semicolon', () => {
    for (const text of ['38.928053, -77.022731', '38.928053,-77.022731', '38.928053 -77.022731', ' 38.928053 ;  -77.022731 ', '38.928053,\t-77.022731']) {
      expect(parseLatLng(text)).toEqual({ point: [-77.022731, 38.928053] });
    }
  });

  it('returns the point longitude first, as the rest of the workbench keeps it', () => {
    expect(parseLatLng('42.4314, -87.9071').point).toEqual([-87.9071, 42.4314]);
  });

  it('does not guess: a place in the wrong order is read as typed', () => {
    // 38.9 as latitude is fine, and -77.02 as longitude is fine. Typed the other way round it would be Antarctica.
    expect(parseLatLng('-77.022731, 38.928053')).toEqual({ point: [38.928053, -77.022731] });
  });

  it('accepts a sign, a leading or trailing dot and whole numbers', () => {
    expect(parseLatLng('+28.632, +77.217').point).toEqual([77.217, 28.632]);
    expect(parseLatLng('5., .5').point).toEqual([0.5, 5]);
    expect(parseLatLng('0, 0').point).toEqual([0, 0]);
    expect(parseLatLng('-85, 180').point).toEqual([180, -85]);
  });

  it.each([
    [''], ['   '], ['38.9'], ['38.9, -77.0, 5'], ['38.9, abc'], ['1e2, 5'], ['0x10, 5'], ['Infinity, 5'],
    ['91, 0'], ['85.1, 0'], ['-85.1, 0'], ['0, 180.1'], ['0, -180.1'], ['38.9° -77.0°'],
  ])('refuses %j with the help message', text => {
    expect(parseLatLng(text)).toEqual({ error: COORDINATE_HELP });
  });

  it('says latitude comes first in the help message', () => {
    expect(COORDINATE_HELP).toMatch(/^Enter latitude, longitude/);
  });

  it('treats a trailing separator as nothing, not as a missing number', () => {
    expect(parseLatLng('28.6, 77.2,').point).toEqual([77.2, 28.6]);
  });
});

describe('formatPoint', () => {
  it('names each number, latitude first, to six decimal places', () => {
    expect(formatPoint([-87.9071, 42.4314])).toBe('Lat 42.431400 · Lng -87.907100');
  });
});
