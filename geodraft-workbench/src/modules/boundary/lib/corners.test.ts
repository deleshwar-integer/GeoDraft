import { describe, expect, it } from 'vitest';
import { cornersError, formatCorners, parseCorners, tryParseCorners } from './corners';

const SQUARE = '-87.91447709, 42.42523131\n-87.91447709, 42.43569187\n-87.89952885, 42.43569187\n-87.89952885, 42.42523131';

describe('parseCorners', () => {
  it('reads one longitude, latitude pair per line', () => {
    expect(parseCorners(SQUARE)).toEqual([[-87.91447709, 42.42523131], [-87.91447709, 42.43569187], [-87.89952885, 42.43569187], [-87.89952885, 42.42523131]]);
  });

  it('tolerates blank lines, Windows line ends and spacing', () => {
    expect(parseCorners('\n 1,2 \r\n\r\n3 ,4\r\n 5, 6\n')).toEqual([[1, 2], [3, 4], [5, 6]]);
  });

  it('drops a last line that repeats the first, since the ring closes itself', () => {
    expect(parseCorners('0,0\n0,1\n1,1\n0,0')).toEqual([[0, 0], [0, 1], [1, 1]]);
  });

  it('names the line at fault, counting blank lines', () => {
    expect(() => parseCorners('0,0\n\n1;1\n2,2')).toThrow('line 3');
    expect(() => parseCorners('0,0\n1,1\n2')).toThrow('line 3');
    expect(() => parseCorners('0,0\n1,1,5\n2,2')).toThrow('line 2');
    expect(() => parseCorners('0,0\n1,\n2,2')).toThrow('line 2');
  });

  it('rejects text, hex and exponent forms that Number() would accept', () => {
    for (const bad of ['a, b', '0x10, 1', '1e2, 1', 'Infinity, 1', '1, NaN']) {
      expect(() => parseCorners(`0,0\n0,1\n${bad}`), bad).toThrow(/valid longitude, latitude pair on line 3/);
    }
  });

  it('rejects coordinates outside the globe', () => {
    expect(() => parseCorners('0,0\n0,1\n181,1')).toThrow('line 3');
    expect(() => parseCorners('0,0\n0,1\n1,90.5')).toThrow('line 3');
    expect(parseCorners('180,90\n-180,-90\n0,0')).toHaveLength(3);
  });

  it('needs three distinct corners', () => {
    expect(() => parseCorners('')).toThrow(/three corners/);
    expect(() => parseCorners('0,0\n1,1')).toThrow(/three corners/);
    expect(() => parseCorners('0,0\n1,1\n0,0')).toThrow(/three corners/);
  });
});

describe('tryParseCorners and cornersError', () => {
  it('stay quiet for blank text and explain unfinished text', () => {
    expect(tryParseCorners('')).toBeNull();
    expect(cornersError('  \n')).toBe('');
    expect(cornersError('1,2\n3,4')).toMatch(/three corners/);
    expect(cornersError(SQUARE)).toBe('');
    expect(tryParseCorners(SQUARE)).toHaveLength(4);
  });
});

describe('formatCorners', () => {
  it('writes 8 places and leaves the closing point out', () => {
    expect(formatCorners([[1, 2], [3.123456789, 4], [5, 6], [1, 2]])).toBe('1.00000000, 2.00000000\n3.12345679, 4.00000000\n5.00000000, 6.00000000');
  });

  it('round-trips through the parser', () => {
    expect(parseCorners(formatCorners(parseCorners(SQUARE)))).toEqual(parseCorners(SQUARE));
  });

  it('keeps an open ring whole', () => {
    expect(formatCorners([[0, 0], [0, 1], [1, 1]]).split('\n')).toHaveLength(3);
  });
});
