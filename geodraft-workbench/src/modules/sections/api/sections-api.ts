import type { Section, SectionChanges } from '../../../../shared/sections/section-api';
import { requestJson, sendJson } from '../../../shared/lib/http';

const url = (drawingId: string) => `/api/drawings/${encodeURIComponent(drawingId)}/sections`;

/** In the order of the list. */
export const getSections = (drawingId: string) => requestJson<Section[]>(url(drawingId));
/** Makes all the changes or none, and returns the new list. */
export const changeSections = (drawingId: string, changes: SectionChanges) => sendJson<Section[]>(url(drawingId), changes);
