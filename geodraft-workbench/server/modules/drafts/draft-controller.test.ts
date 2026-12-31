import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DraftTransaction } from '../../../shared/draft/draft-transactions.ts';
import { GEOJSON, type RunArtifactStore } from '../runs/run-contracts.ts';
import type { DraftStore } from './draft-contracts.ts';
import { registerDraftController } from './draft-controller.ts';
import { addTestRuns, createTestSchema, testServerUrl } from '../../database/test-database.ts';
import { Database } from '../../database/database.ts';
import { FileDraftStore } from './file-draft-store.ts';
import { PostgresDraftStore } from './postgres-draft-store.ts';

const RUN = 'a'.repeat(32);
const LINE = 'road_left_edges:1';
const url = `/api/drawings/${RUN}/draft`;

const layer = JSON.stringify({ type: 'FeatureCollection', features: [
  { type: 'Feature', properties: { road_id: 'way/1' }, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 0], [2, 0]] } },
] });

const artifacts: RunArtifactStore = {
  catalog: async () => null,
  readReport: async () => null,
  findArtifact: async (id, name) => id === RUN && name === 'road_left_edges.geojson'
    ? { name, label: '', type: GEOJSON, open: () => Readable.from([layer]) } : null,
};

const move = (baseRevision: number, from: number, to: number, operationId = `s:${baseRevision + 1}`): DraftTransaction => ({
  operationId, operation: 'translate', baseRevision,
  changes: [{ type: 'MOVE_VERTICES', featureId: LINE, vertices: [{ id: 'v1', before: [1, from], after: [1, to] }] }],
});

function serverWith(drafts: DraftStore) {
  const app = Fastify();
  registerDraftController(app, { drafts });
  return {
    save: (...transactions: unknown[]) => app.inject({ method: 'POST', url, payload: { transactions } }),
    read: async (query = '') => (await app.inject({ method: 'GET', url: url + query })).json(),
    app,
  };
}

let folder: string;
const journal = () => join(folder, `${RUN}.jsonl`);
const openFolder = async () => { folder = await mkdtemp(join(tmpdir(), 'geodraft-drafts-')); };
const closeFolder = () => rm(folder, { recursive: true, force: true });

let schema: Awaited<ReturnType<typeof createTestSchema>>;
let databases: Database[];
const connect = () => {
  const database = new Database(schema.url, async client => { await addTestRuns(RUN)(client); });
  databases.push(database);
  return database;
};
const openSchema = async () => {
  databases = [];
  schema = await createTestSchema();
};
const closeSchema = async () => {
  await Promise.all(databases.map(database => database.close()));
  await schema.drop();
};

const fileStore = () => new FileDraftStore(folder, artifacts);
const databaseStore = () => new PostgresDraftStore(connect(), artifacts);

