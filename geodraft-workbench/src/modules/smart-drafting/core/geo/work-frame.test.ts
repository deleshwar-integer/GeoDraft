import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../../../shared/types/geo';
import { workFrame } from './work-frame';

// From pyproj: +proj=tmerc +k=1 +ellps=WGS84, centred on the first point of each row.
const REFERENCE: [LngLat, LngLat, [number, number]][] = [
  [[-87.9061635, 42.43139715], [-87.8961635, 42.439397150000005], [822.7834381698259, 888.702413402113]],
  [[-87.9061635, 42.43139715], [-87.9561635, 42.46139715], [-4112.477819395278, 3333.6701649020283]],
  [[-87.9061635, 42.43139715], [-87.5061635, 42.131397150000005], [33072.066557090315, -33246.18145566413]],
  [[77.217, 28.632], [77.227, 28.64], [977.7460603412517, 886.6791618154813]],
  [[77.217, 28.632], [77.167, 28.662000000000003], [-4887.71041034571, 3325.9218125349753]],
  [[151.2, -33.86], [151.14999999999998, -33.83], [-4628.4210435489, 3326.46334981324]],
  [[151.2, -33.86], [151.6, -34.16], [36884.59699843191, -33349.06571753723]],
  [[18, 69.6], [17.95, 69.63], [-1943.1355749751062, 3347.508402373374]],
];

describe('work frame', () => {
  it.each(REFERENCE)('matches pyproj around %s', (origin, point, expected) => {
    const frame = workFrame(origin);
    const [x, y] = frame.toLocal(point);
    expect(Math.abs(x - expected[0])).toBeLessThan(1e-6);
    expect(Math.abs(y - expected[1])).toBeLessThan(1e-6);
    // 1e-10 degrees is about a hundredth of a millimetre.
    const [lng, lat] = frame.toLngLat([x, y]);
    expect(Math.abs(lng - point[0])).toBeLessThan(1e-10);
    expect(Math.abs(lat - point[1])).toBeLessThan(1e-10);
  });

  it('turns with the drawing grid and keeps distances', () => {
    const origin: LngLat = [-87.9, 42.4], point: LngLat = [-87.89, 42.41];
    const north = workFrame(origin).toLocal(point), turned = workFrame(origin, 0.3).toLocal(point);
    expect(Math.hypot(...turned)).toBeCloseTo(Math.hypot(...north), 6);
    expect(Math.atan2(north[1], north[0]) - Math.atan2(turned[1], turned[0])).toBeCloseTo(0.3, 10);
    const back = workFrame(origin, 0.3).toLngLat(turned);
    expect(back[0]).toBeCloseTo(point[0], 9);
    expect(back[1]).toBeCloseTo(point[1], 9);
  });
});
