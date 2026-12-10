import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { EngineReply } from '../../http/engine-client.ts';
import type { BoundaryEngine } from './boundary-contracts.ts';
import { registerBoundaryController } from './boundary-controller.ts';

const BOUNDARY = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]] } };

function fakeEngine(reply: EngineReply | Error) {
  const calls: object[] = [];
  const engine: BoundaryEngine = {
    async convert(body) {
      calls.push(body);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { engine, calls };
}

async function preview(engine: BoundaryEngine, payload: unknown) {
  const app = Fastify();
  registerBoundaryController(app, { engine });
  return app.inject({ method: 'POST', url: '/api/boundary/preview', payload: payload as object });
}

describe('POST /api/boundary/preview', () => {
  it('sends the boundary to the engine as a GeoJSON file and answers with the area count only', async () => {
    const { engine, calls } = fakeEngine({ status: 200, body: JSON.stringify({ success: true, zone_count: 1, geojson: { big: 'document' }, conversion_id: 'c' }) });
    const response = await preview(engine, { boundary: BOUNDARY });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ zones: 1 });
    const sent = calls[0] as { filename: string; mime: string; content_base64: string };
    expect(sent.filename).toBe('boundary.geojson');
    expect(sent.mime).toBe('application/geo+json');
    expect(JSON.parse(Buffer.from(sent.content_base64, 'base64').toString('utf8'))).toEqual(BOUNDARY);
  });

  it('passes the engine\'s refusal through with its status', async () => {
    const refusal = { status: 400, body: '{"error":"The boundary polygon is not valid."}' };
    const response = await preview(fakeEngine(refusal).engine, { boundary: BOUNDARY });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('The boundary polygon is not valid.');
  });

  it.each([[{}], [{ boundary: 'text' }], [{ boundary: [BOUNDARY] }], [[]]])('refuses %j without asking the engine', async payload => {
    const { engine, calls } = fakeEngine({ status: 200, body: '{}' });
    expect((await preview(engine, payload)).statusCode).toBe(400);
    expect(calls).toEqual([]);
  });

  it('says to start the engine when it cannot be reached', async () => {
    const response = await preview(fakeEngine(new Error('connect ECONNREFUSED')).engine, { boundary: BOUNDARY });
    expect(response.statusCode).toBe(502);
  });

  it('answers 502 when the engine sends something that is not JSON', async () => {
    const response = await preview(fakeEngine({ status: 200, body: 'not json' }).engine, { boundary: BOUNDARY });
    expect(response.statusCode).toBe(502);
  });
});
