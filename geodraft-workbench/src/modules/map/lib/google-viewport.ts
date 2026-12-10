import type { LatLngBounds } from 'leaflet';

/** The highest zoom Google's tile service answers for. */
const MAX_GOOGLE_ZOOM = 20;

const clamp = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));

/** The query that asks Google who to credit for the imagery in view: its edges in degrees and a whole zoom. */
export function viewportParams(bounds: LatLngBounds, zoom: number) {
  const edge = (value: number, limit: number) => clamp(value, limit).toFixed(6);
  return new URLSearchParams({
    zoom: String(Math.min(MAX_GOOGLE_ZOOM, Math.max(0, Math.round(zoom)))),
    north: edge(bounds.getNorth(), 90),
    south: edge(bounds.getSouth(), 90),
    east: edge(bounds.getEast(), 180),
    west: edge(bounds.getWest(), 180),
  });
}
