import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import Fastify from 'fastify';
import type { PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SaveReply } from '../../../shared/draft/draft-api.ts';
import type { DraftDocument } from '../../../shared/draft/draft-document.ts';
import type { DraftTransaction } from '../../../shared/draft/draft-transactions.ts';
import { Database, installErrorReplies } from '../../database/database.ts';
import { addTestRuns, createTestSchema, testServerUrl } from '../../database/test-database.ts';
import { GEOJSON, type RunArtifactStore } from '../runs/run-contracts.ts';
import { registerDraftController } from './draft-controller.ts';
import { journalText, parseJournal } from './draft-journal.ts';
import { FileDraftStore } from './file-draft-store.ts';
import { importJournals } from './import-journals.ts';
import { PostgresDraftStore, readJournal } from './postgres-draft-store.ts';

const RUN = 'a'.repeat(32), OTHER = 'b'.repeat(32), LINE = 'road_left_edges:1';
// Every digit has to survive, and so does the order of the properties.
const X = -80.84012345678901, Y = 35.22959000000001;
const layer = JSON.stringify({ type: 'FeatureCollection', features: [
  { type: 'Feature', properties: { road_id: 'way/1', b: 1e-7, a: null }, geometry: { type: 'LineString', coordinates: [[X, Y], [X + 1, Y]] } },
] });
const artifacts: RunArtifactStore = {
  catalog: async () => null,
  readReport: async () => null,
  findArtifact: async (_id, name) => name === 'road_left_edges.geojson'
    ? { name, label: '', type: GEOJSON, open: () => Readable.from([layer]) } : null,
};
const move = (revision: number, from: number, to: number, session = 's'): DraftTransaction => ({
  operationId: `${session}:${revision + 1}`, operation: 'translate', baseRevision: revision, tag: 'moved',
  changes: [{ type: 'MOVE_VERTICES', featureId: LINE, vertices: [{ id: 'v0', before: [X, from], after: [X, to] }] }],
});
const log = { info() {}, error() {} };

