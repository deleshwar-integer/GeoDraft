import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteToolAccess } from './sqlite-tool-access.ts';
import { registerToolAccessController } from './tool-access-controller.ts';

const url = '/api/settings/drafting-tools';
let folder: string;
const opened: SqliteToolAccess[] = [];

/** A server that has just started on the same database file. */
function server() {
  const app = Fastify(), tools = new SqliteToolAccess(join(folder, 'new', 'settings.sqlite'));
  opened.push(tools);
  registerToolAccessController(app, { tools });
  return {
    read: async () => (await app.inject({ method: 'GET', url })).json(),
    save: (payload: object) => app.inject({ method: 'POST', url, payload }),
  };
}

beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'geodraft-settings-')); });
afterEach(async () => {
  opened.splice(0).forEach(tools => tools.close());
  await rm(folder, { recursive: true, force: true });
});

describe('drafting tool settings', () => {
  it('lists nothing until an administrator chooses', async () => {
    expect(await server().read()).toEqual({ tools: {} });
  });

  it('keeps the settings after a restart and changes only the tools that were sent', async () => {
    const first = server();
    expect((await first.save({ changes: { TRIM: false, ARC: false } })).json()).toEqual({ tools: { ARC: false, TRIM: false } });
    const second = server();
    expect((await second.save({ changes: { ARC: true, MOVE: false } })).json()).toEqual({ tools: { ARC: true, MOVE: false, TRIM: false } });
    expect(await first.read()).toEqual({ tools: { ARC: true, MOVE: false, TRIM: false } });
  });

  it('refuses to switch off undo, redo and save, and then saves nothing', async () => {
    const { save, read } = server(), reply = await save({ changes: { TRIM: false, UNDO: false } });
    expect(reply.statusCode).toBe(400);
    expect(reply.json()).toEqual({ error: 'UNDO cannot be switched off.' });
    expect(await read()).toEqual({ tools: {} });
  });

  it.each([{}, { changes: {} }, { changes: [] }, { changes: { TRIM: 'off' } }, { changes: { 'trim; --': false } }])('refuses %j', async body => {
    expect((await server().save(body)).statusCode).toBe(400);
  });
});
