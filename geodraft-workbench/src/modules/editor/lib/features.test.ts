import type { FeatureCollection } from 'geojson';
import { describe, expect, it } from 'vitest';
import { addLine, emptyDocument, setLayerLines } from './document-ops';
import { collectionsFromDocument, linesFromCollection } from './features';

const collection: FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { road_id: 'way/1' }, geometry: { type: 'LineString', coordinates: [[0, 0, 5], [1, 1, 5]] } },
    {
      type: 'Feature', properties: { road_id: 'way/2' },
      geometry: { type: 'MultiLineString', coordinates: [[[0, 2], [1, 2]], [[0, 3], [1, 3]], [[9, 9]]] },
    },
    { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } },
  ],
};

describe('feature conversion', () => {
  it('reads lines, splits multi-lines and drops elevations, points and one-vertex parts', () => {
    const lines = linesFromCollection('road_left_edges', collection);
    expect(lines.map(item => item.points)).toEqual([[[0, 0], [1, 1]], [[0, 2], [1, 2]], [[0, 3], [1, 3]]]);
    expect(lines.map(item => item.properties.road_id)).toEqual(['way/1', 'way/2', 'way/2']);
    expect(lines.every(item => !item.manual)).toBe(true);
  });

  it('writes only the layers that were loaded, in layer order', () => {
    let doc = setLayerLines(emptyDocument(), 'road_right_edges', linesFromCollection('road_right_edges', collection));
    doc = setLayerLines(doc, 'observed_road_edges', []);
    const result = collectionsFromDocument(doc);
    expect(Object.keys(result)).toEqual(['road_right_edges', 'observed_road_edges']);
    expect(result.road_right_edges?.features).toHaveLength(3);
    expect(result.observed_road_edges?.features).toEqual([]);
    expect(result.road_left_edges).toBeUndefined();
  });

  it('marks hand-drawn lines with their source', () => {
    const { doc } = addLine(setLayerLines(emptyDocument(), 'observed_road_edges', []),
      { layer: 'observed_road_edges', points: [[0, 0], [1, 1]], properties: {}, manual: true });
    const [feature] = collectionsFromDocument(doc).observed_road_edges!.features;
    expect(feature.properties).toEqual({ source: 'manual' });
    expect(feature.geometry).toEqual({ type: 'LineString', coordinates: [[0, 0], [1, 1]] });
  });
});
