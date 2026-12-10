import type { Feature, FeatureCollection, LineString } from 'geojson';
import type { LngLat } from '../../../shared/types/geo';
import { EDITABLE_LAYERS, type EditableLayerId, type EditorDocument, type EditorLine } from './types';

type LineInput = Omit<EditorLine, 'id'>;

/** One line per LineString, and one per part of a MultiLineString. Other geometries are ignored. */
export function linesFromCollection(layer: EditableLayerId, collection: FeatureCollection): LineInput[] {
  const lines: LineInput[] = [];
  for (const feature of collection.features) {
    const geometry = feature.geometry;
    const parts = geometry?.type === 'LineString' ? [geometry.coordinates]
      : geometry?.type === 'MultiLineString' ? geometry.coordinates : [];
    for (const part of parts) {
      const points = part.map(([lng, lat]): LngLat => [lng, lat]);
      if (points.length >= 2) lines.push({ layer, points, properties: { ...feature.properties }, manual: false });
    }
  }
  return lines;
}

/** The edited lines of every loaded layer as WGS84 LineString collections. */
export function collectionsFromDocument(doc: EditorDocument): Partial<Record<EditableLayerId, FeatureCollection<LineString>>> {
  const result: Partial<Record<EditableLayerId, FeatureCollection<LineString>>> = {};
  for (const layer of EDITABLE_LAYERS) {
    if (!doc.layers.includes(layer)) continue;
    const features: Feature<LineString>[] = doc.order
      .map(id => doc.lines[id])
      .filter(line => line.layer === layer)
      .map(line => ({
        type: 'Feature',
        properties: line.manual ? { ...line.properties, source: 'manual' } : line.properties,
        geometry: { type: 'LineString', coordinates: line.points },
      }));
    result[layer] = { type: 'FeatureCollection', features };
  }
  return result;
}
