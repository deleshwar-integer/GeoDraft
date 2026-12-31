import type { FeatureCollection } from 'geojson';
import { requestJson } from '../../../shared/lib/http';
import type { LngLat } from '../../../shared/types/geo';

export interface LayerEntry {
  name: string;
  label: string;
  type: string;
  url: string;
}

export interface RunInput {
  boundary: unknown;
  /** Where the roads come from: OpenStreetMap or Overture. */
  source: 'osm' | 'overture';
  /** The kinds of way to fetch: "all", "drive", "walk" and so on. */
  network_type: string;
  engineering: { planning_widths: boolean; regrid_parcels?: boolean; parcels?: ParcelOptions };
  cad: { target_crs: string; drawing_unit: string };
  /** The CAD base point in WGS84. The engine picks one inside the boundary when this is left out. */
  base_point?: LngLat;
  /** The project it is saved in. Left out, it goes to the person's own drawings. */
  projectId?: string;
  /** A saved field scan and the survey points of it to extract with. */
  plat_run?: { run_id: string; field_ids: number[] };
}

export interface RunStatusReply {
  status: string;
  log: string;
  parcel_events?: ParcelEvent[];
  report?: { error?: string };
}

function runPath(id: string) {
  return '/api/runs/' + encodeURIComponent(id);
}

export function startRun(input: RunInput) {
  return requestJson<{ id: string }>('/api/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export function getRunStatus(id: string) {
  return requestJson<RunStatusReply>(runPath(id));
}

export function getLayerCatalog(id: string) {
  return requestJson<LayerEntry[]>(runPath(id) + '/layers');
}

export interface ParcelOptions {
  enabled: boolean;
  mode: 'auto' | 'public' | 'upload' | 'regrid';
  allow_regrid?: boolean;
  record_limit?: number;
  upload?: unknown;
}

export interface ParcelEvent {
  sequence: number;
  timestamp: string;
  status: 'running' | 'info' | 'success' | 'warning' | 'error';
  message: string;
  source?: string;
  source_url?: string;
  county?: string;
  /** Technical lines for debugging: the failed step, the request, and each connection attempt. */
  detail?: string[];
}

export interface ParcelReport {
  address_count?: number;
  house_number_count?: number;
  events?: ParcelEvent[];
  status: string;
  parcel_count: number;
  sources?: { source: string; status: string; parcel_count?: number; cached?: boolean; error?: string; source_url?: string }[];
  counties?: { name: string; geoid: string; status: string }[];
  issues?: string[];
}

export interface RunReport {
  parcels?: ParcelReport;
  regrid?: { status: string; parcel_count?: number; error?: string };
}

export function getRunReport(id: string) {
  return requestJson<{ report: RunReport }>(runPath(id) + '/report').then(reply => reply.report);
}

export function previewParcels(input: { context_run?: string; boundary?: unknown; base_point?: LngLat; radius_m?: number; parcels: ParcelOptions }) {
  return requestJson<{ geojson: FeatureCollection; report: ParcelReport }>('/api/parcels/preview', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
}

export function startParcelPreview(input: Parameters<typeof previewParcels>[0]) {
  return requestJson<{ id: string; status: string }>('/api/parcels/preview/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
}

export function getParcelPreview(id: string) {
  return requestJson<{ status: string; events: ParcelEvent[]; error?: string;
    result?: { geojson: FeatureCollection; report: ParcelReport } }>('/api/parcels/previews/' + encodeURIComponent(id));
}
