import type { DrawingReference, ReferenceLines, ReferenceRequest } from '../../../../shared/references/reference-api';
import { requestJson, sendJson } from '../../../shared/lib/http';

const url = (drawingId: string) => `/api/drawings/${encodeURIComponent(drawingId)}/references`;

export const getReferences = (drawingId: string) => requestJson<DrawingReference[]>(url(drawingId));
/** Returns the new list. */
export const changeReferences = (drawingId: string, request: ReferenceRequest) => sendJson<DrawingReference[]>(url(drawingId), request);
export const getReferenceLines = (drawingId: string, id: string) => requestJson<ReferenceLines>(`${url(drawingId)}/${id}`);