describe.each([
  { storage: 'files', skip: false, store: fileStore, before: openFolder, after: closeFolder },
  { storage: 'PostgreSQL', skip: !testServerUrl, store: databaseStore, before: openSchema, after: closeSchema },
])('drafts in $storage', ({ skip, store, before, after }) => {
  if (skip) return void it.skip('needs PostgreSQL');
  beforeEach(before);
  afterEach(after);
  /** A server that has just started and reads what was saved. */
  const server = () => serverWith(store());
  it('has nothing saved until the first edit, and can show the extracted lines', async () => {
    const { read } = server();
    expect(await read()).toEqual({ revision: 0, savedAt: null, reverted: false, document: null });
    expect((await read('?revision=0')).document.lines[LINE].points).toEqual([[0, 0], [1, 0], [2, 0]]);
  });

  it('saves edits and has them after a restart, at every revision', async () => {
    const reply = await server().save(move(0, 0, 5), move(1, 5, 6));
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toMatchObject({ revision: 2, acknowledged: ['s:1', 's:2'] });

    const { read, app } = server();
    expect((await read()).document.lines[LINE]).toMatchObject({ points: [[0, 0], [1, 6], [2, 0]], version: 2 });
    expect((await read('?revision=1')).document.lines[LINE].points[1]).toEqual([1, 5]);
    expect((await app.inject({ url: url + '?revision=3' })).statusCode).toBe(404);
  });

  it('acknowledges an edit sent twice without applying it twice, also after a restart', async () => {
    const first = server();
    await first.save(move(0, 0, 5));
    expect((await first.save(move(0, 0, 5), move(1, 5, 6))).json()).toMatchObject({ revision: 2, acknowledged: ['s:1', 's:2'] });
    const repeated = await server().save(move(0, 0, 5));
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json()).toMatchObject({ revision: 2, acknowledged: ['s:1'] });
  });

  it('refuses edits made on an older drawing or with untrue previous values, and saves none of them', async () => {
    const { save, read } = server();
    await save(move(0, 0, 5));
    const stale = await save(move(0, 0, 9, 'other:1'));
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ revision: 1, acknowledged: [] });
    expect((await save(move(1, 5, 6), move(2, 77, 8))).statusCode).toBe(409);
    expect((await read()).document.lines[LINE].points[1]).toEqual([1, 5]);
  });

  it('lets only one of two edits sent at the same moment through', async () => {
    const { save, read } = server();
    const replies = await Promise.all([save(move(0, 0, 5, 'one:1')), save(move(0, 0, 9, 'two:1'))]);
    expect(replies.map(reply => reply.statusCode)).toEqual([200, 409]);
    expect((await read()).revision).toBe(1);
  });

  it.each([
    ['no list', undefined],
    ['an empty list', []],
    ['an unknown change', [{ ...move(0, 0, 5), changes: [{ type: 'DROP_EVERYTHING' }] }]],
    ['a coordinate that is not a number', [move(0, 0, null as unknown as number)]],
    ['a position off the map', [move(0, 0, 1234)]],
    ['a revision below zero', [move(-1, 0, 5)]],
    ['an id that is a path', [{ ...move(0, 0, 5), operationId: '../../x' }]],
    ['a line in an unknown layer', [{ ...move(0, 0, 5), changes: [{ type: 'ADD_FEATURE', afterFeatureId: null,
      feature: { id: 'l1', layer: 'parcels', points: [[0, 0], [1, 1]], properties: {}, manual: true } }] }]],
  ])('rejects %s', async (_name, transactions) => {
    const { app } = server();
    expect((await app.inject({ method: 'POST', url, payload: { transactions } })).statusCode).toBe(400);
  });

  it('refuses an edit that would leave a line without a length', async () => {
    const points = [[0, 0], [1, 0], [2, 0]].map((point, index) => ({ id: `v${index}`, point }));
    const reply = await server().save({ ...move(0, 0, 5), changes: [
      { type: 'REPLACE_VERTICES', featureId: LINE, afterVertexId: null, removed: points, inserted: points.slice(0, 1) },
    ] });
    expect(reply.statusCode).toBe(409);
  });

  it('rejects bad run ids and runs without road lines', async () => {
    const { app } = server();
    expect((await app.inject({ url: '/api/drawings/..%2Fsecret/draft' })).statusCode).toBe(400);
    const other = await app.inject({ method: 'POST', url: `/api/drawings/${'b'.repeat(32)}/draft`, payload: { transactions: [move(0, 0, 5)] } });
    expect(other.statusCode).toBe(404);
  });
});

describe('drafts in files', () => {
  beforeEach(openFolder);
  afterEach(closeFolder);
  const server = () => serverWith(fileStore());

  it('ignores a write that was cut short and goes on from the last complete edit', async () => {
    await server().save(move(0, 0, 5));
    await appendFile(journal(), '{"savedAt":"2026-12-16T10:00:00.000Z","transa');
    const { save } = server();
    expect((await save(move(1, 5, 6))).json().revision).toBe(2);
    expect((await server().read()).document.lines[LINE].points[1]).toEqual([1, 6]);
  });

  it('starts a complete journal when the very first write was cut short', async () => {
    await writeFile(journal(), '{"base":{"lines":{"road_left_ed');
    expect((await server().save(move(0, 0, 5))).json().revision).toBe(1);
    expect((await server().read()).document.lines[LINE].points[1]).toEqual([1, 5]);
  });

  it('starts a complete journal again when the old one was deleted while the server ran', async () => {
    const running = server();
    await running.save(move(0, 0, 5));
    await rm(journal());
    expect((await running.save(move(1, 5, 6))).json().revision).toBe(2);
    const { read, app } = server();
    expect(await read()).toMatchObject({ revision: 2, document: { lines: { [LINE]: { points: [[0, 0], [1, 6], [2, 0]] } } } });
    expect((await read('?revision=1')).document.lines[LINE].points[1]).toEqual([1, 5]);
    expect((await app.inject({ url: url + '?revision=0' })).statusCode).toBe(404);
  });

  it('does not acknowledge an edit it could not write', async () => {
    // A file where the folder should be makes every write fail.
    const blocked = join(folder, 'not-a-folder');
    await writeFile(blocked, '');
    const app = Fastify();
    registerDraftController(app, { drafts: new FileDraftStore(join(blocked, 'drafts'), artifacts) });
    const reply = await app.inject({ method: 'POST', url, payload: { transactions: [move(0, 0, 5)] } });
    expect(reply.statusCode).toBe(500);
    expect((await app.inject({ url })).json()).not.toMatchObject({ revision: 1 });
  });
});
