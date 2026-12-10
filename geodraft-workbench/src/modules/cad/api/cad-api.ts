import { requestJson } from '../../../shared/lib/http';
import type { LngLat } from '../../../shared/types/geo';

const JSON_POST = { method: 'POST', headers: { 'content-type': 'application/json' } } as const;

export interface CrsResult {
  /** Authority code such as "EPSG:32643". Pass it as the CAD target CRS. */
  id: string;
  name: string;
  /** The engine's name for the grid unit: "metre", "foot" or "US survey foot". */
  units: string;
  reference: string;
  epsg: number | null;
  /** Names AutoCAD's coordinate-system dialog shows for this system. */
  autocad_names: string[];
  deprecated: boolean;
}

/** What the engine says about a boundary and base point in a chosen coordinate system and drawing unit. */
export interface CrsPreview {
  source_crs: string;
  boundary_input_crs: string;
  selection: 'automatic' | 'manual';
  selected: { id: string; name: string; units: string; authority?: string | null; epsg?: number | null };
  base_point: {
    label: string;
    latitude: number;
    longitude: number;
    drawing_x: number;
    drawing_y: number;
    /** "boundary_reference" when the engine derived the point from the boundary instead of being given one. */
    origin?: string;
  };
  drawing: { unit: string; insunits: number; wcs_true_north_angle_deg_at_base: number };
  warnings: string[];
}

export interface CadSettings {
  /** "auto" or the code of a chosen coordinate system. */
  target_crs: string;
  /** "auto", "metre", "foot" or "US survey foot". */
  drawing_unit: string;
}

/** Search the engine's coordinate-system catalogue by name or code. */
export async function searchCrs(query: string, signal?: AbortSignal) {
  const reply = await requestJson<{ results: CrsResult[] }>('/api/crs/search', { ...JSON_POST, body: JSON.stringify({ query }), signal });
  return reply.results;
}

/** Projected systems that cover a boundary, best first. `unit` ranks systems that use it ahead of the rest. */
export async function suggestCrs(boundary: unknown, unit: string | undefined, signal?: AbortSignal) {
  const reply = await requestJson<{ results: CrsResult[] }>('/api/crs/suggest', {
    ...JSON_POST, body: JSON.stringify({ boundary, ...(unit && { unit }) }), signal,
  });
  return reply.results;
}

export interface CrsPreviewInput {
  boundary: unknown;
  basePoint: LngLat | null;
  cad: CadSettings;
}

export function previewCrs({ boundary, basePoint, cad }: CrsPreviewInput, signal?: AbortSignal) {
  return requestJson<CrsPreview>('/api/crs', {
    ...JSON_POST, body: JSON.stringify({ boundary, ...(basePoint && { base_point: basePoint }), cad }), signal,
  });
}
