import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../../shared/types/geo';
import { insideArea } from '../../../shared/lib/area';
import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { SectionArea } from '../../../../shared/sections/section-api';
import { crossesItself, divideArea, splitArea } from './divide';

const frame = localFrame([-87.9, 42.4]);
const geo = (points: Point2[]): LngLat[] => points.map(([x, y]) => frame.toLngLat(x, y));
const box: Point2[] = [[0, 0], [400, 0], [400, 300], [0, 300]];
const turned = (points: Point2[], degrees: number): Point2[] => {
  const [c, s] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
  return points.map(([x, y]) => [x * c - y * s, x * s + y * c]);
};
const L_SHAPE: Point2[] = [[0, 0], [300, 0], [300, 100], [100, 100], [100, 300], [0, 300]];
const U_SHAPE: Point2[] = [[0, 0], [300, 0], [300, 300], [200, 300], [200, 100], [100, 100], [100, 300], [0, 300]];
/** Every part measured in the same frame. */
const areaSquareMetres = (area: SectionArea) => area.reduce((total, ring) => {
  const points = ring.map(frame.toLocal);
  return total + Math.abs(points.reduce((twice, [x, y], i) => { const [px, py] = points.at(i - 1)!; return twice + px * y - x * py; }, 0)) / 2;
}, 0);
const centre = (area: SectionArea) => area[0].reduce(([x, y], point) => { const at = frame.toLocal(point); return [x + at[0] / area[0].length, y + at[1] / area[0].length]; }, [0, 0]).map(Math.round);

/** The parts cover the area once: their sizes add up, and any point inside is in exactly one of them. */
function expectWhole(area: SectionArea, parts: SectionArea[]) {
  const whole = areaSquareMetres(area);
  expect(parts.reduce((total, part) => total + areaSquareMetres(part), 0) / whole).toBeCloseTo(1, 6);
  const corners = area.flat(), [west, east] = [Math.min(...corners.map(p => p[0])), Math.max(...corners.map(p => p[0]))];
  const [south, north] = [Math.min(...corners.map(p => p[1])), Math.max(...corners.map(p => p[1]))];
  for (let i = 0; i < 20; i++) for (let k = 0; k < 20; k++) {
    const point: LngLat = [west + (east - west) * (i + 0.503) / 20, south + (north - south) * (k + 0.507) / 20];
    expect([i, k, parts.filter(part => insideArea(part, point)).length]).toEqual([i, k, insideArea(area, point) ? 1 : 0]);
  }
}

describe('divideArea', () => {
  it('divides a rectangle into four rectangles, from the north-west', () => {
    const area = [geo(box)], parts = divideArea(area, 4);
    expect(parts.map(part => [part.length, part[0].length])).toEqual([[1, 4], [1, 4], [1, 4], [1, 4]]);
    expect(parts.map(centre)).toEqual([[100, 225], [100, 75], [300, 225], [300, 75]]);
    expectWhole(area, parts);
  });
  it.each([['a rectangle', box], ['a turned one', turned(box, 33)], ['clockwise corners', [...box].reverse()], ['an L', L_SHAPE], ['a U', U_SHAPE], ['a turned U', turned(U_SHAPE, 71)]])('gives equal parts of %s', (_, points) => {
    const area = [geo(points)];
    for (const count of [2, 3, 4, 7, 12]) {
      const parts = divideArea(area, count), share = areaSquareMetres(area) / count;
      expect(parts).toHaveLength(count);
      for (const part of parts) expect(areaSquareMetres(part) / share).toBeCloseTo(1, 4);
      expectWhole(area, parts);
    }
  });
  it('keeps the corners exactly, and does not mind a repeated last one', () => {
    const ring = geo(box), parts = divideArea([[...ring, ring[0]]], 4);
    for (const corner of ring) expect(parts.flat(2).filter(point => point[0] === corner[0] && point[1] === corner[1])).toHaveLength(1);
  });
  it('divides an area of two pieces', () => {
    const area = [geo(box), geo(box.map(([x, y]) => [x + 600, y]))], parts = divideArea(area, 3);
    for (const part of parts) expect(areaSquareMetres(part) / areaSquareMetres(area) * 3).toBeCloseTo(1, 4);
    expectWhole(area, parts);
  });
});

describe('splitArea', () => {
  const split = (points: Point2[], line: Point2[]) => splitArea([geo(points)], geo(line));
  it('splits along a line with a bend, and keeps the bend in both parts', () => {
    const line: Point2[] = [[200, -50], [200, 150], [250, 350]], parts = split(box, line)!;
    expectWhole([geo(box)], parts);
    const [bend] = geo([line[1]]);
    expect(parts.map(part => part.flat().filter(point => String(point) === String(bend)).length)).toEqual([1, 1]);
    expect(parts.map(part => Math.round(areaSquareMetres(part) / 100))).toEqual([628, 572]);
  });
  it('carries on a line that ends inside', () => {
    const parts = split(box, [[100, 100], [100, 200]])!;
    expect(parts.map(part => Math.round(areaSquareMetres(part)))).toEqual([30000, 90000]);
  });
  it('puts both arms of a U on the same side', () => {
    const parts = split(U_SHAPE, [[-10, 200], [310, 200]])!;
    expect(parts.map(part => part.length)).toEqual([2, 1]);
    expectWhole([geo(U_SHAPE)], parts);
  });
  it('refuses a line that misses the area or crosses itself', () => {
    expect(split(box, [[-10, 400], [500, 400]])).toBeNull();
    expect(split(box, [[-10, 100], [500, 100], [500, 200], [200, 200], [200, -50]])).toBeNull();
    expect(split(box, [[5, 5]])).toBeNull();
    expect(split(box, [[5, 5], [5, 5]])).toBeNull();
  });
});

describe('crossesItself', () => {
  it('tells a bow tie from a square', () => {
    expect(crossesItself(geo(box), true)).toBe(false);
    expect(crossesItself(geo([box[0], box[2], box[1], box[3]]), true)).toBe(true);
    expect(crossesItself(geo([[0, 0], [10, 0], [10, 10]]), true)).toBe(false);
  });
});
