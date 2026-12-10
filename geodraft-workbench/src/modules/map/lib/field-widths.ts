import type { FeatureCollection } from 'geojson';
import { haversine } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';

const MAX_STATION_DISTANCE_M = 30;

export function nearbyFieldWidths(survey: FeatureCollection | undefined, target: LngLat) {
  let closest = MAX_STATION_DISTANCE_M;
  let station: { point: LngLat; distance: number; road: string; unit: string; widths: { edge: string; value: number }[] } | null = null;
  for (const { geometry, properties } of survey?.features ?? []) {
    if (geometry?.type !== 'Point' || !properties || properties.feature === 'boc_midpoint'
      || !Number.isInteger(properties.fid)) continue;
    const [x, y] = geometry.coordinates;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const point: LngLat = [x, y];
    const distance = haversine(point, target);
    if (distance > closest) continue;
    const widths = ['BOC', 'ROW', 'EOC'].flatMap(edge => {
      const value = properties[`${edge.toLowerCase()}_width`];
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? [{ edge, value }] : [];
    });
    if (!widths.length) continue;
    const unit = properties.unit;
    station = {
      point, distance, road: typeof properties.road === 'string' ? properties.road : '',
      unit: unit === 'us-ft' ? 'ftUS' : unit === 'm' || unit === 'ft' ? unit : '', widths,
    };
    closest = distance;
  }
  return station;
}
