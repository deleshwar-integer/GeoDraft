import { describe, expect, it } from 'vitest';
import type { LngLat } from '../types/geo';
import { haversine, localFrame, midpoint, nearestSegment, pathLengthMeters } from './geo-math';

describe('geo-math', () => {
  it('measures one degree of latitude as about 111.2 km', () => {
    expect(haversine([0, 0], [0, 1])).toBeCloseTo(111_195, -2);
  });

  it('sums the length of a path', () => {
    const path: LngLat[] = [[0, 0], [0, 1], [0, 2]];
    expect(pathLengthMeters(path)).toBeCloseTo(2 * haversine([0, 0], [0, 1]), 3);
    expect(pathLengthMeters([[0, 0]])).toBe(0);
  });

  it('converts to local metres and back without drift', () => {
    const frame = localFrame([-87.65, 41.88]);
    const point: LngLat = [-87.6432, 41.8851];
    const [x, y] = frame.toLocal(point);
    const [lng, lat] = frame.toLngLat(x, y);
    expect(lng).toBeCloseTo(point[0], 12);
    expect(lat).toBeCloseTo(point[1], 12);
  });

  it('shrinks a degree of longitude with latitude', () => {
    const [x] = localFrame([0, 60]).toLocal([1, 60]);
    expect(x).toBeCloseTo(111_195 / 2, -2);
  });

  it('finds the segment nearest to a position', () => {
    const path: LngLat[] = [[0, 0], [0.001, 0], [0.001, 0.001]];
    expect(nearestSegment(path, [0.0005, 0.0001])?.index).toBe(0);
    expect(nearestSegment(path, [0.0011, 0.0007])?.index).toBe(1);
    expect(nearestSegment(path, [0.0005, 0])?.distance).toBeCloseTo(0, 6);
    expect(nearestSegment([[0, 0]], [0, 0])).toBeNull();
  });

  it('finds a midpoint', () => {
    expect(midpoint([0, 0], [2, 4])).toEqual([1, 2]);
  });
});
