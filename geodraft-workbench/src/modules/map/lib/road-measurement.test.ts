import { describe, expect, it } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { measureAngle, perpendicularEnd, pickMeasurementLine } from './road-measurement';

const start: LngLat = [-88, 42];
const frame = localFrame(start);

describe('road measurement', () => {
  it('reports the angle to the nearest road and snaps a diagonal to 90 degrees', () => {
    const nearby = [frame.toLngLat(-30, 8), frame.toLngLat(30, 8)];
    const distant = [frame.toLngLat(25, -50), frame.toLngLat(25, 50)];
    const hit = pickMeasurementLine(start, [distant, nearby], 9)!;
    const { direction } = hit;
    expect(frame.toLocal(hit.point)[1]).toBeCloseTo(8, 6);
    expect(pickMeasurementLine(start, [nearby], 7)).toBeNull();
    const diagonal = frame.toLngLat(10, 10);
    expect(measureAngle(start, diagonal, direction)).toBeCloseTo(45, 6);
    const snapped = perpendicularEnd(start, diagonal, direction);
    expect(frame.toLocal(snapped)[0]).toBeCloseTo(0, 6);
    expect(frame.toLocal(snapped)[1]).toBeCloseTo(10, 6);
    expect(measureAngle(start, snapped, direction)).toBeCloseTo(90, 6);
  });

  it('requires a nearby road direction and meaningful measurement length', () => {
    expect(pickMeasurementLine(start, [[frame.toLngLat(100, -1), frame.toLngLat(100, 1)]], 9)).toBeNull();
    expect(measureAngle(start, start, [1, 0])).toBeNull();
  });
});
