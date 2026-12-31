import type { EditingState } from '../../../../shared/projects/project-api';
import { requestJson, sendJson } from '../../../shared/lib/http';

const editing = (drawingId: string) => `/api/drawings/${encodeURIComponent(drawingId)}/editing`;

export const readEditing = (id: string) => requestJson<EditingState>(editing(id));
/** Start editing, or say that this window is still at it. */
export const startEditing = (id: string, takeOver = false) => sendJson<EditingState>(editing(id), { takeOver });
export const askToEdit = (id: string) => sendJson<EditingState>(`${editing(id)}/request`, {});
/** Works while the page closes too. */
export const stopEditing = (id: string) => { navigator.sendBeacon(`${editing(id)}/release`); };
