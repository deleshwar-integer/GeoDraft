import type { EngineClient } from '../../http/engine-client.ts';
import type { PlatEngine } from './plat-contracts.ts';

/** Reading the GeoPackage and matching its points to mapped roads can take minutes, so the upload waits far longer than other calls. */
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

export class HttpPlatEngine implements PlatEngine {
  private readonly client: EngineClient;

  constructor(client: EngineClient) {
    this.client = client;
  }

  upload(contentType: string, body: Buffer, uploadId?: string) {
    const headers: Record<string, string> = { 'content-type': contentType };
    if (uploadId) headers['x-plat-upload-id'] = uploadId;
    return this.client.text('/api/plats/upload', { method: 'POST', headers, body: new Uint8Array(body) }, UPLOAD_TIMEOUT_MS);
  }

  getProgress(id: string) {
    return this.client.text('/api/plats/progress/' + encodeURIComponent(id));
  }

  getFile(id: string, name: string) {
    return this.client.file('/plat-runs/' + encodeURIComponent(id) + '/' + encodeURIComponent(name));
  }
}
