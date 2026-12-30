export const ROAD_LAYER = 'roads';

/** The engine file name without its extension, for example road_left_edges. */
export function layerKey(name: string) {
  return name.replace(/\.geojson$/, '');
}

export interface LayerStyle {
  color: string;
  weight: number;
  fillOpacity: number;
  /** The fill of a point when it differs from its outline. */
  fillColor?: string;
  /** The size of a point in pixels. */
  radius?: number;
  dashArray?: string;
}

export const DEFAULT_POINT_RADIUS = 3;

const STYLES: Record<string, LayerStyle> = {
  parcel_original: { color: '#d946ef', weight: 2, fillOpacity: 0, dashArray: '7 5' },
  parcels: { color: '#f59e0b', weight: 1.5, fillOpacity: 0 },
  boundary: { color: '#ef4444', weight: 1.5, fillOpacity: 0.04 },
  roads: { color: '#d4a24c', weight: 1.5, fillOpacity: 0 },
  buildings: { color: '#a78bfa', weight: 1.5, fillOpacity: 0.14 },
  road_nodes: { color: '#126c54', weight: 1.5, fillOpacity: 0.85 },
  intersections: { color: '#7625a6', weight: 1, fillOpacity: 0.85, radius: 5 },
  engineering_buildings: { color: '#267af0', weight: 1.5, fillOpacity: 0.12 },
  building_service_candidates: { color: '#1872ad', weight: 1.5, fillOpacity: 0, dashArray: '3 4' },
  road_centerlines: { color: '#60a5fa', weight: 1.5, fillOpacity: 0 },
  road_left_edges: { color: '#34d399', weight: 1.5, fillOpacity: 0 },
  road_right_edges: { color: '#a3e635', weight: 1.5, fillOpacity: 0 },
  observed_road_edges: { color: '#f472b6', weight: 1.5, fillOpacity: 0 },
  road_junctions: { color: '#22d3ee', weight: 1.5, fillOpacity: 0.18 },
  road_surfaces: { color: '#64748b', weight: 1.5, fillOpacity: 0.16 },
  fiber_alignments: { color: '#b82773', weight: 1.5, fillOpacity: 0, dashArray: '7 5' },
  road_crossings: { color: '#9b275c', weight: 1.5, fillOpacity: 0.6 },
  plat_row_edges: { color: '#b64b17', weight: 1.5, fillOpacity: 0 },
  plat_boc_edges: { color: '#007d91', weight: 1.5, fillOpacity: 0 },
  plat_eoc_edges: { color: '#7e35bd', weight: 1.5, fillOpacity: 0 },
  plat_field_points: { color: '#175b96', weight: 2, fillOpacity: 0.5, radius: 5 },
  plat_boc_midpoints: { color: '#007d91', weight: 2, fillOpacity: 0.5, radius: 5 },
  plat_boc_centerlines: { color: '#007d91', weight: 1.5, fillOpacity: 0 },
  plat_corner_arcs: { color: '#a03e8b', weight: 1.5, fillOpacity: 0 },
  plat_arc_endpoints: { color: '#a03e8b', weight: 2, fillOpacity: 0.5, radius: 5 },
  plat_width_dimensions: { color: '#b64b17', weight: 1.5, fillOpacity: 0 },
  drafting_points: { color: '#72570a', weight: 1, fillOpacity: 1, fillColor: '#ffdf44', radius: 2.5 },
  road_dimensions: { color: '#e2e8f0', weight: 1.5, fillOpacity: 0.8 },
  review_curves: { color: '#3388ff', weight: 1.5, fillOpacity: 0 },
  review_flags: { color: '#ef4444', weight: 1.5, fillOpacity: 0.5 },
};
const FALLBACK: LayerStyle = { color: '#94a3b8', weight: 1.5, fillOpacity: 0.1 };

export function layerStyle(key: string) {
  return STYLES[key] ?? FALLBACK;
}

/** The colours the engine's old test page gave the three kinds of plat width line. */
const WIDTH_COLORS: Record<string, string> = { ROW: '#b64b17', BOC: '#007d91', EOC: '#7e35bd' };

type Properties = Record<string, unknown> | null | undefined;

/** The style of one feature: its layer's style, adjusted where the feature itself says something. */
export function featureStyle(key: string, properties: Properties): LayerStyle {
  const style = layerStyle(key);
  if (key === 'plat_width_dimensions') {
    const color = WIDTH_COLORS[String(properties?.edge_type)];
    return color ? { ...style, color } : style;
  }
  // A plat edge the engine placed automatically is a preview until an engineer confirms it, so it is drawn dashed.
  if (key.startsWith('plat_') && properties?.position_status === 'auto_preview') return { ...style, dashArray: '7 5' };
  return style;
}

/** Start with the DA boundary, draft centerline, and ROW and BOC edges. */
const DEFAULT_ON = new Set(['parcels', 'boundary', 'road_centerlines', 'plat_boc_centerlines', 'plat_row_edges', 'plat_boc_edges']);

/** The only layers the menu lists for now: the DA, parcels, and the BOC, EOP and ROW edges with their measurements. */
const VISIBLE_LAYERS = new Set([
  'parcel_original', 'parcels', 'boundary',
  'plat_boc_edges', 'plat_eoc_edges', 'plat_row_edges', 'plat_boc_centerlines', 'plat_width_dimensions',
]);

export function isVisibleLayer(name: string) {
  return VISIBLE_LAYERS.has(layerKey(name));
}

export function isDefaultLayer(name: string) {
  return DEFAULT_ON.has(layerKey(name));
}

const INPUT_UNITS: Record<string, string> = { m: 'm', ft: 'ft', 'us-ft': 'ftUS' };

function metres(value: unknown) {
  return typeof value === 'number' ? Number(value.toFixed(1)) : null;
}

/** The text a layer shows beside a feature, for the layers whose geometry alone says nothing. Null for the rest. */
export function featureLabel(key: string, properties: Properties): string | null {
  if (key === 'plat_width_dimensions') {
    const { edge_type: edge, width, input_unit: unit, width_m: widthM } = properties ?? {};
    if (typeof edge !== 'string') return null;
    if (typeof width === 'number' && typeof unit === 'string' && INPUT_UNITS[unit]) {
      return `${edge} ${Number(width.toFixed(2))} ${INPUT_UNITS[unit]}`;
    }
    return typeof widthM === 'number' ? `${edge} ${Number(widthM.toFixed(2))} m` : edge;
  }
  if (key === 'road_dimensions') {
    const width = metres(properties?.width_m);
    const length = metres(properties?.length_m);
    const feet = typeof properties?.width_ft === 'number' ? ` (${Number(properties.width_ft.toFixed(1))} ft)` : '';
    const wide = width === null ? 'Width unavailable' : `Width ${width} m${feet}`;
    return length === null ? wide : `${wide} · ${length} m long`;
  }
  return null;
}
