import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerRunController } from './run-controller';
import { HttpRunEngine } from './http-run-engine';
import { EngineClient } from '../../http/engine-client';
import type { RunEngine, RunArtifactStore } from './run-contracts';

const artifacts: RunArtifactStore = {
  catalog: async () => null, findArtifact: async () => null, readReport: async () => null,
};
const base: RunEngine = {
  start: async () => ({ status: 200, body: '{}' }),
  getStatus: async () => ({ status: 200, body: '{}' }),
  exportDraft: async () => ({ status: 200, contentType: 'application/dxf', body: Buffer.alloc(0) }),
};

describe('parcel preview route', () => {
  it('forwards the base point and explicit fallback selection', async () => {
    const app = Fastify();
    let received: object | undefined;
    registerRunController(app, { artifacts, engine: { ...base, previewParcels: async body => {
      received = body;
      return { status: 200, body: JSON.stringify({ geojson: { type: 'FeatureCollection', features: [] }, report: { status: 'unsupported' } }) };
    } } });
    try {
      const input = { base_point: [-87.91, 42.43], radius_m: 500, parcels: { enabled: true, mode: 'auto', allow_regrid: false } };
      const reply = await app.inject({ method: 'POST', url: '/api/parcels/preview', payload: input });
      expect(reply.statusCode).toBe(200);
      expect(received).toEqual(input);
      expect(reply.json().report.status).toBe('unsupported');
    } finally { await app.close(); }
  });
  it('does not pretend preview is supported by an older engine', async () => {
    const app = Fastify();
    registerRunController(app, { artifacts, engine: base });
    try {
      expect((await app.inject({ method: 'POST', url: '/api/parcels/preview', payload: {} })).statusCode).toBe(503);
    } finally { await app.close(); }
  });
  it('uses the engine preview route with a suitable acquisition timeout', async () => {
    const calls: unknown[][] = [];
    const client = new EngineClient(new URL('http://127.0.0.1:8000'));
    client.postJson = async (...args) => { calls.push(args); return { status: 200, body: '{}' }; };
    await new HttpRunEngine(client).previewParcels({ base_point: [-87.91, 42.43] });
    expect(calls).toEqual([['/api/parcels/preview', { base_point: [-87.91, 42.43] }, 240_000]]);
  });
});


it('starts previews quickly and forwards live progress snapshots', async () => {
  const app = Fastify();
  const id = 'a'.repeat(32);
  const event = { sequence: 1, source: 'County GIS', status: 'running', message: 'Downloading outlines.' };
  registerRunController(app, { artifacts, engine: { ...base,
    startParcelPreview: async () => ({ status: 202, body: JSON.stringify({ id, status: 'running' }) }),
    getParcelPreview: async key => ({ status: 200, body: JSON.stringify({ id: key, status: 'running', events: [event], result: null }) }),
  } });
  try {
    expect((await app.inject({ method: 'POST', url: '/api/parcels/preview/start', payload: {} })).statusCode).toBe(202);
    const progress = await app.inject({ url: '/api/parcels/previews/' + id });
    expect(progress.statusCode).toBe(200);
    expect(progress.json().events).toEqual([event]);
    expect(progress.json().result).toBeNull();
    expect((await app.inject({ url: '/api/parcels/previews/not-a-run' })).statusCode).toBe(400);
  } finally { await app.close(); }
});
