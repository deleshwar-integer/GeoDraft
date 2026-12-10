import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { EngineFile, EngineReply } from '../../http/engine-client.ts';
import type { PlatEngine } from './plat-contracts.ts';
import { registerPlatController } from './plat-controller.ts';

const SCAN_ID = 'b'.repeat(32);
const UPLOAD_ID = 'a'.repeat(32);
const CONTENT_TYPE = 'multipart/form-data; boundary=----geodraft';
const BODY = Buffer.from(
  '------geodraft\r\nContent-Disposition: form-data; name="field_unit"\r\n\r\nus-ft\r\n'
  + '------geodraft\r\nContent-Disposition: form-data; name="field"; filename="survey.gpkg"\r\n\r\nSQLite format 3\u0000\r\n------geodraft--\r\n',
);

interface Upload { contentType: string; body: Buffer; uploadId?: string }

/** An engine that records what it was asked and answers from the replies a test sets. */
function fakeEngine(replies: { upload?: EngineReply; file?: EngineFile; down?: boolean } = {}) {
  const uploads: Upload[] = [];
  const asked: string[] = [];
  const engine: PlatEngine = {
    async upload(contentType, body, uploadId) {
      if (replies.down) throw new Error('connect ECONNREFUSED');
      uploads.push({ contentType, body, uploadId });
      return replies.upload ?? { status: 201, body: '{}' };
    },
    async getProgress(id) {
      asked.push('progress:' + id);
      return { status: 200, body: '{"stage":"reading_field","elapsed":3}' };
    },
    async getFile(id, name) {
      asked.push('file:' + id + '/' + name);
      if (replies.down) throw new Error('connect ECONNREFUSED');
      return replies.file ?? { status: 200, contentType: 'application/geo+json', body: Buffer.from('{"type":"FeatureCollection","features":[]}') };
    },
  };
  return { engine, uploads, asked };
}

async function appWith(engine: PlatEngine) {
  const app = Fastify();
  await registerPlatController(app, { engine });
  return app;
}

const upload = (app: Awaited<ReturnType<typeof appWith>>, headers: Record<string, string> = {}) => app.inject({
  method: 'POST', url: '/api/plats/upload', payload: BODY,
  headers: { 'content-type': CONTENT_TYPE, 'x-plat-upload-id': UPLOAD_ID, ...headers },
});

