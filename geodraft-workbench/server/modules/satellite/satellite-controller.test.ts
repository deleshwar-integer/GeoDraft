import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { EngineFile, EngineReply } from '../../http/engine-client.ts';
import type { SatelliteEngine } from './satellite-contracts.ts';
import { registerSatelliteController, upstreamStatus } from './satellite-controller.ts';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

interface Replies {
  available?: boolean;
  tile?: EngineFile | null;
  viewport?: EngineReply | null;
  down?: boolean;
  key?: string | null;
}

/** An engine that records what it was asked and answers from the replies a test sets. */
function fakeEngine(replies: Replies = {}) {
  const asked: string[] = [];
  const engine: SatelliteEngine = {
    async available() {
      if (replies.down) throw new Error('connect ECONNREFUSED');
      return replies.available ?? true;
    },
    async tile(zoom, x, y) {
      asked.push(`tile ${zoom}/${x}/${y}`);
      if (replies.down) throw new Error('connect ECONNREFUSED');
      return replies.tile === undefined ? { status: 200, contentType: 'image/jpeg', body: JPEG, cacheHeaders: { 'cache-control': 'private, max-age=120', age: '10' } } : replies.tile;
    },
    async viewport(query) {
      asked.push(`viewport ${query}`);
      if (replies.down) throw new Error('connect ECONNREFUSED');
      return replies.viewport === undefined ? { status: 200, body: '{"copyright":"Imagery ©2026 Airbus"}' } : replies.viewport;
    },
    async streetViewKey() {
      if (replies.down) throw new Error('connect ECONNREFUSED');
      return replies.key === undefined ? 'browser-key' : replies.key;
    },
  };
  return { engine, asked };
}

function get(engine: SatelliteEngine, url: string) {
  const app = Fastify();
  registerSatelliteController(app, { engine });
  return app.inject({ method: 'GET', url });
}

describe('GET /api/google-satellite', () => {
  it('says whether Google imagery is set up, and nothing else', async () => {
    const yes = await get(fakeEngine({ available: true }).engine, '/api/google-satellite');
    expect(yes.json()).toEqual({ available: true });
    const no = await get(fakeEngine({ available: false }).engine, '/api/google-satellite');
    expect(no.json()).toEqual({ available: false });
  });

  it('says to start the engine when it cannot be reached', async () => {
    const response = await get(fakeEngine({ down: true }).engine, '/api/google-satellite');
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toMatch(/Start the Python automation server/);
  });
});

describe('GET /api/google-satellite/tiles/:z/:x/:y', () => {
  it('returns the tile the engine fetched', async () => {
    const { engine, asked } = fakeEngine();
    const response = await get(engine, '/api/google-satellite/tiles/19/139913/187660');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers['cache-control']).toBe('private, max-age=120');
    expect(response.headers.age).toBe('10');
    expect(response.rawPayload.equals(JPEG)).toBe(true);
    expect(asked).toEqual(['tile 19/139913/187660']);
  });

  it.each([
    ['/api/google-satellite/tiles/21/0/0'],
    ['/api/google-satellite/tiles/abc/0/0'],
    ['/api/google-satellite/tiles/2/4/0'],
    ['/api/google-satellite/tiles/2/0/4'],
    ['/api/google-satellite/tiles/2/-1/0'],
    ['/api/google-satellite/tiles/2/1.5/0'],
    ['/api/google-satellite/tiles/2/00000000/0'],
  ])('refuses %s without asking the engine', async url => {
    const { engine, asked } = fakeEngine();
    const response = await get(engine, url);
    expect(response.statusCode).toBe(400);
    expect(asked).toEqual([]);
  });

  it('says Google is not set up when the engine has no key', async () => {
    const response = await get(fakeEngine({ tile: null }).engine, '/api/google-satellite/tiles/5/10/10');
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toMatch(/GOOGLE_MAPS_API_KEY/);
  });

  it('turns a failure at Google into a plain error without passing its detail on', async () => {
    const failed: EngineFile = { status: 502, contentType: 'application/json', body: Buffer.from('{"error":"key AIza-secret"}') };
    const response = await get(fakeEngine({ tile: failed }).engine, '/api/google-satellite/tiles/5/10/10');
    expect(response.statusCode).toBe(502);
    expect(response.body).not.toContain('AIza-secret');
  });

  it('tells a place Google has no imagery of apart from a fault, by its 404', async () => {
    const missing: EngineFile = {
      status: 502, contentType: 'application/json',
      body: Buffer.from('{"error": "Google satellite request failed (HTTP 404). Check Map Tiles API access."}'),
    };
    const none = await get(fakeEngine({ tile: missing }).engine, '/api/google-satellite/tiles/18/150000/190000');
    expect(none.statusCode).toBe(404);
    expect(none.json().error).toMatch(/no satellite imagery/);

    const refused: EngineFile = { ...missing, body: Buffer.from('{"error": "Google satellite request failed (HTTP 403). Check Map Tiles API access."}') };
    expect((await get(fakeEngine({ tile: refused }).engine, '/api/google-satellite/tiles/18/150000/190000')).statusCode).toBe(502);
  });

  it('says to start the engine when it cannot be reached', async () => {
    const response = await get(fakeEngine({ down: true }).engine, '/api/google-satellite/tiles/5/10/10');
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toMatch(/Start the Python automation server/);
  });
});

