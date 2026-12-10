import { requestJson } from '../../../shared/lib/http';

/** Ask the engine to read a boundary the way an extraction would. It answers with the number of areas, or an error that says what is wrong. */
export function previewBoundary(boundary: unknown, signal?: AbortSignal) {
  return requestJson<{ zones: number }>('/api/boundary/preview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ boundary }),
    signal,
  });
}
