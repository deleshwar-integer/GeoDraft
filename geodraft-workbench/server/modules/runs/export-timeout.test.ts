import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { EngineClient } from '../../http/engine-client';
import { HttpRunEngine } from './http-run-engine';
import { registerRunController } from './run-controller';
import type { RunArtifactStore, RunEngine } from './run-contracts';

const artifacts: RunArtifactStore = {
  catalog: async () => null, findArtifact: async () => null, readReport: async () => null,
};

async function exportWith(exportDraft: RunEngine['exportDraft']) {
  const app = Fastify();
  registerRunController(app, { artifacts, engine: {
    start: async () => ({ status: 200, body: '{}' }),
    getStatus: async () => ({ status: 200, body: '{}' }),
    exportDraft,
  } });
  try {
    return await app.inject({ method: 'POST', url: `/api/runs/${'a'.repeat(32)}/manual-draft`, payload: { format: 'dxf' } });
  } finally { await app.close(); }
}

describe('export of a drawing that takes long', () => {
  it('waits two minutes for the engine', async () => {
    const waits: unknown[] = [];
    const client = new EngineClient(new URL('http://127.0.0.1:8000'));
    client.file = async (_path, _options, timeoutMs) => {
      waits.push(timeoutMs);
      return { status: 200, contentType: 'application/dxf', body: Buffer.alloc(0) };
    };
    await new HttpRunEngine(client).exportDraft('a'.repeat(32), { format: 'dxf' });
    expect(waits).toEqual([120_000]);
  });

  it('says that it took too long, not that the engine is off', async () => {
    const slow = createServer(() => {}).listen(0, '127.0.0.1');
    await new Promise(resolve => slow.once('listening', resolve));
    try {
      const client = new EngineClient(new URL(`http://127.0.0.1:${(slow.address() as AddressInfo).port}`));
      const reply = await exportWith(() => client.file('/slow', undefined, 50));
      expect(reply.statusCode).toBe(504);
      expect(reply.json().error).toContain('took too long');
    } finally {
      slow.closeAllConnections();
      slow.close();
    }
  });

  it('still asks to start the engine when it cannot be reached', async () => {
    const reply = await exportWith(async () => { throw new TypeError('fetch failed'); });
    expect(reply.statusCode).toBe(502);
    expect(reply.json().error).toContain('Start the Python automation server');
  });
});
