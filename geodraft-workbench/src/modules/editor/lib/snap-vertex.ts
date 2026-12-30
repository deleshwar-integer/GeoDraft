import type L from 'leaflet';
import type { LngLat } from '../../../shared/types/geo';
import type { LineIndex, LineSource } from './line-index';
import type { EditorDocument } from './types';

export const SNAP_RADIUS_PX = 8;

type Projection = Pick<L.Map, 'getZoom' | 'project' | 'unproject'>;

/** The area within `radius` screen pixels of a position at the current zoom. */
export function pixelBox(map: Projection, at: L.LatLng, radius: number) {
  const { x, y } = map.project(at);
  // One more pixel, so rounding never drops a point that lies exactly on the radius.
  const reach = radius + 1;
  const northWest = map.unproject([x - reach, y - reach]);
  const southEast = map.unproject([x + reach, y + reach]);
  return { minX: northWest.lng, minY: southEast.lat, maxX: southEast.lng, maxY: northWest.lat };
}

/** The vertex nearest the cursor within the snap radius, measured against every line given. */
export function nearestVertex(
  map: Projection,
  { lines, order }: LineSource,
  visible: ReadonlySet<string>,
  cursor: L.LatLng,
  excluded?: ReadonlySet<string>,
): LngLat | undefined {
  const zoom = map.getZoom();
  const origin = map.project(cursor, zoom);
  let nearest: LngLat | undefined;
  let bestDistance = SNAP_RADIUS_PX;

  for (const id of order) {
    const line = lines[id];
    if (!visible.has(line.layer) || excluded?.has(id)) continue;
    for (const point of line.points) {
      const distance = map.project([point[1], point[0]], zoom).distanceTo(origin);
      if (distance > bestDistance || (nearest && distance === bestDistance)) continue;
      nearest = point;
      bestDistance = distance;
    }
  }

  return nearest;
}

/** Return the original vertex coordinate so both paths share an exact DXF joint. */
export function snapVertex(
  map: Projection,
  index: LineIndex,
  doc: EditorDocument,
  visible: ReadonlySet<string>,
  cursor: L.LatLng,
  excluded?: ReadonlySet<string>,
): LngLat | undefined {
  return nearestVertex(map, index.near(doc, pixelBox(map, cursor, SNAP_RADIUS_PX)), visible, cursor, excluded);
}

/** Prefer exact vertices; otherwise attach to the nearest visible segment. */
export function snapGeometry(map: Projection, index: LineIndex, doc: EditorDocument,
  visible: ReadonlySet<string>, cursor: L.LatLng, excluded?: ReadonlySet<string>): LngLat | undefined {
  const near = index.near(doc, pixelBox(map, cursor, SNAP_RADIUS_PX));
  const vertex = nearestVertex(map, near, visible, cursor, excluded);
  if (vertex) return vertex;
  const zoom = map.getZoom(), origin = map.project(cursor, zoom);
  let best = SNAP_RADIUS_PX, result: LngLat | undefined;
  for (const id of near.order) {
    const line = doc.lines[id];
    if (!visible.has(line.layer) || excluded?.has(id)) continue;
    for (let i = 1; i < line.points.length; i++) {
      const a = map.project([line.points[i - 1][1], line.points[i - 1][0]], zoom);
      const b = map.project([line.points[i][1], line.points[i][0]], zoom);
      const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
      if (!length) continue;
      const t = Math.max(0, Math.min(1, ((origin.x - a.x) * dx + (origin.y - a.y) * dy) / length));
      const distance = Math.hypot(origin.x - a.x - t * dx, origin.y - a.y - t * dy);
      if (distance > best) continue;
      const point = map.unproject([a.x + t * dx, a.y + t * dy], zoom);
      best = distance; result = [point.lng, point.lat];
    }
  }
  return result;
}
