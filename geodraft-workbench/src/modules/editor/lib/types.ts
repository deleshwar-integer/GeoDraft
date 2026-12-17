import type { LngLat } from '../../../shared/types/geo';

/** Engine line layers the engineer can change. Hand-drawn lines go to observed_road_edges. */
export const EDITABLE_LAYERS = [
  'road_left_edges', 'road_right_edges', 'road_centerlines', 'observed_road_edges',
  'plat_boc_edges', 'plat_row_edges', 'plat_eoc_edges', 'plat_boc_centerlines',
] as const;
export type EditableLayerId = typeof EDITABLE_LAYERS[number];

/** Layer that receives lines drawn by hand. The engine writes it to the OBSERVED_ROAD_EDGES CAD layer. */
export const MANUAL_LAYER: EditableLayerId = 'observed_road_edges';

export function isEditableLayer(key: string): key is EditableLayerId {
  return (EDITABLE_LAYERS as readonly string[]).includes(key);
}

export interface EditorLine {
  id: string;
  layer: EditableLayerId;
  points: LngLat[];
  /** Properties of the engine feature the line came from. */
  properties: Record<string, unknown>;
  /** True for lines the engineer drew. */
  manual: boolean;
}

/** Immutable. Operations return a new document and reuse every line they did not change. */
export interface EditorDocument {
  lines: Record<string, EditorLine>;
  /** Line ids in drawing order. */
  order: string[];
  /** Layers loaded into the document, including ones that are empty. */
  layers: EditableLayerId[];
  nextId: number;
}

/** Selected vertex indexes per line id, ascending. */
export type VertexSelection = Record<string, number[]>;

export interface Selection {
  lineIds: string[];
  vertices: VertexSelection;
}

export type EditorTool = 'select' | 'draw' | 'cut' | 'corner' | 'replica' | 'cul-de-sac';
export type DrawMode = 'straight' | 'smooth' | 'arc' | 'radius';
