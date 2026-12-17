// The drawing as the browser edits it and the server keeps it. Both sides import this file, so it needs no build step:
// type-only syntax, and .ts extensions on imports.
import type { FeatureCollection } from 'geojson';
import type { LngLat } from '../../src/shared/types/geo.ts';

/** Engine line layers the engineer can change. Hand-drawn lines go to observed_road_edges. */
export const EDITABLE_LAYERS = [
  'road_left_edges', 'road_right_edges', 'road_centerlines', 'observed_road_edges',
  'plat_boc_edges', 'plat_row_edges', 'plat_eoc_edges', 'plat_boc_centerlines',
] as const;
export type EditableLayerId = typeof EDITABLE_LAYERS[number];

export interface DraftLine {
  id: string;
  layer: EditableLayerId;
  points: LngLat[];
  /** Properties of the engine feature the line came from. */
  properties: Record<string, unknown>;
  /** True for lines the engineer drew. */
  manual: boolean;
  /** The drawing revision that last changed this line. Absent means it is as the engine wrote it. */
  version?: number;
  /** A lasting name per vertex, whatever its position in the line. Absent means they are still v0, v1 and so on. */
  vertexIds?: readonly string[];
}

/** An engineering object that is not a road line, such as an edited building outline, the DA boundary or a dimension. */
export interface DraftingObject {
  id: string;
  layer: 'engineering_buildings' | 'boundary' | 'drafted_dimensions';
  points: LngLat[];
  properties: Record<string, unknown>;
  removed?: boolean;
}

/** Immutable. Operations return a new document and reuse every line they did not change. */
export interface DraftDocument {
  lines: Record<string, DraftLine>;
  /** Line ids in drawing order. */
  order: string[];
  /** Engine layers loaded into the document, including ones that are empty. The browser loads a layer when it is first shown. */
  layers: EditableLayerId[];
  nextId: number;
  /** Counts confirmed edits, undo and redo included, and never goes down. Absent means 0. */
  revision?: number;
  /** Absent means there are none. */
  drafting?: Record<string, DraftingObject>;
}

/** A line table of its own to change. With many thousands of lines a loop takes half the time of a spread. */
export function copyLines(lines: DraftDocument['lines']): DraftDocument['lines'] {
  const copy: DraftDocument['lines'] = {};
  for (const id in lines) copy[id] = lines[id];
  return copy;
}

export const revisionOf = (doc: DraftDocument) => doc.revision ?? 0;

export function vertexIdsOf({ points, vertexIds }: DraftLine): readonly string[] {
  return vertexIds ?? points.map((_, index) => `v${index}`);
}

/**
 * One line per LineString, and one per part of a MultiLineString. Other geometries are ignored.
 * The id comes from the line's place in the engine's file, so every browser and the server give it the same one.
 */
export function linesFromCollection(layer: EditableLayerId, collection: FeatureCollection): DraftLine[] {
  const lines: DraftLine[] = [];
  for (const feature of collection.features) {
    const geometry = feature.geometry;
    const parts = geometry?.type === 'LineString' ? [geometry.coordinates]
      : geometry?.type === 'MultiLineString' ? geometry.coordinates : [];
    for (const part of parts) {
      const points = part.map(([lng, lat]): LngLat => [lng, lat]);
      if (points.length < 2) continue;
      lines.push({ id: `${layer}:${lines.length + 1}`, layer, points, properties: { ...feature.properties }, manual: false });
    }
  }
  return lines;
}

/** `doc` completed with the layers only `other` has loaded, so that comparing the two does not take them for removed. */
export function withLayersFrom(doc: DraftDocument, other: DraftDocument): DraftDocument {
  const missing = other.layers.filter(layer => !doc.layers.includes(layer));
  if (!missing.length) return doc;
  const ids = other.order.filter(id => !doc.lines[id] && missing.includes(other.lines[id].layer));
  return {
    ...doc,
    lines: { ...Object.fromEntries(ids.map(id => [id, other.lines[id]])), ...doc.lines },
    order: [...ids, ...doc.order],
    layers: [...doc.layers, ...missing],
  };
}
