import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';

export function pickMeasurementLine(start: LngLat, paths: readonly LngLat[][], toleranceMetres: number): { direction: Point2; point: LngLat } | null {
  const frame = localFrame(start);
  let nearest = toleranceMetres;
  let hit: { direction: Point2; point: LngLat } | null = null;
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const [ax, ay] = frame.toLocal(path[i - 1]);
      const [bx, by] = frame.toLocal(path[i]);
      const dx = bx - ax;
      const dy = by - ay;
      const length = Math.hypot(dx, dy);
      if (length < 0.01) continue;
      const ux = dx / length;
      const uy = dy / length;
      const along = Math.max(0, Math.min(length, -ax * ux - ay * uy));
      const distance = Math.hypot(ax + along * ux, ay + along * uy);
      if (distance >= nearest) continue;
      nearest = distance;
      hit = { direction: [ux, uy], point: frame.toLngLat(ax + along * ux, ay + along * uy) };
    }
  }
  return hit;
}

export function measureAngle(start: LngLat, end: LngLat, direction: Point2) {
  const [x, y] = localFrame(start).toLocal(end);
  if (Math.hypot(x, y) < 0.01) return null;
  const [ux, uy] = direction;
  return Math.atan2(Math.abs(ux * y - uy * x), Math.abs(ux * x + uy * y)) * 180 / Math.PI;
}

export function perpendicularEnd(start: LngLat, target: LngLat, [ux, uy]: Point2): LngLat {
  const frame = localFrame(start);
  const [x, y] = frame.toLocal(target);
  const offset = uy * x - ux * y;
  return frame.toLngLat(uy * offset, -ux * offset);
}
