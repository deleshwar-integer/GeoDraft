import { requestJson } from '../../../shared/lib/http';

/** Whether the engine has a Google key, so Google Satellite can be offered. */
export async function getGoogleAvailable() {
  return (await requestJson<{ available: boolean }>('/api/google-satellite')).available;
}

/** The copyright line Google requires beside its imagery, for the area `params` describe. */
export async function getGoogleCopyright(params: URLSearchParams, signal: AbortSignal) {
  return (await requestJson<{ copyright: string }>('/api/google-satellite/viewport?' + params, { signal })).copyright;
}

/** The key for Google's Maps JavaScript API, which runs in the browser. Null when Google is not set up. */
export async function getStreetViewKey() {
  return (await requestJson<{ key: string | null }>('/api/google-street-view')).key;
}
