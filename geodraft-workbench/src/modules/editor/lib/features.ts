import type { Feature, FeatureCollection, LineString } from 'geojson';
import { EDITABLE_LAYERS, type EditableLayerId, type EditorDocument } from './types';

export { linesFromCollection } from '../../../../shared/draft/draft-document';

/** The edited lines of every layer that is loaded or has lines, as WGS84 LineString collections. */
export function collectionsFromDocument(doc: EditorDocument): Partial<Record<EditableLayerId, FeatureCollection<LineString>>> {
  const result: Partial<Record<EditableLayerId, FeatureCollection<LineString>>> = {};
  for (const layer of EDITABLE_LAYERS) {
    const lines = doc.order.map(id => doc.lines[id]).filter(line => line.layer === layer);
    if (!lines.length && !doc.layers.includes(layer)) continue;
    const features = lines.map((line): Feature<LineString> => ({
      type: 'Feature',
      properties: line.manual ? { ...line.properties, source: 'manual' } : line.properties,
      geometry: { type: 'LineString', coordinates: line.points },
    }));
    result[layer] = { type: 'FeatureCollection', features };
  }
  return result;
}
