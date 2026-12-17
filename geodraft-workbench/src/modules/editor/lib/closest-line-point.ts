import type L from 'leaflet';
import type { LngLat } from '../../../shared/types/geo';

export function closestCutPoint(map: L.Map, points: LngLat[], cursor: L.Point) {
  const zoom = map.getZoom();
  const projected = points.map(([lng, lat]) => map.project([lat, lng], zoom));
  let hit: { position: { segment: number; fraction: number }; point: LngLat } | undefined;
  let best = Infinity;
  for (let segment = 0; segment < projected.length - 1; segment++) {
    const a = projected[segment];
    const delta = projected[segment + 1].subtract(a);
    const lengthSquared = delta.x ** 2 + delta.y ** 2;
    if (!lengthSquared) continue;
    const offset = cursor.subtract(a);
    const fraction = Math.max(0, Math.min(1, (offset.x * delta.x + offset.y * delta.y) / lengthSquared));
    const distance = cursor.distanceTo(a.add(delta.multiplyBy(fraction)));
    if (distance >= best) continue;
    best = distance;
    const [start, end] = [points[segment], points[segment + 1]];
    hit = { position: { segment, fraction }, point: [
      start[0] + (end[0] - start[0]) * fraction,
      start[1] + (end[1] - start[1]) * fraction,
    ] };
  }
  return hit;
}
