import type { EngineClient } from '../../http/engine-client.ts';
import type { RunEngine } from './run-contracts.ts';

/** A large drawing takes several seconds, and much longer while the computer is busy. */
const EXPORT_TIMEOUT_MS = 120_000;

export class HttpRunEngine implements RunEngine {
  private readonly client: EngineClient;

  constructor(client: EngineClient) {
    this.client = client;
  }

  getStatus(id: string) {
    return this.client.text('/api/runs/' + encodeURIComponent(id));
  }

  startParcelPreview(body: object) {
    return this.client.postJson('/api/parcels/preview/start', body);
  }

  parcelOriginal(id: string) {
    return this.client.file('/api/runs/' + encodeURIComponent(id) + '/parcel-original.geojson');
  }

  parcelDisplay(id: string) {
    return this.client.file('/api/runs/' + encodeURIComponent(id) + '/parcel-display.geojson');
  }

  getParcelPreview(id: string) {
    return this.client.text('/api/parcels/previews/' + encodeURIComponent(id));
  }

  previewParcels(body: object) {
    return this.client.postJson('/api/parcels/preview', body, 240_000);
  }

  start(body: object) {
    return this.client.postJson('/api/runs', body);
  }

  exportDraft(id: string, body: object) {
    return this.client.file('/api/runs/' + encodeURIComponent(id) + '/manual-draft', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, EXPORT_TIMEOUT_MS);
  }
}
