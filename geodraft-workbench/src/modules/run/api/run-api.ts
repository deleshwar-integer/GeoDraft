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
  engineering: { planning_widths: boolean };
  cad: { target_crs: string; drawing_unit: string };
  /** The CAD base point in WGS84. The engine picks one inside the boundary when this is left out. */
  base_point?: LngLat;
  /** A saved field scan and the survey points of it to extract with. */
  plat_run?: { run_id: string; field_ids: number[] };
}

export interface RunStatusReply {
  status: string;
  log: string;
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
