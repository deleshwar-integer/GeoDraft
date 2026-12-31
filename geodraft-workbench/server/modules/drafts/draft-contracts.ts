import type { SavedDraft, SaveReply } from '../../../shared/draft/draft-api.ts';
import type { DraftTransaction } from '../../../shared/draft/draft-transactions.ts';

export interface DraftStore {
  /** Null when a revision is asked for that the drawing never had. */
  read(runId: string, revision?: number): Promise<SavedDraft | null>;
  /** Save edits in order, all or none. Refused while someone else is editing. `conflict` says why they do not fit on the saved drawing. */
  save(runId: string, transactions: DraftTransaction[], userId?: string | null): Promise<SaveReply & { conflict?: string } | null>;
}
