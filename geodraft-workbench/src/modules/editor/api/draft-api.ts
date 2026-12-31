import type { RestoreReply, RestoreRequest } from '../../../../shared/draft/checkpoint-api';
import type { SavedDraft, SaveReply, SaveRequest } from '../../../../shared/draft/draft-api';
import type { DraftTransaction } from '../../../../shared/draft/draft-transactions';
import { ApiError, apiFetch, errorMessage, requestJson, sendJson } from '../../../shared/lib/http';

const draftUrl = (drawingId: string) => `/api/drawings/${encodeURIComponent(drawingId)}/draft`;

/** The saved lines of a drawing, or the drawing as it was at an earlier revision. Revision 0 is what the engine extracted. */
export function readSavedDraft(drawingId: string, revision?: number): Promise<SavedDraft> {
  return requestJson(draftUrl(drawingId) + (revision === undefined ? '' : `?revision=${revision}`));
}

/** Make the saved drawing what it was at a checkpoint, or what the engine extracted. The server keeps the present one as a checkpoint first. */
export const restoreDrawing = (drawingId: string, checkpoint: string | null) =>
  sendJson<RestoreReply>(`/api/drawings/${encodeURIComponent(drawingId)}/restore`, { checkpoint } satisfies RestoreRequest);

/** Save confirmed edits. `conflict` is true when the drawing was changed elsewhere, and then nothing new is saved. */
export async function saveTransactions(drawingId: string, transactions: DraftTransaction[]): Promise<SaveReply & { conflict: boolean }> {
  const request: SaveRequest = { transactions };
  const response = await apiFetch(draftUrl(drawingId), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok && response.status !== 409) throw new ApiError(await errorMessage(response), response.status);
  return { ...await response.json() as SaveReply, conflict: response.status === 409 };
}
