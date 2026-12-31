import { withLayersFrom } from '../../../../shared/draft/draft-document';
import { applyTransactions, diffDocuments, DraftConflict, type DraftTransaction } from '../../../../shared/draft/draft-transactions';
import { ApiError } from '../../../shared/lib/http';
import { readSavedDraft, saveTransactions } from '../api/draft-api';
import { clearWholeDraft, forgetUnsent, readUnsent, readWholeDraft, type StoredDraft } from '../lib/draft-storage';

export interface OpenedDraft {
  /** The drawing to start from, or null for the engine's lines. */
  draft: StoredDraft | null;
  /** Edits in `draft` that the server does not have. */
  pending: DraftTransaction[];
  /** The saved drawing changed elsewhere, so `pending` does not fit on it. The engineer has to choose. */
  conflict: boolean;
  /** Where this browser kept `pending`. The new session takes them over. */
  takenOver: string[];
  /** Edits this browser kept that the server will not take and that cannot be shown. They stay in the browser. */
  unusable: boolean;
  /** Why the server does not take kept edits at the moment, for example because someone else is editing. They stay in the browser. */
  held: string | null;
}

/** Find the drawing a run should open with. Edits an earlier session could not send are sent first. */
export async function openDraft(drawingId: string, session: string): Promise<OpenedDraft> {
  let unusable = false, held: string | null = null;
  for (const { key, drawingId: owner, transactions } of readUnsent()) {
    try {
      const reply = await saveTransactions(owner, transactions);
      if (!reply.conflict) {
        forgetUnsent(key);
        clearWholeDraft(owner);
      } else if (owner === drawingId) {
        const pending = transactions.filter(edit => !reply.acknowledged.includes(edit.operationId));
        const { document, savedAt } = await readSavedDraft(drawingId, pending[0].baseRevision);
        const doc = applyTransactions(document!, pending);
        return { draft: { doc, savedAt: savedAt ?? new Date().toISOString() }, pending, conflict: true, takenOver: [key], unusable, held };
      }
    } catch (error) {
      // Without an answer nothing is known yet, so opening is tried again. A refusal would only repeat itself.
      const refused = error instanceof DraftConflict || (error instanceof ApiError && error.status >= 400 && error.status < 500);
      if (owner !== drawingId) continue;
      if (!refused) throw error;
      if (error instanceof ApiError && (error.status === 423 || error.status === 403)) {
        held = error.message;
        continue;
      }
      unusable = true;
    }
  }

  const saved = await readSavedDraft(drawingId);
  const kept = readWholeDraft(drawingId);
  if (kept) {
    const { document } = await readSavedDraft(drawingId, 0);
    const changes = diffDocuments(document!, withLayersFrom(kept.doc, document!));
    if (changes.length) {
      const pending = [{ operationId: `${session}:1`, operation: 'restore-browser-draft', baseRevision: 0, changes }];
      const doc = applyTransactions(document!, pending);
      return { draft: { doc, savedAt: kept.savedAt }, pending, conflict: saved.revision > 0, takenOver: [], unusable, held };
    }
    clearWholeDraft(drawingId);
  }
  return {
    draft: saved.document && { doc: saved.document, savedAt: saved.reverted ? null : saved.savedAt },
    pending: [], conflict: false, takenOver: [], unusable, held,
  };
}