describe('POST /api/plats/upload', () => {
  const engineScan = {
    mode: 'scan', field_points: 26, errors: [], preview: { covered: 26, roads: 10 },
    previews: [{ name: 'sheet.pdf', page: 1, url: `/plat-runs/${SCAN_ID}/evidence/x.png` }],
    artifacts: {
      'map.geojson': `/plat-runs/${SCAN_ID}/map.geojson`,
      'field_observations.json': `/plat-runs/${SCAN_ID}/field_observations.json`,
    },
  };

  it('hands the multipart body, its boundary and the progress ID to the engine untouched', async () => {
    const { engine, uploads } = fakeEngine({ upload: { status: 201, body: JSON.stringify(engineScan) } });
    const response = await upload(await appWith(engine));
    expect(response.statusCode).toBe(201);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].contentType).toBe(CONTENT_TYPE);
    expect(uploads[0].uploadId).toBe(UPLOAD_ID);
    expect(uploads[0].body.equals(BODY)).toBe(true);
  });

  it('turns the engine links into API links, adds the scan id and serves only the map', async () => {
    const { engine } = fakeEngine({ upload: { status: 201, body: JSON.stringify(engineScan) } });
    const scan = (await upload(await appWith(engine))).json();
    expect(scan.id).toBe(SCAN_ID);
    expect(scan.artifacts).toEqual({ 'map.geojson': `/api/plats/${SCAN_ID}/files/map.geojson` });
    expect(scan.previews).toBeUndefined();
    expect(scan).toMatchObject({ mode: 'scan', field_points: 26, preview: { covered: 26, roads: 10 } });
  });

  it('passes an engine refusal through with its status', async () => {
    const { engine } = fakeEngine({ upload: { status: 409, body: '{"error":"A plat upload is already processing."}' } });
    const response = await upload(await appWith(engine));
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'A plat upload is already processing.' });
  });

  it('answers 502 when the engine sends something that is not JSON', async () => {
    const { engine } = fakeEngine({ upload: { status: 201, body: '<html>' } });
    expect((await upload(await appWith(engine))).statusCode).toBe(502);
  });

  it('answers 502 when the engine is down', async () => {
    const { engine } = fakeEngine({ down: true });
    const response = await upload(await appWith(engine));
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toMatch(/Python automation server/);
  });

  it('refuses a progress ID that is not 32 hex characters, without calling the engine', async () => {
    const { engine, uploads } = fakeEngine();
    const response = await upload(await appWith(engine), { 'x-plat-upload-id': '../../etc/passwd' });
    expect(response.statusCode).toBe(400);
    expect(uploads).toHaveLength(0);
  });

  it('accepts an upload with no progress ID', async () => {
    const { engine, uploads } = fakeEngine({ upload: { status: 201, body: JSON.stringify(engineScan) } });
    const app = await appWith(engine);
    const response = await app.inject({ method: 'POST', url: '/api/plats/upload', payload: BODY, headers: { 'content-type': CONTENT_TYPE } });
    expect(response.statusCode).toBe(201);
    expect(uploads[0].uploadId).toBeUndefined();
  });

  it('refuses anything but a multipart form', async () => {
    const { engine, uploads } = fakeEngine();
    const app = await appWith(engine);
    const response = await app.inject({ method: 'POST', url: '/api/plats/upload', payload: { field: 'x' } });
    expect(response.statusCode).toBe(415);
    expect(uploads).toHaveLength(0);
  });

  it('does not make multipart bodies acceptable on other routes', async () => {
    const app = await appWith(fakeEngine().engine);
    app.post('/other', async () => ({ ok: true }));
    const response = await app.inject({ method: 'POST', url: '/other', payload: BODY, headers: { 'content-type': CONTENT_TYPE } });
    expect(response.statusCode).toBe(415);
  });
});

describe('GET /api/plats/progress/:id', () => {
  it('relays the engine progress', async () => {
    const { engine, asked } = fakeEngine();
    const response = await (await appWith(engine)).inject({ url: `/api/plats/progress/${UPLOAD_ID}` });
    expect(response.json()).toEqual({ stage: 'reading_field', elapsed: 3 });
    expect(asked).toEqual([`progress:${UPLOAD_ID}`]);
  });

  it('rejects a malformed ID without calling the engine', async () => {
    const { engine, asked } = fakeEngine();
    const response = await (await appWith(engine)).inject({ url: '/api/plats/progress/not-an-id' });
    expect(response.statusCode).toBe(400);
    expect(asked).toEqual([]);
  });
});

describe('GET /api/plats/:id/files/:name', () => {
  it('serves the saved map with the engine content type', async () => {
    const { engine, asked } = fakeEngine();
    const response = await (await appWith(engine)).inject({ url: `/api/plats/${SCAN_ID}/files/map.geojson` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/geo+json');
    expect(asked).toEqual([`file:${SCAN_ID}/map.geojson`]);
  });

  it('serves no other file of the saved scan, and only well-formed IDs', async () => {
    const { engine, asked } = fakeEngine();
    const app = await appWith(engine);
    for (const url of [`/api/plats/${SCAN_ID}/files/field_observations.json`, `/api/plats/${SCAN_ID}/files/plat_draft.dxf`,
      '/api/plats/short/files/map.geojson', `/api/plats/${SCAN_ID.toUpperCase()}/files/map.geojson`]) {
      expect((await app.inject({ url })).statusCode, url).toBe(404);
    }
    expect(asked).toEqual([]);
  });

  it('passes on the engine 404 for a scan it does not have', async () => {
    const { engine } = fakeEngine({ file: { status: 404, contentType: 'application/json', body: Buffer.from('{"error":"Plat output not found."}') } });
    expect((await (await appWith(engine)).inject({ url: `/api/plats/${SCAN_ID}/files/map.geojson` })).statusCode).toBe(404);
  });

  it('answers 502 when the engine is down', async () => {
    const { engine } = fakeEngine({ down: true });
    expect((await (await appWith(engine)).inject({ url: `/api/plats/${SCAN_ID}/files/map.geojson` })).statusCode).toBe(502);
  });
});
