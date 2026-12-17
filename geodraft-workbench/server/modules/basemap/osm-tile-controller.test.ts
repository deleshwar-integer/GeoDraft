import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { EngineClient, EngineFile } from '../../http/engine-client.ts';
import { registerOsmTileController } from './osm-tile-controller.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/** An engine client that records which files it was asked for and answers with the given reply. */
function fakeEngine(reply: EngineFile | 'down' = { status: 200, contentType: 'image/png', body: PNG }) {
  const asked: string[] = [];
  const engine = {
    async file(path: string) {
      asked.push(path);
      if (reply === 'down') throw new Error('connect ECONNREFUSED');
      return reply;
    },
  } as unknown as EngineClient;
  return { engine, asked };
}

function get(engine: EngineClient, url: string) {
  const app = Fastify();
  registerOsmTileController(app, { engine });
  return app.inject({ method: 'GET', url });
}

describe('GET /api/osm-tiles/:z/:x/:y.png', () => {
  it('passes a tile through from the engine', async () => {
    const { engine, asked } = fakeEngine();
    const response = await get(engine, '/api/osm-tiles/18/67059/96889.png');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.rawPayload).toEqual(PNG);
    expect(asked).toEqual(['/api/osm-tiles/18/67059/96889.png']);
  });

  it.each([
    '/api/osm-tiles/20/0/0.png',
    '/api/osm-tiles/2/4/0.png',
    '/api/osm-tiles/2/0/4.png',
    '/api/osm-tiles/2/0/0.jpg',
    '/api/osm-tiles/a/0/0.png',
  ])('refuses %s without asking the engine', async url => {
    const { engine, asked } = fakeEngine();
    expect((await get(engine, url)).statusCode).toBe(400);
    expect(asked).toEqual([]);
  });

  it('answers 502 when the engine has no tile or is down', async () => {
    const missing = fakeEngine({ status: 502, contentType: 'application/json', body: Buffer.from('{}') });
    expect((await get(missing.engine, '/api/osm-tiles/1/0/0.png')).statusCode).toBe(502);
    const down = fakeEngine('down');
    const response = await get(down.engine, '/api/osm-tiles/1/0/0.png');
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toMatch(/automation server/);
  });
});
