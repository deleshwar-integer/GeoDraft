import type { EngineClient, EngineFile, EngineReply } from '../../http/engine-client.ts';
import type { SatelliteEngine } from './satellite-contracts.ts';

/**
 * Google satellite imagery through the engine, which holds the Google key. The engine hands out its tile address
 * (a secret that changes every time it starts) on request; it is kept here and never passed on to a browser.
 */
export class HttpSatelliteEngine implements SatelliteEngine {
  private readonly client: EngineClient;
  private address: string | null | undefined;

  constructor(client: EngineClient) {
    this.client = client;
  }

  async available() {
    return (await this.endpoint(true)) !== null;
  }

  tile(zoom: number, x: number, y: number) {
    return this.ask(endpoint => this.client.file(`${endpoint}/${zoom}/${x}/${y}`));
  }

  viewport(query: URLSearchParams) {
    return this.ask(endpoint => this.client.text(`${endpoint}/viewport?${query}`));
  }

  async streetViewKey() {
    const reply = await this.client.text('/api/google-street-view');
    if (reply.status !== 200) return null;
    const { key } = JSON.parse(reply.body) as { key?: unknown };
    return typeof key === 'string' && key !== '' ? key : null;
  }

  /** Ask with the tile address, and once more with a fresh one if the engine has restarted since it was read. */
  private async ask<T extends EngineFile | EngineReply>(request: (endpoint: string) => Promise<T>): Promise<T | null> {
    let endpoint = await this.endpoint(false);
    if (endpoint === null) return null;
    const reply = await request(endpoint);
    if (reply.status !== 404) return reply;
    endpoint = await this.endpoint(true);
    return endpoint === null ? null : request(endpoint);
  }

  private async endpoint(refresh: boolean) {
    if (refresh || this.address === undefined) {
      const reply = await this.client.text('/api/google-satellite');
      const value = reply.status === 200 ? (JSON.parse(reply.body) as { endpoint?: unknown }).endpoint : null;
      this.address = typeof value === 'string' && value.startsWith('/api/google-satellite/') ? value : null;
    }
    return this.address;
  }
}