describe('GET /api/google-satellite/viewport', () => {
  const edges = 'zoom=18&north=42.432&south=42.43&east=-87.905&west=-87.909';

  it('returns the copyright line for the visible map', async () => {
    const { engine, asked } = fakeEngine();
    const response = await get(engine, `/api/google-satellite/viewport?${edges}`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ copyright: 'Imagery ©2026 Airbus' });
    expect(asked).toEqual(['viewport north=42.432&south=42.43&east=-87.905&west=-87.909&zoom=18']);
  });

  it.each([
    ['zoom=18&north=42.432&south=42.43&east=-87.905'],
    ['zoom=18&north=95&south=42.43&east=-87.905&west=-87.909'],
    ['zoom=18&north=42.432&south=42.43&east=-187.905&west=-87.909'],
    ['zoom=18&north=abc&south=42.43&east=-87.905&west=-87.909'],
    ['zoom=21&north=42.432&south=42.43&east=-87.905&west=-87.909'],
    ['zoom=18.5&north=42.432&south=42.43&east=-87.905&west=-87.909'],
    ['zoom=18&north=42.432&south=42.43&east=-87.905&west=-87.909&west=1'],
    ['zoom=18&north=42.432&south=42.43&east=-87.905&west=%20-87.9'],
  ])('refuses %s without asking the engine', async query => {
    const { engine, asked } = fakeEngine();
    const response = await get(engine, `/api/google-satellite/viewport?${query}`);
    expect(response.statusCode).toBe(400);
    expect(asked).toEqual([]);
  });

  it('forwards only the numbers it checked, not extra query fields', async () => {
    const { engine, asked } = fakeEngine();
    await get(engine, `/api/google-satellite/viewport?${edges}&key=stolen&session=x`);
    expect(asked[0]).not.toMatch(/key|session/);
  });

  it('says Google is not set up when the engine has no key', async () => {
    const response = await get(fakeEngine({ viewport: null }).engine, `/api/google-satellite/viewport?${edges}`);
    expect(response.statusCode).toBe(404);
  });
});

describe('GET /api/google-street-view', () => {
  it('gives the page the key for the Maps JavaScript API and says not to cache it', async () => {
    const response = await get(fakeEngine({ key: 'browser-key' }).engine, '/api/google-street-view');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ key: 'browser-key' });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('gives no key when Google is not set up', async () => {
    const response = await get(fakeEngine({ key: null }).engine, '/api/google-street-view');
    expect(response.json()).toEqual({ key: null });
  });

  it('says to start the engine when it cannot be reached', async () => {
    const response = await get(fakeEngine({ down: true }).engine, '/api/google-street-view');
    expect(response.statusCode).toBe(502);
  });
});

describe('upstreamStatus', () => {
  it('reads the status the engine wrote into its error', () => {
    expect(upstreamStatus(Buffer.from('{"error": "Google satellite request failed (HTTP 404). Check access."}'))).toBe(404);
    expect(upstreamStatus(Buffer.from('{"error": "Google satellite request failed (HTTP 403)."}'))).toBe(403);
  });

  it('gives null for anything else', () => {
    for (const body of ['{"error": "unavailable"}', '{"error": 5}', '{}', 'not json', '']) {
      expect(upstreamStatus(Buffer.from(body))).toBeNull();
    }
  });
});