describe.skipIf(!testServerUrl)('drawings in PostgreSQL', () => {
  let schema: Awaited<ReturnType<typeof createTestSchema>>;
  let folder: string;
  let open: Database[];
  const connect = (...prepare: ConstructorParameters<typeof Database> extends [string, ...infer Rest] ? Rest : never) => {
    const database = new Database(schema.url, ...(prepare.length ? prepare : [async (client: PoolClient) => { await addTestRuns(RUN)(client); }]));
    open.push(database);
    return database;
  };
  const imported = (notCopied = new Set<string>()) =>
    new PostgresDraftStore(connect(async client => importJournals(client, folder, await addTestRuns()(client), notCopied, log)), artifacts, notCopied);

  beforeEach(async () => {
    open = [];
    schema = await createTestSchema();
    folder = await mkdtemp(join(tmpdir(), 'geodraft-import-'));
  });
  afterEach(async () => {
    await Promise.all(open.map(database => database.close()));
    await schema.drop();
    await rm(folder, { recursive: true, force: true });
  });

  it('lets only one of many edits on the same revision through, across servers', async () => {
    const stores = Array.from({ length: 4 }, () => new PostgresDraftStore(connect(), artifacts));
    const replies = await Promise.all(stores.flatMap((store, index) =>
      [1, 2].map(edit => store.save(RUN, [move(0, Y, Y + edit, `s${index}-${edit}`)]))));
    expect(replies.filter(reply => !(reply as SaveReply & { conflict?: string }).conflict)).toHaveLength(1);
    const drawings = await Promise.all(stores.map(store => store.read(RUN)));
    expect(new Set(drawings.map(drawing => JSON.stringify(drawing))).size).toBe(1);
    expect(drawings[0]!.revision).toBe(1);
  });

  it('sees what another server saved', async () => {
    const [one, two] = [new PostgresDraftStore(connect(), artifacts), new PostgresDraftStore(connect(), artifacts)];
    await one.save(RUN, [move(0, Y, 1)]);
    await two.save(RUN, [move(1, 1, 2)]);
    expect((await one.read(RUN))!.document!.lines[LINE].points[0]).toEqual([X, 2]);
    expect(await one.save(RUN, [move(1, 1, 3, 'late')])).toMatchObject({ revision: 2, conflict: expect.any(String) });
  });

  it('leaves nothing behind when the first edit of a drawing is refused', async () => {
    const database = connect();
    expect(await new PostgresDraftStore(database, artifacts).save(RUN, [move(0, 9, 1)])).toMatchObject({ revision: 0, conflict: expect.any(String) });
    expect(await database.use(async client => (await client.query('SELECT 1 FROM drawing_bases')).rowCount)).toBe(0);
  });

  it('copies saved files exactly, once, and leaves the files as they are', async () => {
    const files = new FileDraftStore(folder, artifacts);
    await files.save(RUN, [move(0, Y, 1 / 3), move(1, 1 / 3, 0.1 + 0.2)]);
    const path = join(folder, `${RUN}.jsonl`);
    const before = await readFile(path, 'utf-8');

    const store = imported();
    for (const revision of [undefined, 0, 1, 2]) {
      expect(JSON.stringify(await store.read(RUN, revision))).toBe(JSON.stringify(await files.read(RUN, revision)));
    }
    await store.save(RUN, [move(2, 0.1 + 0.2, 4)]);
    expect((await imported().read(RUN))!.revision).toBe(3);
    expect(await readFile(path, 'utf-8')).toBe(before);

    // And back to the same contents.
    const journal = await connect().use(client => readJournal(client, RUN, 2));
    expect(parseJournal(journalText(journal!))).toEqual(parseJournal(before));
  });

  it('copies a draft whose first line is a later revision', async () => {
    const files = new FileDraftStore(folder, artifacts);
    const base = { ...(await files.read(RUN, 0))!.document!, revision: 5 } as DraftDocument;
    await writeFile(join(folder, `${RUN}.jsonl`), JSON.stringify({ base }) + '\n');
    const store = imported();
    expect((await store.read(RUN))!.revision).toBe(5);
    expect(await store.save(RUN, [move(5, Y, 1)])).toMatchObject({ revision: 6 });
    expect(await store.read(RUN, 4)).toBeNull();
  });

  it('refuses a draft it could not copy, instead of hiding it behind an empty one, and copies the others', async () => {
    await new FileDraftStore(folder, artifacts).save(OTHER, [move(0, Y, 1)]);
    await writeFile(join(folder, `${RUN}.jsonl`), '{"base":{broken\n');
    const store = imported();
    await expect(store.read(RUN)).rejects.toThrow(/could not be moved/);
    await expect(store.save(RUN, [move(0, Y, 1)])).rejects.toThrow(/could not be moved/);
    expect((await store.read(OTHER))!.revision).toBe(1);
  });

  it('refuses a database that a newer version changed', async () => {
    await connect().use(client => client.query("INSERT INTO schema_migrations (name) VALUES ('9999_future.sql')"));
    await expect(connect().ready()).rejects.toThrow(/newer version/);
  });

  it('brings the schema up once when two servers start together', async () => {
    await Promise.all(Array.from({ length: 4 }, () => connect().ready()));
  });
});

it('says so when the database is down, and does not acknowledge the edit', async () => {
  const database = new Database('postgres://nobody:none@127.0.0.1:1/none');
  const app = Fastify();
  installErrorReplies(app);
  registerDraftController(app, { drafts: new PostgresDraftStore(database, artifacts) });
  const reply = await app.inject({ method: 'POST', url: `/api/drawings/${RUN}/draft`, payload: { transactions: [move(0, Y, 1)] } });
  expect(reply.statusCode).toBe(503);
  expect(reply.json().error).toMatch(/database is not available/);
  await database.close();
});

it('reads only complete lines of a file', () => {
  expect(parseJournal('{"base":{"lines":')).toBeNull();
  expect(parseJournal('{"base":{}}\n{"savedAt"')).toEqual({ base: {}, entries: [] });
});
