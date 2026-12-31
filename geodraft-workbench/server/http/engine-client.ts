export interface EngineReply {
  status: number;
  body: string;
}

export interface EngineFile {
  status: number;
  contentType: string;
  disposition?: string;
  cacheHeaders?: Record<string, string>;
  body: Buffer;
}

/** The engine answers quickly except for work it does while the request waits, such as a field upload. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** The engine was reached, but did not finish in time. */
export function isTimeout(error: unknown) {
  return error instanceof Error && error.name === 'TimeoutError';
}

/** The Python automation engine over HTTP. Every API module that talks to it shares one client. */
export class EngineClient {
  private readonly baseUrl: URL;

  constructor(baseUrl: URL) {
    this.baseUrl = baseUrl;
  }

  /** The engine's reply as text, whatever its status. A network failure or timeout throws. */
  async text(path: string, options?: RequestInit, timeoutMs?: number): Promise<EngineReply> {
    const response = await this.fetch(path, options, timeoutMs);
    return { status: response.status, body: await response.text() };
  }

  /** The engine's reply as a file, whatever its status. A network failure or timeout throws. */
  async file(path: string, options?: RequestInit, timeoutMs?: number): Promise<EngineFile> {
    const response = await this.fetch(path, options, timeoutMs);
    return {
      status: response.status,
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
      disposition: response.headers.get('content-disposition') ?? undefined,
      cacheHeaders: Object.fromEntries(['cache-control', 'age', 'expires', 'etag', 'last-modified']
        .flatMap(name => { const value = response.headers.get(name); return value === null ? [] : [[name, value]]; })),
      body: Buffer.from(await response.arrayBuffer()),
    };
  }

  /** A JSON POST. */
  postJson(path: string, body: object, timeoutMs?: number): Promise<EngineReply> {
    return this.text(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, timeoutMs);
  }

  private fetch(path: string, options?: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS) {
    return fetch(new URL(path, this.baseUrl), {
      ...options,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
  }
}
