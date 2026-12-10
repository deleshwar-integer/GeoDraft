import L from 'leaflet';
import type { LngLat } from '../../../shared/types/geo';

export const toLatLngs = (points: readonly LngLat[]): L.LatLngTuple[] => points.map(([lng, lat]) => [lat, lng]);

export const toLngLat = (latlng: L.LatLng): LngLat => [latlng.lng, latlng.lat];

export function isTyping(target: EventTarget | null) {
  return target instanceof HTMLElement
    && (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName) || target.isContentEditable);
}
