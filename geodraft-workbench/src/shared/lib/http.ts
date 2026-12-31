export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Sent on the window when the server no longer knows who this is. */
export const SIGNED_OUT_EVENT = 'geodraft:signed-out';

/** `fetch` for our own API. Every request goes through here, so that the app notices when the session has ended. */
export async function apiFetch(path: string, options?: RequestInit): Promise<Response> {
  const response = await fetch(path, options);
  if (response.status === 401) globalThis.dispatchEvent?.(new Event(SIGNED_OUT_EVENT));
  return response;
}

/** Read the message the API puts in a failed JSON response. */
export async function errorMessage(response: Response) {
  const value = await response.json().catch(() => null);
  return value?.error || value?.message || `Request failed (${response.status}).`;
}

export async function requestJson<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await apiFetch(path, options);
  if (!response.ok) throw new ApiError(await errorMessage(response), response.status);
  return response.status === 204 ? undefined as T : response.json();
}

/** A JSON POST. */
export const sendJson = <T>(path: string, body: unknown): Promise<T> =>
  requestJson<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
