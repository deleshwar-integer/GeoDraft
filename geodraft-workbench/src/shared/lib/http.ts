export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Read the message the API puts in a failed JSON response. */
export async function errorMessage(response: Response) {
  const value = await response.json().catch(() => null);
  return value?.error || value?.message || `Request failed (${response.status}).`;
}

export async function requestJson<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  if (!response.ok) throw new ApiError(await errorMessage(response), response.status);
  return response.json();
}
