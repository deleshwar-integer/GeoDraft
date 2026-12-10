import type { EngineClient } from '../../http/engine-client.ts';
import type { BoundaryEngine } from './boundary-contracts.ts';

export class HttpBoundaryEngine implements BoundaryEngine {
  private readonly client: EngineClient;

  constructor(client: EngineClient) {
    this.client = client;
  }

  convert(body: object) {
    return this.client.postJson('/api/boundary/convert', body);
  }
}
