// What the browser and the server say to each other about a saved draft: GET and POST /api/drawings/:id/draft.
import type { DraftDocument } from './draft-document.ts';
import type { DraftTransaction } from './draft-transactions.ts';

export interface SavedDraft {
  revision: number;
  savedAt: string | null;
  /** True when the last saved edit put the engine's lines back. */
  reverted: boolean;
  /** Null when nothing is saved yet: the drawing is then just the engine's lines. Always there when a revision is asked for. */
  document: DraftDocument | null;
}

/** Sent with 200, and with 409 when the drawing has moved on and nothing new was saved. */
export interface SaveReply {
  revision: number;
  savedAt: string | null;
  /** The sent edits that are in the saved draft, from this request or an earlier one. */
  acknowledged: string[];
}

export interface SaveRequest {
  transactions: DraftTransaction[];
}
