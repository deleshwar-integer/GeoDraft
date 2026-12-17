import { EDITABLE_LAYERS, type EditableLayerId } from '../../../../shared/draft/draft-document';

export {
  EDITABLE_LAYERS, type DraftDocument as EditorDocument, type DraftLine as EditorLine, type EditableLayerId,
} from '../../../../shared/draft/draft-document';

/** Layer that receives lines drawn by hand. The engine writes it to the OBSERVED_ROAD_EDGES CAD layer. */
export const MANUAL_LAYER: EditableLayerId = 'observed_road_edges';

export function isEditableLayer(key: string): key is EditableLayerId {
  return (EDITABLE_LAYERS as readonly string[]).includes(key);
}

/** Selected vertex indexes per line id, ascending. */
export type VertexSelection = Record<string, number[]>;

export interface Selection {
  lineIds: string[];
  vertices: VertexSelection;
}

export type EditorTool = 'select' | 'draw' | 'cut' | 'corner' | 'replica' | 'cul-de-sac' | 'trace-edge' | 'road-shift' | 'row-offset';
export type DrawMode = 'straight' | 'smooth' | 'arc' | 'radius';
