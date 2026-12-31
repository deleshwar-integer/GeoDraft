import type { Checkpoint, CheckpointDocument } from '../../../../shared/draft/checkpoint-api';
import { requestJson, sendJson } from '../../../shared/lib/http';

const url = (drawingId: string) => `/api/drawings/${encodeURIComponent(drawingId)}/checkpoints`;

/** Newest first. */
export const getCheckpoints = (drawingId: string) => requestJson<Checkpoint[]>(url(drawingId));
export const getCheckpointDocument = (drawingId: string, id: string) => requestJson<CheckpointDocument>(`${url(drawingId)}/${encodeURIComponent(id)}`);
/** Keeps the drawing as it is saved. */
export const makeCheckpoint = (drawingId: string, name: string, comment: string) => sendJson<{ id: string }>(url(drawingId), { name, comment });
