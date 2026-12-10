import type { FeatureCollection } from 'geojson';
import { requestJson } from '../../../shared/lib/http';
import type { LayerEntry } from '../../run';

export function getLayer(entry: LayerEntry) {
  return requestJson<FeatureCollection>(entry.url);
}
