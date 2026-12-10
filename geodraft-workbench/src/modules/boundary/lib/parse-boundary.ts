import type { LngLat } from '../../../shared/types/geo';

export const MAX_BOUNDARY_BYTES = 5 * 1024 * 1024;

/** The project area (DA) the engine extracts roads for. */
export interface BoundaryInput {
  /** An uploaded file, an outline drawn on the map, or the coverage of a scanned field GeoPackage. */
  source: 'file' | 'drawn' | 'field';
  name: string;
  /** Sent to the engine unchanged. */
  document: unknown;
  /** Outer rings for the map preview, or null when the file declares its own coordinate system. */
  rings: LngLat[][] | null;
  polygons: number;
  vertices: number;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPosition(value: unknown): value is number[] {
  return Array.isArray(value) && value.length >= 2 && value.every(item => typeof item === 'number' && Number.isFinite(item));
}

function isRing(value: unknown): value is number[][] {
  return Array.isArray(value) && value.length >= 4 && value.every(isPosition);
}

/** Outer rings of every Polygon or MultiPolygon in a Feature, FeatureCollection or geometry. */
function polygonRings(document: Json): number[][][] {
  const geometries: unknown[] = document.type === 'FeatureCollection' && Array.isArray(document.features)
    ? document.features.map(feature => isObject(feature) ? feature.geometry : null)
    : document.type === 'Feature' ? [document.geometry] : [document];
  const rings: number[][][] = [];
  for (const geometry of geometries) {
    if (!isObject(geometry)) throw new Error('Every boundary feature needs a geometry.');
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates) ? geometry.coordinates : null;
    if (!polygons) throw new Error('The boundary may contain polygons only.');
    for (const polygon of polygons) {
      if (!Array.isArray(polygon) || !isRing(polygon[0])) throw new Error('A boundary polygon has an invalid ring.');
      rings.push(polygon[0]);
    }
  }
  if (!rings.length) throw new Error('The boundary needs at least one polygon.');
  return rings;
}

export function parseBoundaryText(text: string, name: string): BoundaryInput {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (!isObject(document)) throw new Error('The file is not a GeoJSON object.');
  const rings = polygonRings(document);
  const inRange = rings.every(ring => ring.every(([lng, lat]) => Math.abs(lng) <= 180 && Math.abs(lat) <= 90));
  return {
    source: 'file',
    name,
    document,
    // A declared CRS means the coordinates may not be longitude and latitude, so skip the preview.
    rings: !('crs' in document) && inRange ? rings.map(ring => ring.map(([lng, lat]): LngLat => [lng, lat])) : null,
    polygons: rings.length,
    vertices: rings.reduce((total, ring) => total + ring.length - 1, 0),
  };
}

/** A boundary drawn on the map. The ring is closed here. */
export function drawnBoundary(points: readonly LngLat[]): BoundaryInput {
  if (points.length < 3) throw new Error('Place at least three corners.');
  const ring = [...points, points[0]];
  return {
    source: 'drawn',
    name: 'Drawn boundary',
    document: {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }],
    },
    rings: [ring],
    polygons: 1,
    vertices: points.length,
  };
}
