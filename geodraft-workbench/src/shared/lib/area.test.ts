import { describe, expect, it } from 'vitest';
import type { Point2 } from './geo-math';
import { changesOutside, insideArea, touchesArea } from './area';

const square: Point2[][] = [[[0, 0], [10, 0], [10, 10], [0, 10]]];
const crossing: Point2[] = [[5, 5], [8, 5], [15, 5], [20, 5]];

describe('areas', () => {
  it('knows what is inside, also with several outlines', () => {
    const two = [...square, [[20, 0], [30, 0], [30, 10], [20, 10]] as Point2[]];
    expect([[5, 5], [15, 5], [25, 5]].map(point => insideArea(two, point as Point2))).toEqual([true, false, true]);
  });
  it('finds a line that crosses without a point inside', () => {
    expect(touchesArea(square, [[-5, 5], [15, 5]])).toBe(true);
    expect(touchesArea(square, [[-5, 15], [15, 15]])).toBe(false);
  });
});

describe('changesOutside', () => {
  const outside = (before: Point2[] | null, after: Point2[] | null) => changesOutside(square, [{ before, after }]);
  it('lets the part of a crossing line that is inside change', () => {
    expect(outside(crossing, [[5, 6], [7, 6], [8, 5], [15, 5], [20, 5]])).toBe(false);
    expect(outside(crossing, [[5, 5], [8, 5], [15, 6], [20, 5]])).toBe(true);
    expect(outside([[5, 5], [6, 6]], [[5, 5], [16, 6]])).toBe(true);
  });
  it('lets a crossing line be cut in two inside, but not removed', () => {
    expect(changesOutside(square, [{ before: crossing, after: [[5, 5], [6, 5]] }, { before: null, after: [[7, 5], [15, 5], [20, 5]] }])).toBe(false);
    expect(outside(crossing, null)).toBe(true);
    expect(outside([[1, 1], [2, 2]], null)).toBe(false);
  });
  it('refuses new lines and other changes outside', () => {
    expect(outside(null, [[15, 1], [16, 1]])).toBe(true);
    const far: Point2[] = [[15, 1], [16, 1]];
    expect([outside(far, far), outside(crossing, crossing)]).toEqual([true, false]);
  });
});
