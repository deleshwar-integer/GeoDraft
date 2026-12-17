import { describe, expect, it } from 'vitest';
import type { EngineClient, EngineFile, EngineReply } from '../../http/engine-client.ts';
import { HttpSatelliteEngine } from './http-satellite-engine.ts';

const TILE: EngineFile = { status: 200, contentType: 'image/jpeg', body: Buffer.from([1, 2, 3]) };
const NOT_FOUND: EngineFile = { status: 404, contentType: 'application/json', body: Buffer.from('{}') };

/** A client for an engine whose tile address is `address.current`; it serves tiles only there. Change it to simulate a restart. */
function fakeClient(initial: string | null) {
  const address: { current: string | null; key: unknown } = { current: initial, key: 'browser-key' };
  const paths: string[] = [];
  const client = {
    async text(path: string): Promise<EngineReply> {
      paths.push(path);
      if (path === '/api/google-satellite') return { status: 200, body: JSON.stringify({ endpoint: address.current }) };
      if (path === '/api/google-street-view') return { status: 200, body: JSON.stringify({ key: address.key }) };
      return { status: 200, body: '{"copyright":"x"}' };
    },
    async file(path: string): Promise<EngineFile> {
      paths.push(path);
      return address.current !== null && path.startsWith(`${address.current}/`) ? TILE : NOT_FOUND;
    },
  } as unknown as EngineClient;
  return { client, paths, address };
}

describe('HttpSatelliteEngine', () => {
  it('asks the engine for its tile address once and reuses it', async () => {
    const { client, paths } = fakeClient('/api/google-satellite/secret-one');
    const engine = new HttpSatelliteEngine(client);
    await engine.tile(5, 1, 2);
    await engine.tile(5, 1, 3);
    expect(paths).toEqual([
      '/api/google-satellite', '/api/google-satellite/secret-one/5/1/2', '/api/google-satellite/secret-one/5/1/3',
    ]);
  });

  it('reads the new address when the engine has restarted and the old one no longer works', async () => {
    const { client, paths, address } = fakeClient('/api/google-satellite/old');
    const engine = new HttpSatelliteEngine(client);
    expect((await engine.tile(5, 1, 2))?.status).toBe(200);

    address.current = '/api/google-satellite/new';
    paths.length = 0;
    expect((await engine.tile(5, 1, 2))?.status).toBe(200);
    expect(paths).toEqual([
      '/api/google-satellite/old/5/1/2', '/api/google-satellite', '/api/google-satellite/new/5/1/2',
    ]);
  });

  it('has no tiles and no copyright line when the engine has no key', async () => {
    const { client, paths } = fakeClient(null);
    const engine = new HttpSatelliteEngine(client);
    expect(await engine.available()).toBe(false);
    expect(await engine.tile(5, 1, 2)).toBeNull();
    expect(await engine.viewport(new URLSearchParams({ zoom: '5' }))).toBeNull();
    expect(paths.every(path => path === '/api/google-satellite')).toBe(true);
  });

  it('ignores an address that is not under the Google path', async () => {
    const { client } = fakeClient('https://evil.example/steal');
    expect(await new HttpSatelliteEngine(client).available()).toBe(false);
  });

  it('forwards the viewport query to the engine at the tile address', async () => {
    const { client, paths } = fakeClient('/api/google-satellite/abc');
    await new HttpSatelliteEngine(client).viewport(new URLSearchParams({ north: '1', zoom: '5' }));
    expect(paths.at(-1)).toBe('/api/google-satellite/abc/viewport?north=1&zoom=5');
  });

  it('reads the Street View key from the engine, and treats anything but a non-empty text as no key', async () => {
    const { client, address } = fakeClient('/api/google-satellite/abc');
    const engine = new HttpSatelliteEngine(client);
    expect(await engine.streetViewKey()).toBe('browser-key');
    for (const key of [null, '', 5, undefined]) {
      address.key = key;
      expect(await engine.streetViewKey()).toBeNull();
    }
  });
});

// Concurrent browser image requests should share discovery and identical in-flight tiles.
describe('concurrent satellite requests', () => {
  it('combines duplicate tiles without retaining completed responses', async () => {
    const { client, paths } = fakeClient('/api/google-satellite/shared');
    const engine = new HttpSatelliteEngine(client);
    await Promise.all([engine.tile(5, 1, 2), engine.tile(5, 1, 2), engine.tile(5, 1, 3)]);
    expect(paths).toEqual(['/api/google-satellite', '/api/google-satellite/shared/5/1/2', '/api/google-satellite/shared/5/1/3']);
    await engine.tile(5, 1, 2);
    expect(paths.filter(path => path.endsWith('/5/1/2'))).toHaveLength(2);
  });
});
