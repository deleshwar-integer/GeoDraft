// What the browser and the server say to each other about /api/drawings/:id/references.
import type { LngLat } from '../../src/shared/types/geo.ts';
import type { EditableLayerId } from '../draft/draft-document.ts';

/** Another drawing that is shown underneath, read-only. */
export interface DrawingReference {
  id: string;
  /** Null when the person asking may not open that drawing. */
  drawing: { id: string; name: string; project: string } | null;
  /** The version that is shown, or null for the latest. */
  checkpoint: { id: string; name: string } | null;
  visible: boolean;
}

/** POST /api/drawings/:id/references. One change at a time. */
export type ReferenceRequest =
  | { add: { drawing: string; checkpoint: string | null } }
  | { change: { id: string; checkpoint?: string | null; visible?: boolean } }
  | { remove: string };

/** GET /api/drawings/:id/references/:reference */
export interface ReferenceLines {
  lines: { layer: EditableLayerId; points: LngLat[] }[];
}

export const REFERENCE_LIMIT = 20;
