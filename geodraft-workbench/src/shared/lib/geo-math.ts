import type { LngLat } from '../types/geo';

const EARTH_RADIUS_M = 6_371_008.8;
const RADIANS = Math.PI / 180;

export type Point2 = [x: number, y: number];

/** Planar metres around an origin. Accurate over the few kilometres of a project boundary. */
export interface LocalFrame {
  toLocal(point: LngLat): Point2;
  toLngLat(x: number, y: number): LngLat;
}

export function localFrame(origin: LngLat): LocalFrame {
  const metresPerLat = EARTH_RADIUS_M * RADIANS;
  const metresPerLng = metresPerLat * Math.cos(origin[1] * RADIANS);
  return {
    toLocal: ([lng, lat]) => [(lng - origin[0]) * metresPerLng, (lat - origin[1]) * metresPerLat],
    toLngLat: (x, y) => [origin[0] + x / metresPerLng, origin[1] + y / metresPerLat],
  };
}

/** Great-circle distance between two positions, in metres. */
export function haversine([lng1, lat1]: LngLat, [lng2, lat2]: LngLat) {
  const dLat = (lat2 - lat1) * RADIANS;
  const dLng = (lng2 - lng1) * RADIANS;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * RADIANS) * Math.cos(lat2 * RADIANS) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function pathLengthMeters(points: readonly LngLat[]) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversine(points[i - 1], points[i]);
  return total;
}

function distanceToSegment([px, py]: Point2, [ax, ay]: Point2, [bx, by]: Point2) {
  const dx = bx - ax, dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** The segment of a path closest to a position: segment `index` joins points `index` and `index + 1`. */
export function nearestSegment(points: readonly LngLat[], target: LngLat) {
  if (points.length < 2) return null;
  const frame = localFrame(target);
  const here: Point2 = [0, 0];
  let best = { index: 0, distance: Infinity };
  for (let index = 0; index < points.length - 1; index++) {
    const distance = distanceToSegment(here, frame.toLocal(points[index]), frame.toLocal(points[index + 1]));
    if (distance < best.distance) best = { index, distance };
  }
  return best;
}

export function midpoint(a: LngLat, b: LngLat): LngLat {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}
