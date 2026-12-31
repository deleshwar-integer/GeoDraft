import type { SavedDraft, SaveReply, SaveRequest } from '../../../../shared/draft/draft-api';
import type { DraftTransaction } from '../../../../shared/draft/draft-transactions';
import { ApiError, apiFetch, errorMessage, requestJson } from '../../../shared/lib/http';

const draftUrl = (runId: string) => `/api/drawings/${encodeURIComponent(runId)}/draft`;

/** The saved draft of a run, or the drawing as it was at an earlier revision. Revision 0 is what the engine extracted. */
export function readSavedDraft(runId: string, revision?: number): Promise<SavedDraft> {
  return requestJson(draftUrl(runId) + (revision === undefined ? '' : `?revision=${revision}`));
}

/** Save confirmed edits. `conflict` is true when the drawing was changed elsewhere, and then nothing new is saved. */
export async function saveTransactions(runId: string, transactions: DraftTransaction[]): Promise<SaveReply & { conflict: boolean }> {
  const request: SaveRequest = { transactions };
  const response = await apiFetch(draftUrl(runId), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok && response.status !== 409) throw new ApiError(await errorMessage(response), response.status);
  return { ...await response.json() as SaveReply, conflict: response.status === 409 };
}
