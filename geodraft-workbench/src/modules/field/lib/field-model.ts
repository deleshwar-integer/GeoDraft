import type { Feature, FeatureCollection, Point, Position } from 'geojson';
import type { LngLat } from '../../../shared/types/geo';

export type FieldUnit = 'ft' | 'us-ft' | 'm';

export const FIELD_UNITS: ReadonlyArray<{ value: FieldUnit; label: string; /** The drawing unit the engine uses for the same length. */ drawing: string }> = [
  { value: 'ft', label: 'International feet (ft)', drawing: 'foot' },
  { value: 'us-ft', label: 'US survey feet (ftUS)', drawing: 'US survey foot' },
  { value: 'm', label: 'Metres (m)', drawing: 'metre' },
];

export function drawingUnitOf(unit: FieldUnit) {
  return FIELD_UNITS.find(item => item.value === unit)?.drawing ?? 'auto';
}

/** What the engine reports about road lines it estimated from the field widths. */
export interface ScanPreview {
  covered: number;
  roads: number;
  layers?: Record<string, { available: number; covered: number }>;
}

/** The engine's stages while it reads a GeoPackage, in the words the page shows. */
const STAGES: Record<string, string> = {
  waiting: 'Connecting to the engine',
  receiving: 'Uploading the GeoPackage',
  validating: 'Checking the GeoPackage file',
  reading_field: 'Reading GeoPackage measurements',
  matching_map: 'Matching measurements to roads and preparing the map',
  saving: 'Saving results',
  complete: 'Results saved',
  failed: 'Processing failed',
};

export function stageLabel(stage: string) {
  return STAGES[stage] ?? 'Processing';
}

export function formatElapsed(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

/** How much of the survey the estimated road lines cover. */
export function coverageSummary(points: number, preview: ScanPreview) {
  const edges = (['BOC', 'EOC'] as const).flatMap(edge => {
    const layer = preview.layers?.[edge];
    if (!layer) return [];
    return layer.available
      ? [`${edge} preview covers ${layer.covered} of ${layer.available} recorded widths.`]
      : [`${edge} width unavailable in this GeoPackage.`];
  });
  return [`ROW preview covers ${preview.covered} of ${points} field points across ${preview.roads} roads.`, ...edges,
    'Dashed lines are estimates.'].join(' ');
}

/** A place in the survey the engineer can run the extraction for: the whole upload or one road. */
export interface FieldLocation {
  key: string;
  label: string;
  /** Field point IDs. The engine reads these from the saved scan. */
  ids: number[];
  /** A padded rectangle around the points and the road lines drawn for them: the proposed DA. */
  ring: LngLat[];
  /** The field point nearest the middle of that rectangle: the proposed CAD base point. */
  anchor: LngLat;
}

type Properties = Record<string, unknown>;
type FieldPoint = Feature<Point, Properties> & { properties: Properties };

/** About 50 m, in degrees of latitude. */
const MARGIN = 0.00045;

const propsOf = (feature: Feature): Properties => feature.properties ?? {};

function isFieldPoint(feature: Feature): feature is FieldPoint {
  return feature.geometry?.type === 'Point' && Number.isInteger(propsOf(feature).fid) && feature.geometry.coordinates.length >= 2;
}

function linePositions(feature: Feature): Position[] {
  const geometry = feature.geometry;
  if (geometry?.type === 'LineString') return geometry.coordinates;
  if (geometry?.type === 'MultiLineString') return geometry.coordinates.flat();
  return [];
}

function toLocation(key: string, label: string, points: FieldPoint[], lines: Feature[]): FieldLocation {
  const coordinates = [...points.map(point => point.geometry.coordinates), ...lines.flatMap(linePositions)];
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const [x, y] of coordinates) {
    west = Math.min(west, x);
    east = Math.max(east, x);
    south = Math.min(south, y);
    north = Math.max(north, y);
  }
  const middle: LngLat = [(west + east) / 2, (south + north) / 2];
  // A degree of longitude is shorter away from the equator, so the margin widens to cover the same distance.
  const lngMargin = MARGIN / Math.max(0.15, Math.cos(middle[1] * Math.PI / 180));
  const minX = Math.max(-180, west - lngMargin), maxX = Math.min(180, east + lngMargin);
  const minY = Math.max(-89.999, south - MARGIN), maxY = Math.min(89.999, north + MARGIN);
  const distance = ([x, y]: Position) => Math.hypot(x - middle[0], y - middle[1]);
  const nearest = points.map(point => point.geometry.coordinates).reduce((best, next) => distance(next) < distance(best) ? next : best);
  return {
    key, label,
    ids: points.map(point => propsOf(point).fid as number),
    ring: [[minX, minY], [minX, maxY], [maxX, maxY], [maxX, minY]],
    anchor: [nearest[0], nearest[1]],
  };
}

/**
 * The choices a scan offers: the whole upload, then each road by name. A point takes the road name of the line
 * drawn for it when there is one, because the engine's matched name is cleaner than the typed one.
 * Empty when the scan has no field points.
 */
export function buildLocations(scan: FeatureCollection): FieldLocation[] {
  const points = scan.features.filter(isFieldPoint);
  if (!points.length) return [];
  const lines = scan.features.filter(feature => feature.geometry?.type !== 'Point');

  const roadOfPoint = new Map<number, string>();
  for (const line of lines) {
    const { field_fids: fids, road } = propsOf(line);
    if (typeof road !== 'string' || !Array.isArray(fids)) continue;
    for (const fid of fids) roadOfPoint.set(fid, road);
  }

  const roads = new Map<string, { label: string; points: FieldPoint[] }>();
  for (const point of points) {
    const props = propsOf(point);
    const name = roadOfPoint.get(props.fid as number) || props.road;
    if (typeof name !== 'string' || !name.trim()) continue;
    const id = name.trim().toLowerCase();
    const group = roads.get(id) ?? { label: name.trim(), points: [] };
    group.points.push(point);
    roads.set(id, group);
  }

  const byRoad = [...roads.values()].sort((a, b) => a.label.localeCompare(b.label));
  const linesFor = (members: FieldPoint[]) => {
    const ids = new Set(members.map(point => propsOf(point).fid));
    return lines.filter(line => {
      const fids = propsOf(line).field_fids;
      return Array.isArray(fids) && fids.some(fid => ids.has(fid));
    });
  };
  return [
    toLocation('all', 'Entire upload', points, lines),
    ...byRoad.map((road, index) => toLocation(String(index), road.label, road.points, linesFor(road.points))),
  ];
}

/** "Maple Road | 4 points | 42.426450, -87.902017" */
export function locationOptionLabel({ label, ids, anchor }: FieldLocation) {
  return `${label} | ${ids.length} ${ids.length === 1 ? 'point' : 'points'} | ${anchor[1].toFixed(6)}, ${anchor[0].toFixed(6)}`;
}
