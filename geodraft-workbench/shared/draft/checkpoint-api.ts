// What the browser and the server say to each other about checkpoints: /api/drawings/:id/checkpoints and /restore.
import type { Section } from '../sections/section-api.ts';
import type { DraftDocument } from './draft-document.ts';

/** A version of a drawing to come back to. All but the manual ones are made by GeoDraft itself. */
export interface Checkpoint {
  id: string;
  /** The revision the drawing was at. */
  revision: number;
  name: string;
  comment: string;
  kind: 'manual' | 'restore' | 'discard' | 'export';
  /** Who made it, or whose action it was made for. */
  author: string | null;
  createdAt: string;
  /** How many sections it holds, or null for one from before there were sections. Restoring that one leaves them as they are. */
  sections: number | null;
}

export interface CheckpointDocument {
  document: DraftDocument;
  sections: Section[] | null;
}

export interface RestoreRequest {
  /** The checkpoint to go back to, or null for the lines the engine extracted. */
  checkpoint: string | null;
}

export interface RestoreReply {
  revision: number;
  /** False when the drawing already was like that, and nothing was saved. */
  changed: boolean;
}

/** The longest text of each. */
export const CHECKPOINT_LIMITS = { name: 120, comment: 2000 } as const;
