import type { EngineClient } from '../../http/engine-client.ts';
import type { CrsEngine } from './crs-contracts.ts';

export class HttpCrsEngine implements CrsEngine {
  private readonly client: EngineClient;

  constructor(client: EngineClient) {
    this.client = client;
  }

  search(body: object) {
    return this.client.postJson('/api/crs/search', body);
  }

  suggest(body: object) {
    return this.client.postJson('/api/crs/suggest', body);
  }

  preview(body: object) {
    return this.client.postJson('/api/crs', body);
  }
}
