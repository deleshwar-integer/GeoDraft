import type L from 'leaflet';
import type { LngLat } from '../../../shared/types/geo';
import type { EditorDocument } from './types';

const SNAP_RADIUS_PX = 8;

/** Return the original vertex coordinate so both paths share an exact DXF joint. */
export function snapVertex(
  map: L.Map,
  doc: EditorDocument,
  visible: ReadonlySet<string>,
  cursor: L.LatLng,
  excluded?: ReadonlySet<string>,
): LngLat | undefined {
  const zoom = map.getZoom();
  const origin = map.project(cursor, zoom);
  let nearest: LngLat | undefined;
  let bestDistance = SNAP_RADIUS_PX;

  for (const id of doc.order) {
    const line = doc.lines[id];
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
