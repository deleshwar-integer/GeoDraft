import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { EngineReply } from '../../http/engine-client.ts';
import type { CrsEngine } from './crs-contracts.ts';
import { registerCrsController } from './crs-controller.ts';

const BOUNDARY = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]] } };

/** An engine that records each call and answers from the reply a test sets. */
function fakeEngine(reply: EngineReply | Error = { status: 200, body: '{"results":[]}' }) {
  const calls: Array<{ call: string; body: object }> = [];
  const answer = (call: string) => async (body: object) => {
    calls.push({ call, body });
    if (reply instanceof Error) throw reply;
    return reply;
  };
  const engine: CrsEngine = { search: answer('search'), suggest: answer('suggest'), preview: answer('preview') };
  return { engine, calls };
}

async function post(engine: CrsEngine, url: string, payload: unknown) {
  const app = Fastify();
  registerCrsController(app, { engine });
  return app.inject({ method: 'POST', url, payload: payload as object });
}

describe('POST /api/crs/search', () => {
  it('passes the query to the engine and returns its answer', async () => {
    const { engine, calls } = fakeEngine({ status: 200, body: '{"results":[{"id":"EPSG:3435"}]}' });
    const response = await post(engine, '/api/crs/search', { query: 'illinois', extra: 1 });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ results: [{ id: 'EPSG:3435' }] });
    expect(calls).toEqual([{ call: 'search', body: { query: 'illinois' } }]);
  });

  it.each([[{}], [{ query: 5 }], [{ query: 'x'.repeat(161) }], [[]]])('refuses %j without asking the engine', async payload => {
    const { engine, calls } = fakeEngine();
    const response = await post(engine, '/api/crs/search', payload);
    expect(response.statusCode).toBe(400);
    expect(calls).toEqual([]);
  });

  it('says to start the engine when it cannot be reached', async () => {
    const response = await post(fakeEngine(new Error('connect ECONNREFUSED')).engine, '/api/crs/search', { query: 'utm' });
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toMatch(/Start the Python automation server/);
  });
});

describe('POST /api/crs/suggest', () => {
  it('forwards the boundary and unit only', async () => {
    const { engine, calls } = fakeEngine();
    const response = await post(engine, '/api/crs/suggest', { boundary: BOUNDARY, unit: 'US survey foot', conversion_id: 'x' });
    expect(response.statusCode).toBe(200);
    expect(calls).toEqual([{ call: 'suggest', body: { boundary: BOUNDARY, unit: 'US survey foot' } }]);
  });

  it('works without a unit', async () => {
    const { engine, calls } = fakeEngine();
    await post(engine, '/api/crs/suggest', { boundary: BOUNDARY });
    expect(calls[0]?.body).toEqual({ boundary: BOUNDARY });
  });

  it.each([[{}], [{ boundary: 'text' }], [{ boundary: BOUNDARY, unit: 3 }], [{ boundary: BOUNDARY, unit: 'u'.repeat(33) }]])('refuses %j', async payload => {
    const { engine, calls } = fakeEngine();
    expect((await post(engine, '/api/crs/suggest', payload)).statusCode).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe('POST /api/crs (preview)', () => {
  it('forwards the boundary, base point and CAD settings only', async () => {
    const { engine, calls } = fakeEngine({ status: 200, body: '{"selected":{}}' });
    const cad = { target_crs: 'EPSG:3435', drawing_unit: 'foot', insertion_base: [0, 0] };
    const response = await post(engine, '/api/crs', { boundary: BOUNDARY, base_point: [-87.9, 42.4], cad, review_run: 'x' });
    expect(response.statusCode).toBe(200);
    expect(calls).toEqual([{ call: 'preview', body: { boundary: BOUNDARY, base_point: [-87.9, 42.4], cad: { target_crs: 'EPSG:3435', drawing_unit: 'foot' } } }]);
  });

  it('works with a boundary alone', async () => {
    const { engine, calls } = fakeEngine();
    await post(engine, '/api/crs', { boundary: BOUNDARY });
    expect(calls[0]?.body).toEqual({ boundary: BOUNDARY });
  });

  it('passes the engine\'s own refusal through with its status', async () => {
    const refusal = { status: 400, body: '{"error":"Enter a valid coordinate system code or WKT definition."}' };
    const response = await post(fakeEngine(refusal).engine, '/api/crs', { boundary: BOUNDARY, cad: { target_crs: 'nonsense' } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(/coordinate system/);
  });

  it.each([
    [{}], [{ boundary: BOUNDARY, base_point: [1] }], [{ boundary: BOUNDARY, base_point: ['a', 'b'] }],
    [{ boundary: BOUNDARY, cad: 'auto' }], [{ boundary: BOUNDARY, cad: { target_crs: 7 } }],
    [{ boundary: BOUNDARY, cad: { drawing_unit: ['foot'] } }], [{ boundary: BOUNDARY, cad: { target_crs: 'x'.repeat(16_385) } }],
  ])('refuses %j', async payload => {
    const { engine, calls } = fakeEngine();
    expect((await post(engine, '/api/crs', payload)).statusCode).toBe(400);
    expect(calls).toEqual([]);
  });
});
