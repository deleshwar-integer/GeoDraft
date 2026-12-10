import { describe, expect, it } from 'vitest';
import { localFrame, nearestSegment } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { arcThrough, dedupe, radiusCurve, sketchPath, smoothCurve } from './curves';

const ORIGIN: LngLat = [-87.65, 41.88];
const frame = localFrame(ORIGIN);
const at = (x: number, y: number) => frame.toLngLat(x, y);

describe('dedupe', () => {
  it('drops points that repeat the one before them', () => {
    expect(dedupe([[1, 1], [1, 1], [2, 2], [2, 2], [1, 1]])).toEqual([[1, 1], [2, 2], [1, 1]]);
  });
});

describe('smoothCurve', () => {
  const corner = [at(0, 0), at(50, 0), at(50, 50)];

  it('returns short input unchanged', () => {
    expect(smoothCurve([at(0, 0), at(5, 5)])).toEqual([at(0, 0), at(5, 5)]);
  });

  it('keeps every clicked point as a vertex and adds points between them', () => {
    const curve = smoothCurve(corner);
    expect(curve.length).toBeGreaterThan(corner.length * 3);
    for (const point of corner) expect(curve).toContainEqual(point);
    expect(curve[0]).toEqual(corner[0]);
    expect(curve.at(-1)).toEqual(corner[2]);
  });

  it('rounds the corner instead of cutting inside it', () => {
    const curve = smoothCurve(corner).map(frame.toLocal);
    // A smooth bend through (50, 0) never leaves the box spanned by the clicks by more than a few metres.
    for (const [x, y] of curve) {
      expect(x).toBeGreaterThan(-5);
      expect(x).toBeLessThan(55);
      expect(y).toBeGreaterThan(-5);
      expect(y).toBeLessThan(55);
    }
  });

  it('stays within the point limit', () => {
    const many = Array.from({ length: 100 }, (_, i) => at(i * 10, Math.sin(i) * 5));
    expect(smoothCurve(many, 400).length).toBeLessThanOrEqual(400);
  });

  it('returns the clicks when there is no room to add points', () => {
    const many = Array.from({ length: 500 }, (_, i) => at(i * 10, Math.sin(i) * 5));
    expect(smoothCurve(many, 400)).toEqual(many);
  });
});

describe('arcThrough', () => {
  const radius = 100;
  const onCircle = (degrees: number) => at(radius * Math.cos(degrees * Math.PI / 180), radius * Math.sin(degrees * Math.PI / 180));

  function expectCircle(arc: LngLat[]) {
    for (const point of arc) {
      const [x, y] = frame.toLocal(point);
      expect(Math.hypot(x, y)).toBeCloseTo(radius, 0);
    }
  }

  it('follows a counter-clockwise circle through the middle point', () => {
    const [start, via, end] = [onCircle(0), onCircle(40), onCircle(100)];
    const arc = arcThrough(start, via, end);
    expect(arc[0]).toEqual(start);
    expect(arc.at(-1)).toEqual(end);
    expectCircle(arc);
    expect(nearestSegment(arc, via)?.distance).toBeLessThan(0.05);
  });

  it('follows a clockwise circle the long way when the middle point is on the far side', () => {
    const [start, via, end] = [onCircle(10), onCircle(-120), onCircle(-200)];
    const arc = arcThrough(start, via, end);
    expectCircle(arc);
    expect(nearestSegment(arc, via)?.distance).toBeLessThan(0.05);
    expect(arc.length).toBeGreaterThan(50);
  });

  it('keeps collinear points as a straight path', () => {
    expect(arcThrough(at(0, 0), at(10, 0), at(20, 0))).toEqual([at(0, 0), at(10, 0), at(20, 0)]);
  });
});

describe('sketchPath', () => {
  it('uses the chosen radius and bend side while preserving both endpoints', () => {
    const start: LngLat = [0, 0];
    const frame = localFrame(start);
    const end = frame.toLngLat(10, 0);
    for (const side of [1, -1] as const) {
      const arc = radiusCurve(start, end, { radius: '10', side });
      expect(arc[0]).toEqual(start);
      expect(arc.at(-1)).toEqual(end);
      for (const point of arc.slice(1, -1)) {
        const [x, y] = frame.toLocal(point);
        expect(y * side).toBeGreaterThan(0);
        expect(Math.hypot(x - 5, y + side * Math.sqrt(75))).toBeCloseTo(10, 6);
      }
    }
    expect(radiusCurve(start, end, { radius: '4', side: 1 })).toEqual([]);
  });

  const clicks = [at(0, 0), at(30, 10), at(60, 0)];

  it('keeps straight clicks as they are, without repeats', () => {
    expect(sketchPath([...clicks, clicks[2]], 'straight')).toEqual(clicks);
  });

  it('densifies smooth mode', () => {
    expect(sketchPath(clicks, 'smooth').length).toBeGreaterThan(clicks.length);
  });

  it('builds an arc from three clicks and stays straight with two', () => {
    expect(sketchPath(clicks, 'arc').length).toBeGreaterThan(8);
    expect(sketchPath(clicks.slice(0, 2), 'arc')).toEqual(clicks.slice(0, 2));
  });
});
