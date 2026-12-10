import type { FeatureCollection, Geometry, Position } from 'geojson';
import type { Bounds } from '../types/geo';

function visit(geometry: Geometry | null, add: (position: Position) => void) {
  if (!geometry) return;
  switch (geometry.type) {
    case 'Point': add(geometry.coordinates); break;
    case 'MultiPoint':
    case 'LineString': geometry.coordinates.forEach(add); break;
    case 'MultiLineString':
    case 'Polygon': geometry.coordinates.forEach(ring => ring.forEach(add)); break;
    case 'MultiPolygon': geometry.coordinates.forEach(polygon => polygon.forEach(ring => ring.forEach(add))); break;
    case 'GeometryCollection': geometry.geometries.forEach(part => visit(part, add)); break;
  }
}

/** West, south, east and north of every coordinate, or null for an empty collection. */
export function collectionBounds(collection: FeatureCollection): Bounds | null {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const feature of collection.features) {
    visit(feature.geometry, ([lng, lat]) => {
      west = Math.min(west, lng);
      east = Math.max(east, lng);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    });
  }
  return west <= east ? [west, south, east, north] : null;
}
