import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { readServerConfig } from '../../config.ts';
import type { SmartDraftingEngine } from './smart-drafting-contracts.ts';
import { registerSmartDraftingController } from './smart-drafting-controller.ts';

const RUN = 'a'.repeat(32);
const ok = (body: unknown) => Promise.resolve({ status: 200, body: JSON.stringify(body) });

function server(enabled = true, overrides: Partial<SmartDraftingEngine> = {}) {
  const engine: SmartDraftingEngine = {
    read: vi.fn((_, query) => ok({ query })), run: vi.fn((_, task) => ok({ task })), startBatch: vi.fn(() => ok({ id: RUN })), batch: vi.fn(() => ok({ status: 'running' })),
    cancelBatch: vi.fn(() => ok({})), batchReport: vi.fn(async () => ({ status: 200, contentType: 'text/csv', disposition: 'attachment; filename="r.csv"', body: Buffer.from('run') })), ...overrides,
  };
  const app = Fastify();
  registerSmartDraftingController(app, { engine, enabled });
  return { app, engine };
}

describe('smart drafting routes', () => {
  it('passes each task to the engine with its body', async () => {
    const { app, engine } = server();
    expect((await app.inject({ url: `/api/runs/${RUN}/drafting/context` })).json()).toEqual({ query: 'context' });
    const reply = await app.inject({ method: 'POST', url: `/api/runs/${RUN}/drafting/references/remove`, payload: { id: 'x' } });
    expect(reply.json()).toEqual({ task: 'references/remove' });
    expect(engine.run).toHaveBeenCalledWith(RUN, 'references/remove', { id: 'x' });
  });

  it('sends the report of a batch as a download', async () => {
    const reply = await server().app.inject({ url: `/api/drafting/batch/${RUN}/report.csv` });
    expect(reply.headers['content-disposition']).toContain('r.csv');
    expect(reply.body).toBe('run');
  });

  it.each([
    ['GET', '/api/runs/..%2Fsecret/drafting/context', undefined], ['POST', `/api/runs/${RUN}/drafting/analyze`, [1]], ['POST', '/api/runs/zz/drafting/analyze', {}],
    ['POST', '/api/drafting/batch', [RUN]], ['GET', '/api/drafting/batch/zz', undefined],
  ] as const)('refuses %s %s with a bad id or body', async (method, url, payload) => {
    const { app, engine } = server();
    expect((await app.inject({ method, url, payload: payload as object | undefined })).statusCode).toBe(400);
    for (const call of [engine.read, engine.run, engine.startBatch, engine.batch]) expect(call).not.toHaveBeenCalled();
  });

  it('says so when the engine is not running', async () => {
    const { app } = server(true, { run: () => Promise.reject(new Error('refused')) });
    const reply = await app.inject({ method: 'POST', url: `/api/runs/${RUN}/drafting/analyze`, payload: {} });
    expect(reply.statusCode).toBe(502);
    expect(reply.json().error).toContain('Start the Python automation server');
  });

  it('keeps only the switch when it is off', async () => {
    const { app } = server(false);
    expect((await app.inject({ url: '/api/drafting/config' })).json()).toEqual({ enabled: false });
    expect((await app.inject({ url: `/api/runs/${RUN}/drafting/context` })).statusCode).toBe(404);
  });

  it('reads the switch from the environment and is on by default', () => {
    const on = (value?: string) => readServerConfig({ GEODRAFT_SMART_DRAFTING: value } as NodeJS.ProcessEnv, []).smartDrafting;
    expect([undefined, 'on', 'off', 'OFF', '0', 'false'].map(on)).toEqual([true, true, false, false, false, false]);
  });
});
