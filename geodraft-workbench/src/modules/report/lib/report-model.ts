import type { RawRunReport } from '../api/report-api';

export type StatusTone = 'success' | 'warning' | 'error' | 'neutral' | 'info';

export interface ReportStat {
  id: string;
  label: string;
  value: string;
  unit?: string;
}

export interface StatusRow {
  label: string;
  status: string;
}

export interface RoadRow {
  id: string;
  name: string;
  highway: string;
  lengthM: number | null;
  widthM: number | null;
  confidence: string;
  needsVerification: boolean;
}

export interface FlagGroup {
  flag: string;
  count: number;
  /** The detail text of the first flag in the group; flags of one kind share the same advice. */
  detail: string;
}

export interface ReportView {
  status: string;
  timestamp: string | null;
  metricCrs: string | null;
  networkStatus: string | null;
  warnings: string[];
  stats: ReportStat[];
  coverage: StatusRow[];
  validation: StatusRow[];
  roads: RoadRow[];
  flagGroups: FlagGroup[];
  flagCount: number;
}

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** "missing_roads_or_unconfirmed_coverage" -> "Missing roads or unconfirmed coverage". */
export function humanize(code: string) {
  const words = code.replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const TONES: Record<string, StatusTone> = {
  success: 'success', passed: 'success', retrieved: 'success', complete: 'success',
  pending_application_test: 'warning', potentially_incomplete: 'warning', incomplete: 'warning', partial: 'warning',
  requires_manual_verification: 'warning', unverified: 'warning',
  failed: 'error', error: 'error',
  not_measured: 'neutral', disabled: 'neutral',
};

/** The Badge tone for an engine status code. Unknown codes stay neutral rather than guessing. */
export function statusTone(status: string): StatusTone {
  return TONES[status] ?? 'neutral';
}

export function formatCount(value: number | null) {
  return value === null ? '—' : value.toLocaleString('en-US');
}

export function formatDecimal(value: number | null, digits = 2) {
  return value === null ? '—' : value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function stat(id: string, label: string, value: string, unit?: string): ReportStat {
  return { id, label, value, unit };
}

function statusRows(source: unknown, labels: Record<string, string>): StatusRow[] {
  if (!isObject(source)) return [];
  return Object.entries(labels).flatMap(([key, label]) => {
    const value = source[key];
    const status = isObject(value) ? text(value.status) : text(value);
    return status ? [{ label, status }] : [];
  });
}

const COVERAGE_LABELS: Record<string, string> = {
  osm_roads_and_buildings: 'OpenStreetMap roads and buildings',
  osm_directed_graph: 'OpenStreetMap road graph',
  overture_transportation: 'Overture transportation',
  overture_buildings: 'Overture buildings',
};

const VALIDATION_LABELS: Record<string, string> = {
  numerical_transformation: 'Coordinate transformation',
  cad_entity_coordinates: 'CAD entity coordinates',
  autocad_geolocation: 'AutoCAD geolocation',
  source_data_accuracy: 'Source data accuracy',
};

function roadRows(measurements: unknown): RoadRow[] {
  if (!isObject(measurements) || !isObject(measurements.roads)) return [];
  return Object.entries(measurements.roads).flatMap(([key, value]) => {
    if (!isObject(value)) return [];
    const length = isObject(value.centerline_length) ? num(value.centerline_length.m) : null;
    return [{
      id: text(value.road_id) ?? key,
      name: text(value.name) ?? 'Unnamed road',
      highway: text(value.highway) ?? '—',
      lengthM: length,
      widthM: num(value.width_m),
      confidence: text(value.confidence) ?? 'unknown',
      needsVerification: value.requires_verification === true,
    }];
  });
}

function flagGroups(measurements: unknown): { groups: FlagGroup[]; count: number } {
  const flags = isObject(measurements) && Array.isArray(measurements.review_flags) ? measurements.review_flags : [];
  const groups = new Map<string, FlagGroup>();
  let count = 0;
  for (const item of flags) {
    if (!isObject(item)) continue;
    const flag = text(item.flag) ?? 'unspecified';
    count += 1;
    const group = groups.get(flag);
    if (group) group.count += 1;
    else groups.set(flag, { flag, count: 1, detail: text(item.detail) ?? '' });
  }
  return { groups: [...groups.values()].sort((a, b) => b.count - a.count), count };
}

/** Turn the engine's report.json and road_measurements.json into what the page shows. Tolerates missing fields. */
export function buildReportView({ report, measurements }: RawRunReport): ReportView {
  const r = isObject(report) ? report : {};
  const flags = flagGroups(measurements);
  const buildingArea = isObject(measurements) && isObject(measurements.totals) && isObject(measurements.totals.building_footprint_area)
    ? num(measurements.totals.building_footprint_area.m2) : null;
  const validation = isObject(r.cad_validation) ? r.cad_validation : null;

  const stats = [
    ...(isObject(r.parcels) || isObject(r.regrid) ? [stat('parcels', 'Parcel outlines', formatCount(num(isObject(r.parcels) ? r.parcels.parcel_count : isObject(r.regrid) ? r.regrid.parcel_count : null)))] : []),
    stat('roads', 'Road features', formatCount(num(r.road_feature_count))),
    stat('length', 'Mapped road length', formatDecimal(num(r.mapped_road_line_length_km)), 'km'),
    stat('buildings', 'Buildings', formatCount(num(r.building_feature_count))),
    stat('footprint', 'Building footprint area', formatCount(buildingArea === null ? null : Math.round(buildingArea)), 'm²'),
    stat('area', 'DA boundary area', formatDecimal(num(r.boundary_area_km2), 3), 'km²'),
    stat('flags', 'Review flags', formatCount(num(r.engineering_review_flag_count) ?? (flags.count || null))),
  ];

  return {
    status: text(r.status) ?? 'unknown',
    timestamp: text(r.timestamp),
    metricCrs: text(r.metric_crs),
    networkStatus: text(r.network_status),
    warnings: Array.isArray(r.warnings) ? r.warnings.filter((w): w is string => typeof w === 'string') : [],
    stats,
    coverage: statusRows(r.source_coverage, COVERAGE_LABELS),
    validation: statusRows(validation, VALIDATION_LABELS),
    roads: roadRows(measurements),
    flagGroups: flags.groups,
    flagCount: flags.count,
  };
}

/** Roads whose name, id or highway class contains the query, case-insensitive. An empty query keeps every road. */
export function filterRoads(roads: RoadRow[], query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return roads;
  return roads.filter(road => [road.name, road.id, road.highway].some(part => part.toLowerCase().includes(needle)));
}
