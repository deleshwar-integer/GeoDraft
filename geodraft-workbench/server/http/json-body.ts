/** The request body as a plain JSON object, or null when it is missing, a list or a scalar. */
export function jsonObject(body: unknown): Record<string, unknown> | null {
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
}
