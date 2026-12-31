import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { Checkpoint } from '../shared/draft/checkpoint-api.ts';
import type { Note, ProjectFile, ProjectLink } from '../shared/notes/note-api.ts';
import type { DrawingReference, ReferenceLines } from '../shared/references/reference-api.ts';
import type { Section, SectionChanges } from '../shared/sections/section-api.ts';
import type { DraftDocument } from '../shared/draft/draft-document.ts';
import type { DraftChange } from '../shared/draft/draft-transactions.ts';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ManagedPerson, PeopleReply } from '../shared/auth/auth-api.ts';
import type { AccessLevel, ProjectSummary } from '../shared/projects/project-api.ts';
import { createApp } from './app.ts';
import { readServerConfig } from './config.ts';
import { createTestSchema, testServerUrl } from './database/test-database.ts';

const OLD_RUN = 'a'.repeat(32), NEW_RUN = 'b'.repeat(32), SCAN = 'c'.repeat(32), UNKNOWN = 'd'.repeat(32), BATCH = 'e'.repeat(32);
const LINE = 'road_left_edges:1';
const layer = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 0]] } }] };
const move = (revision: number, from: number, to: number, session = 's') => ({ transactions: [{
  operationId: `${session}:${revision}`, operation: 'translate', baseRevision: revision,
  changes: [{ type: 'MOVE_VERTICES', featureId: LINE, vertices: [{ id: 'v0', before: [0, from], after: [0, to] }] }],
}] });

// Each test makes its own database schema, which is slow while the other suites run.
describe.skipIf(!testServerUrl)('people, projects and access', { timeout: 20_000 }, () => {
  let schema: Awaited<ReturnType<typeof createTestSchema>>, folder: string, engine: Server, app: FastifyInstance;
  let received: { url: string; body: string }[];
  const start = async (env: Record<string, string> = {}) => createApp(readServerConfig({
    DATABASE_URL: schema.url, GEODRAFT_ENGINE: `http://127.0.0.1:${(engine.address() as AddressInfo).port}`,
    GEODRAFT_RUNS: join(folder, 'runs'), GEODRAFT_DRAFTS: join(folder, 'drafts'), GEODRAFT_SETTINGS: join(folder, 'settings.sqlite'), GEODRAFT_ATTACHMENTS: join(folder, 'attachments'), ...env,
  }, ['--api-only']));
  const writeRun = async (id: string) => {
    await mkdir(join(folder, 'runs', id), { recursive: true });
    for (const name of ['boundary.geojson', 'road_left_edges.geojson']) await writeFile(join(folder, 'runs', id, name), JSON.stringify(layer));
    await writeFile(join(folder, 'runs', id, 'report.json'), '{"status":"success"}');
  };

  beforeEach(async () => {
    schema = await createTestSchema();
    folder = await mkdtemp(join(tmpdir(), 'geodraft-app-'));
    await writeRun(OLD_RUN);
    received = [];
    engine = createServer((request, response) => {
      let body = '';
      request.on('data', part => { body += part; }).on('end', () => {
        received.push({ url: request.url!, body });
        const reply = request.method === 'POST' && request.url === '/api/runs' ? [202, { id: NEW_RUN }]
          : request.url === '/api/plats/upload' ? [201, { artifacts: { 'map.geojson': `/plat-runs/${SCAN}/map.geojson` } }]
            : request.url === '/api/drafting/batch' ? [202, { id: BATCH }] : [200, { status: 'success' }];
        response.writeHead(reply[0] as number, { 'content-type': 'application/json' }).end(JSON.stringify(reply[1]));
      });
    });
    await new Promise<void>(done => engine.listen(0, '127.0.0.1', done));
    app = await start();
  });
  afterEach(async () => {
    await app.close();
    await new Promise(done => engine.close(done));
    await schema.drop();
    await rm(folder, { recursive: true, force: true });
  });

  /** A browser with a session of its own. */
  async function browser(email: string, server = app) {
    const reply = await server.inject({ method: 'POST', url: '/api/auth/test-login', payload: { email } });
    const cookie = String(reply.headers['set-cookie']).split(';')[0];
    return {
      status: reply.statusCode, cookie, setCookie: String(reply.headers['set-cookie']),
      get: (url: string) => server.inject({ url, headers: { cookie } }),
      post: (url: string, payload: object = {}) => server.inject({ method: 'POST', url, headers: { cookie }, payload }),
    };
  }
  const admin = () => browser('admin@geodraft.test'), one = () => browser('engineer1@geodraft.test'), two = () => browser('engineer2@geodraft.test');
  type Browser = Awaited<ReturnType<typeof browser>>;
  const projectsOf = async (who: Browser) => (await who.get('/api/projects')).json() as ProjectSummary[];
  const personId = async (who: Browser) => (await who.get('/api/auth/session')).json().user.id as string;
  const share = async (owner: Browser, project: string, person: Browser, access: AccessLevel | null) =>
    owner.post(`/api/projects/${project}/members`, { person: await personId(person), access });
  const query = async (sql: string) => {
    const client = new pg.Client({ connectionString: schema.url });
    await client.connect();
    try { return (await client.query(sql)).rows; } finally { await client.end(); }
  };

  it('refuses every route to someone who is not signed in', async () => {
    const open = app.apiRoutes.filter(route => route.access === 'public').map(route => route.url);
    expect([...new Set(open)].sort()).toEqual(['/api/auth/session', '/api/auth/test-login']);
    const closed = app.apiRoutes.filter(route => route.access !== 'public');
    expect(closed.length).toBeGreaterThan(40);
    for (const { method, url } of closed) {
      const reply = await app.inject({ method: method as 'GET', url: url.replace(':id', OLD_RUN) });
      expect([method, url, reply.statusCode]).toEqual([method, url, 401]);
    }
    expect(received).toEqual([]);
  });

  it('refuses every admin route to an engineer, and every route of a project to a stranger', async () => {
    const engineer = await one(), [{ id: project }] = await projectsOf(await admin());
    for (const { method, url, access } of app.apiRoutes) {
      if (access === 'public' || access === 'user') continue;
      const id = typeof access === 'object' && 'project' in access ? project : OLD_RUN;
      const reply = await app.inject({ method: method as 'GET', url: url.replace(':id', id), headers: { cookie: engineer.cookie } });
      expect([method, url, reply.statusCode]).toEqual([method, url, access === 'admin' ? 403 : 404]);
    }
    expect(received).toEqual([]);
  });

  it('does not start with a route that has no access rule', async () => {
    const { requireAccessRules } = await import('./modules/auth/access-guard.ts');
    const { default: Fastify } = await import('fastify');
    const other = Fastify();
    requireAccessRules(other);
    expect(() => other.get('/api/forgotten', async () => 'secret')).toThrow(/no access rule/);
  });

  it('keeps the session in a cookie that scripts cannot read, and only its hash in the database', async () => {
    const engineer = await one();
    expect(engineer.setCookie).toMatch(/HttpOnly; SameSite=Lax/);
    const rows = await query("SELECT encode(token_hash, 'escape') AS hash FROM sessions");
    expect(rows).toHaveLength(1);
    expect(rows[0].hash).not.toContain(engineer.cookie.split('=')[1]);
    expect((await engineer.post('/api/auth/logout')).statusCode).toBe(204);
    expect((await engineer.get('/api/projects')).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: engineer.cookie, origin: 'https://elsewhere.example' }, payload: {} })).statusCode).toBe(403);
  });

  it('keeps what a person may see out of shared caches', async () => {
    const admin = await browser('admin@geodraft.test');
    for (const url of ['/api/projects', `/api/runs/${OLD_RUN}/files/boundary.geojson`, `/api/drawings/${OLD_RUN}/draft`]) {
      const reply = await admin.get(url);
      expect([url, reply.statusCode, reply.headers['cache-control']]).toEqual([url, 200, 'private, no-store']);
    }
  });

  it('ends a session when its time is up', async () => {
    const engineer = await one();
    await query("UPDATE sessions SET expires_at = now() - interval '1 second'");
    expect((await engineer.get('/api/projects')).statusCode).toBe(401);
  });

  it('gives runs from before the login to the first admin', async () => {
    const [project] = await projectsOf(await admin());
    expect(project).toMatchObject({ name: 'My drawings', visibility: 'private', access: 'owner', personal: true });
    expect(project.drawings).toMatchObject([{ id: OLD_RUN, ready: true, edits: 0 }]);
    expect(await projectsOf(await one())).toEqual([]);
  });

  it('lets each access level do exactly what it should', async () => {
    const owner = await admin(), person = await one(), [{ id: project }] = await projectsOf(owner);
    const attempts = async () => ({
      layers: (await person.get(`/api/runs/${OLD_RUN}/layers`)).statusCode,
      file: (await person.get(`/api/runs/${OLD_RUN}/files/road_left_edges.geojson`)).statusCode,
      report: (await person.get(`/api/runs/${OLD_RUN}/report`)).statusCode,
      draft: (await person.get(`/api/drawings/${OLD_RUN}/draft`)).statusCode,
      export: (await person.post(`/api/runs/${OLD_RUN}/manual-draft`, { format: 'dxf' })).statusCode,
      feedback: (await person.post(`/api/runs/${OLD_RUN}/drafting/feedback`)).statusCode,
      edit: (await person.post(`/api/drawings/${OLD_RUN}/draft`, move(0, 77, 1))).statusCode,
      share: (await person.post(`/api/projects/${project}/members`, {})).statusCode,
    });
    const view = { layers: 200, file: 200, report: 200, draft: 200, export: 200 };
    // 409 and 400 come from the route itself: the person got through to it.
    const expected: [AccessLevel | null, object][] = [
      [null, { layers: 404, file: 404, report: 404, draft: 404, export: 404, feedback: 404, edit: 404, share: 404 }],
      ['viewer', { ...view, feedback: 403, edit: 403, share: 403 }],
      ['reviewer', { ...view, feedback: 200, edit: 403, share: 403 }],
      ['editor', { ...view, feedback: 200, edit: 409, share: 403 }],
      ['owner', { ...view, feedback: 200, edit: 409, share: 400 }],
    ];
    for (const [access, outcome] of expected) {
      if (access) expect((await share(owner, project, person, access)).statusCode).toBe(200);
      expect([access, await attempts()]).toEqual([access, outcome]);
    }
    await share(owner, project, person, null);
    expect((await attempts()).layers).toBe(404);
    await owner.post(`/api/projects/${project}`, { visibility: 'team' });
    expect(await attempts()).toEqual(expected[1][1]);
    expect(await projectsOf(person)).toMatchObject([{ access: 'viewer', member: false }]);
  });

  it('checks the runs and scans that a request names in its body', async () => {
    const owner = await admin(), person = await one();
    for (const [url, body] of [['/api/runs', { review_run: OLD_RUN }], ['/api/parcels/preview', { context_run: OLD_RUN }],
      ['/api/parcels/preview/start', { context_run: OLD_RUN }], ['/api/drafting/batch', { runs: [OLD_RUN] }]] as const) {
      expect([url, (await person.post(url, body)).statusCode]).toEqual([url, 404]);
    }
    expect(received).toEqual([]);
    const upload = await app.inject({ method: 'POST', url: '/api/plats/upload', headers: { cookie: owner.cookie, 'content-type': 'multipart/form-data; boundary=x' }, payload: '--x--' });
    expect(upload.json().id).toBe(SCAN);
    expect((await owner.get(`/api/plats/${SCAN}/files/map.geojson`)).statusCode).toBe(200);
    expect((await person.get(`/api/plats/${SCAN}/files/map.geojson`)).statusCode).toBe(404);
    expect((await person.post('/api/runs', { plat_run: { run_id: SCAN } })).statusCode).toBe(404);
    expect((await owner.post('/api/runs', { plat_run: { run_id: SCAN } })).statusCode).toBe(202);
    // A folder the database does not know yet is nobody's.
    await writeRun(UNKNOWN);
    expect((await owner.post('/api/drafting/batch', { runs: [UNKNOWN] })).statusCode).toBe(404);
    expect((await owner.get(`/api/runs/${UNKNOWN}/layers`)).statusCode).toBe(404);
    expect((await owner.post('/api/drafting/batch', { runs: [OLD_RUN] })).statusCode).toBe(202);
    expect((await owner.get(`/api/drafting/batch/${BATCH}`)).statusCode).toBe(200);
    expect((await person.get(`/api/drafting/batch/${BATCH}`)).statusCode).toBe(404);
  });

  it('opens a drawing where each person left it, and lists it as opened', async () => {
    const owner = await admin(), person = await one(), [{ id: project }] = await projectsOf(owner), url = `/api/drawings/${OLD_RUN}`;
    await share(owner, project, person, 'viewer');
    expect((await projectsOf(owner))[0].drawings[0].openedAt).toBeNull();
    expect((await owner.post(`${url}/open`)).json()).toEqual({ id: OLD_RUN, runId: OLD_RUN, view: null });
    const view = { center: [-87.6985, 41.9412], zoom: 17.25, basemap: 'cad', layers: ['plat_boc_edges.geojson'], step: 'draft' };
    expect((await owner.post(`${url}/view`, view)).statusCode).toBe(204);
    expect((await owner.post(`${url}/open`)).json().view).toEqual(view);
    expect((await projectsOf(owner))[0].drawings[0].openedAt).not.toBeNull();
    // Where one person was looking is nothing the others get.
    expect((await person.post(`${url}/open`)).json().view).toBeNull();
    const sections = { current: '11111111-2222-3333-4444-555555555555', only: true, locked: false, shown: true };
    await owner.post(`${url}/view`, { ...view, sections });
    expect((await owner.post(`${url}/open`)).json().view).toEqual({ ...view, sections });
    for (const wrong of [null, {}, { ...sections, current: 'x' }, { ...sections, only: 1 }]) expect((await owner.post(`${url}/view`, { ...view, sections: wrong })).statusCode).toBe(400);
    for (const wrong of [{}, { ...view, center: [0] }, { ...view, center: [0, 91] }, { ...view, zoom: '17' }, { ...view, layers: ['<b>'] }, { ...view, step: 1 }]) {
      expect((await owner.post(`${url}/view`, wrong)).statusCode).toBe(400);
    }
  });

  it('copies a drawing with its edits, and the two go separate ways', async () => {
    const owner = await admin(), url = `/api/drawings/${OLD_RUN}`;
    await owner.post(`${url}/draft`, move(0, 0, 1));
    await owner.post(`${url}/draft`, move(1, 1, 2));
    expect((await owner.post(`${url}/copy`, { name: ' ' })).statusCode).toBe(400);
    const reply = await owner.post(`${url}/copy`, { name: ' Option B ' }), { id } = reply.json();
    expect([reply.statusCode, id === OLD_RUN]).toEqual([201, false]);
    const draft = async (drawing: string, revision = '') => (await owner.get(`/api/drawings/${drawing}/draft${revision}`)).json();
    expect(await draft(id)).toEqual(await draft(OLD_RUN));
    expect((await owner.post(`/api/drawings/${id}/open`)).json().runId).toBe(OLD_RUN);
    expect((await owner.post(`/api/drawings/${id}/draft`, move(2, 2, 9, 'copy'))).statusCode).toBe(200);
    expect((await draft(id)).document.lines[LINE].points[0]).toEqual([0, 9]);
    expect((await draft(OLD_RUN)).document.lines[LINE].points[0]).toEqual([0, 2]);
    // What the engine extracted is still there, so all edits can be discarded in the copy too.
    expect((await draft(id, '?revision=0')).document).toEqual((await draft(OLD_RUN, '?revision=0')).document);
    const [{ drawings }] = await projectsOf(owner);
    expect(drawings.map(({ name, edits }) => [name, edits]).sort()).toEqual([[`Drawing ${OLD_RUN.slice(0, 8)}`, 2], ['Option B', 3]]);
    // A copy of a copy goes on where that one is.
    const { id: second } = (await owner.post(`/api/drawings/${id}/copy`, { name: 'C' })).json();
    expect((await owner.post(`/api/drawings/${second}/draft`, move(3, 9, 5, 'c'))).statusCode).toBe(200);
  });

  it('copies a drawing without edits', async () => {
    const owner = await admin(), { id } = (await owner.post(`/api/drawings/${OLD_RUN}/copy`, { name: 'Fresh' })).json();
    expect((await owner.get(`/api/drawings/${id}/draft`)).json()).toMatchObject({ revision: 0, document: null });
    expect((await owner.post(`/api/drawings/${id}/draft`, move(0, 0, 4))).statusCode).toBe(200);
    expect((await owner.get(`/api/drawings/${OLD_RUN}/draft`)).json().revision).toBe(0);
  });

  it('lets editors rename and copy, and only owners archive', async () => {
    const owner = await admin(), person = await one(), [{ id: personal }] = await projectsOf(owner), url = `/api/drawings/${OLD_RUN}`;
    const attempts = async () => [await person.post(url, { name: 'Oak Street' }), await person.post(`${url}/copy`, { name: 'B' }), await person.post(`${url}/archive`, { archived: true })].map(reply => reply.statusCode);
    await share(owner, personal, person, 'reviewer');
    expect(await attempts()).toEqual([403, 403, 403]);
    await share(owner, personal, person, 'editor');
    expect(await attempts()).toEqual([204, 201, 403]);
    expect((await owner.post(`${url}/archive`, { archived: true })).statusCode).toBe(204);
    const drawings = async () => (await projectsOf(owner))[0].drawings.map(({ name, archived }) => [name, archived]).sort();
    expect(await drawings()).toEqual([['B', false], ['Oak Street', true]]);
    await owner.post(`${url}/archive`, { archived: false });
    expect(await drawings()).toEqual([['B', false], ['Oak Street', false]]);
    expect((await owner.post(`/api/projects/${personal}/archive`, { archived: true })).statusCode).toBe(409);
  });

  it('keeps the details of a project, and adds nothing to an archived one', async () => {
    const owner = await one(), details = { name: 'Highland Park', number: 'IL-204', client: 'City', location: 'Illinois', description: 'Fibre' };
    const { id } = (await owner.post('/api/projects', details)).json();
    expect((await projectsOf(owner))[0]).toMatchObject({ ...details, archived: false });
    expect((await owner.post(`/api/projects/${id}`, { client: '', number: 'IL-205' })).statusCode).toBe(204);
    expect((await projectsOf(owner))[0]).toMatchObject({ ...details, client: '', number: 'IL-205' });
    for (const wrong of [{ name: '' }, { name: 'x'.repeat(121) }, { client: 5 }, {}]) expect((await owner.post(`/api/projects/${id}`, wrong)).statusCode).toBe(400);
    expect((await owner.post(`/api/projects/${id}/archive`, { archived: true })).statusCode).toBe(204);
    expect((await projectsOf(owner))[0].archived).toBe(true);
    expect((await owner.post('/api/runs', { projectId: id })).statusCode).toBe(409);
    expect(received).toEqual([]);
  });

  it('records which drawing of a run was exported', async () => {
    const owner = await admin(), { id } = (await owner.post(`/api/drawings/${OLD_RUN}/copy`, { name: 'B' })).json();
    for (const drawing of [`?drawing=${id}`, '', `?drawing=${UNKNOWN}`]) await owner.post(`/api/runs/${OLD_RUN}/manual-draft${drawing}`, { format: 'dxf' });
    expect((await query("SELECT drawing_id FROM activity_log WHERE action = 'exported' ORDER BY id")).map(row => row.drawing_id)).toEqual([id, OLD_RUN, OLD_RUN]);
  });

  /** What an engineer sees of a drawing. Versions and vertex names count up, also when a drawing goes back. */
  const content = ({ lines, order, layers, drafting = {} }: DraftDocument) =>
    ({ order, layers, drafting, lines: order.map(id => { const { version: _version, vertexIds: _names, ...line } = lines[id]; return line; }) });
  const send = (who: Browser, baseRevision: number, changes: DraftChange[], drawing = OLD_RUN) => who.post(`/api/drawings/${drawing}/draft`,
    { transactions: [{ operationId: `t:${baseRevision}`, operation: 'edit', baseRevision, changes }] });
  const documentOf = async (who: Browser, drawing = OLD_RUN) => (await who.get(`/api/drawings/${drawing}/draft`)).json() as { revision: number; reverted: boolean; document: DraftDocument };
  const checkpointsOf = async (who: Browser, drawing = OLD_RUN) => (await who.get(`/api/drawings/${drawing}/checkpoints`)).json() as Checkpoint[];

  it('restores a checkpoint exactly, and what came after it can be restored too', async () => {
    const owner = await admin(), url = `/api/drawings/${OLD_RUN}`;
    const drawn = { id: 'l1', layer: 'observed_road_edges' as const, points: [[0.1, 0.1], [0.2, 0.2]] as [number, number][], properties: { note: 'a' }, manual: true };
    const outline = { id: 'boundary:1', layer: 'boundary' as const, points: [[0, 0], [1, 0], [1, 1], [0, 0]] as [number, number][], properties: {} };
    await owner.post(`${url}/draft`, move(0, 0, 0.123456789012345));
    expect((await send(owner, 1, [{ type: 'ADD_FEATURE', feature: drawn, afterFeatureId: null }, { type: 'SET_OBJECT', objectId: outline.id, before: null, after: outline }])).statusCode).toBe(200);
    const good = content((await documentOf(owner)).document);
    const made = await owner.post(`${url}/checkpoints`, { name: ' Before review ', comment: 'All corners done' });
    expect(made.statusCode).toBe(201);

    // Every kind of edit after it: a line removed, one reshaped with another number of points, another property, an object gone.
    expect((await send(owner, 2, [{ type: 'REMOVE_FEATURE', feature: drawn, afterFeatureId: null }, { type: 'SET_OBJECT', objectId: outline.id, before: outline, after: null }])).statusCode).toBe(200);
    expect((await send(owner, 3, [
      { type: 'REPLACE_VERTICES', featureId: LINE, afterVertexId: 'v0', removed: [], inserted: [{ id: 'r4-0', point: [0.5, 0.5] }] },
      { type: 'SET_PROPERTIES', featureId: LINE, before: {}, after: { road_id: 'x' } }])).statusCode).toBe(200);
    const later = content((await documentOf(owner)).document);
    expect(later).not.toEqual(good);

    expect((await owner.post(`${url}/restore`, { checkpoint: made.json().id })).json()).toEqual({ revision: 5, changed: true });
    expect(content((await documentOf(owner)).document)).toEqual(good);
    const list = await checkpointsOf(owner);
    expect(list.map(({ name, kind, revision, author }) => [name, kind, revision, author])).toEqual([
      ['Before restoring “Before review”', 'restore', 4, 'Test Admin'], ['Before review', 'manual', 2, 'Test Admin']]);
    expect(list[1].comment).toBe('All corners done');
    expect(content((await owner.get(`${url}/checkpoints/${list[1].id}`)).json().document)).toEqual(good);
    expect((await projectsOf(owner))[0].drawings[0].checkpoint).toMatchObject({ name: 'Before restoring “Before review”' });

    expect((await owner.post(`${url}/restore`, { checkpoint: list[0].id })).json().changed).toBe(true);
    expect(content((await documentOf(owner)).document)).toEqual(later);
    // Restoring what is already there does nothing. Editing goes on, also after the server has started again.
    expect((await owner.post(`${url}/restore`, { checkpoint: list[0].id })).json()).toEqual({ revision: 6, changed: false });
    await app.close();
    app = await start();
    const back = await admin();
    expect(content((await documentOf(back)).document)).toEqual(later);
    expect((await send(back, 6, [{ type: 'SET_PROPERTIES', featureId: LINE, before: { road_id: 'x' }, after: { road_id: 'y' } }])).statusCode).toBe(200);
  });

  it('keeps a checkpoint before all edits are discarded', async () => {
    const owner = await admin(), url = `/api/drawings/${OLD_RUN}`;
    expect((await owner.post(`${url}/restore`, { checkpoint: null })).json()).toEqual({ revision: 0, changed: false });
    expect(await checkpointsOf(owner)).toEqual([]);
    await owner.post(`${url}/draft`, move(0, 0, 3));
    expect((await owner.post(`${url}/restore`, { checkpoint: null })).json()).toEqual({ revision: 2, changed: true });
    const discarded = await documentOf(owner);
    expect([discarded.reverted, discarded.document.lines[LINE].points[0]]).toEqual([true, [0, 0]]);
    const [kept] = await checkpointsOf(owner);
    expect(kept).toMatchObject({ kind: 'discard', revision: 1 });
    await owner.post(`${url}/restore`, { checkpoint: kept.id });
    expect((await documentOf(owner)).document.lines[LINE].points[0]).toEqual([0, 3]);
  });

  it('keeps what was exported, once for each version', async () => {
    const owner = await admin(), url = `/api/drawings/${OLD_RUN}`;
    const exportAt = (revision: number | string, format = 'dxf') => owner.post(`/api/runs/${OLD_RUN}/manual-draft?drawing=${OLD_RUN}&revision=${revision}`, { format });
    // Nothing was edited yet, and revision 9 is not saved.
    for (const revision of [0, 9, 'x']) expect((await exportAt(revision)).statusCode).toBe(200);
    await owner.post(`${url}/draft`, move(0, 0, 1));
    await owner.post(`${url}/draft`, move(1, 1, 2));
    // Saved while the engine was still writing the file, so the export is the version before.
    for (const revision of [1, 1, 2]) await exportAt(revision, revision === 2 ? 'zip' : 'dxf');
    const list = await checkpointsOf(owner);
    expect(list.map(({ name, revision }) => [name, revision])).toEqual([['Exported as CAD package', 2], ['Exported as DXF', 1]]);
    expect((await owner.get(`${url}/checkpoints/${list[1].id}`)).json().document.lines[LINE].points[0]).toEqual([0, 1]);
  });

  it('lets viewers look at checkpoints, and only the one who is editing restore', async () => {
    const owner = await admin(), person = await one(), [{ id: project }] = await projectsOf(owner), url = `/api/drawings/${OLD_RUN}`;
    await owner.post(`${url}/draft`, move(0, 0, 1));
    const { id: checkpoint } = (await owner.post(`${url}/checkpoints`, { name: 'A' })).json();
    const attempts = async () => [await person.get(`${url}/checkpoints`), await person.get(`${url}/checkpoints/${checkpoint}`),
      await person.post(`${url}/checkpoints`, { name: 'B' }), await person.post(`${url}/restore`, { checkpoint })].map(reply => reply.statusCode);
    expect(await attempts()).toEqual([404, 404, 404, 404]);
    await share(owner, project, person, 'reviewer');
    expect(await attempts()).toEqual([200, 200, 403, 403]);
    await share(owner, project, person, 'editor');
    // The owner saved last and still has the drawing.
    expect(await attempts()).toEqual([200, 200, 201, 423]);
    await owner.post(`${url}/editing/release`);
    expect(await attempts()).toEqual([200, 200, 201, 200]);
    for (const wrong of [{}, { name: ' ' }, { name: 'x'.repeat(121) }, { name: 'A', comment: 5 }]) expect((await owner.post(`${url}/checkpoints`, wrong)).statusCode).toBe(400);
    for (const wrong of [{}, { checkpoint: 'A' }]) expect((await owner.post(`${url}/restore`, wrong)).statusCode).toBe(400);
  });

  it('gives a copy the checkpoints, and no drawing those of another', async () => {
    const owner = await admin(), url = `/api/drawings/${OLD_RUN}`;
    await owner.post(`${url}/draft`, move(0, 0, 1));
    const { id: first } = (await owner.post(`${url}/checkpoints`, { name: 'A' })).json();
    const { id: copy } = (await owner.post(`${url}/copy`, { name: 'Option B' })).json();
    const [own] = await checkpointsOf(owner, copy);
    expect(own).toMatchObject({ name: 'A', revision: 1 });
    expect(own.id).not.toBe(first);
    expect((await owner.get(`/api/drawings/${copy}/checkpoints/${first}`)).statusCode).toBe(404);
    expect((await owner.post(`/api/drawings/${copy}/restore`, { checkpoint: first })).statusCode).toBe(404);
    await owner.post(`/api/drawings/${copy}/draft`, move(1, 1, 7, 'copy'));
    await owner.post(`/api/drawings/${copy}/restore`, { checkpoint: own.id });
    expect((await documentOf(owner, copy)).document.lines[LINE].points[0]).toEqual([0, 1]);
    expect([await documentOf(owner), await checkpointsOf(owner)]).toMatchObject([{ revision: 1 }, [{ name: 'A' }]]);
  });

  const square = (west: number, south = 0): Section['area'] => [[[west, south], [west + 0.123456789012345, south], [west + 0.123456789012345, south + 1], [west, south + 1]]];
  const part = (name: string, west = 0) => ({ name, area: square(west), color: '#2563eb' });
  const sectionsOf = async (who: Browser, drawing = OLD_RUN) => (await who.get(`/api/drawings/${drawing}/sections`)).json() as Section[];
  const changeSections = (who: Browser, changes: SectionChanges, drawing = OLD_RUN) => who.post(`/api/drawings/${drawing}/sections`, changes);
  const summary = (sections: Section[]) => sections.map(({ number, name, status }) => [number, name, status]);

  it('keeps sections exactly through a restart, and counts what is done', async () => {
    const owner = await admin(), me = await personId(owner);
    expect(await sectionsOf(owner)).toEqual([]);
    const made = await changeSections(owner, { add: [part(' North '), part('South', 1), part('East', 2), part('West', 3)] });
    expect(made.statusCode).toBe(200);
    const [north, south] = made.json() as Section[];
    expect(north).toEqual({ id: north.id, number: 1, name: 'North', area: square(0), color: '#2563eb', status: 'not-started', responsible: null, notes: '' });
    await changeSections(owner, { change: [{ id: north.id, status: 'done', responsible: me, notes: 'Checked' }, { id: south.id, name: 'South-east', color: '#dc2626' }] });
    const before = await sectionsOf(owner);
    expect(before[0]).toMatchObject({ status: 'done', responsible: { id: me, name: 'Test Admin' }, notes: 'Checked', area: square(0) });
    await app.close();
    app = await start();
    const back = await admin();
    expect(await sectionsOf(back)).toEqual(before);
    expect((await projectsOf(back))[0].drawings[0].sections).toEqual({ total: 4, done: 1 });
    // A split: one part keeps the section, the other is new. A removed section does not come back.
    const split = await changeSections(back, { change: [{ id: south.id, area: square(1, 5) }], add: [part('New', 9)], remove: [before[2].id] });
    expect(summary(split.json())).toEqual([[1, 'North', 'done'], [2, 'South-east', 'not-started'], [4, 'West', 'not-started'], [5, 'New', 'not-started']]);
    expect((await query("SELECT details FROM activity_log WHERE action = 'sections-changed' ORDER BY id")).map(row => row.details).at(-1))
      .toEqual({ added: ['New'], removed: ['East'], changed: [{ section: 'South-east', area: true }] });
    // The drawing itself has not changed.
    expect((await documentOf(back)).revision).toBe(0);
  });

  it('makes all changes to sections or none, and refuses what makes no sense', async () => {
    const owner = await admin(), stranger = await personId(await one());
    const [{ id }] = (await changeSections(owner, { add: [part('A')] })).json() as Section[], gone = '11111111-2222-3333-4444-555555555555';
    for (const changes of [{ add: [part('B')], remove: [gone] }, { change: [{ id, name: 'X' }, { id: gone, name: 'Y' }] }, { add: [part('B')], change: [{ id, responsible: stranger }] },
      { add: Array.from({ length: 100 }, () => part('B')) }]) expect((await changeSections(owner, changes)).statusCode).toBe(409);
    for (const wrong of [{}, { add: {} }, { add: [{ name: 'B' }] }, { add: [{ ...part('B'), area: [] }] }, { add: [{ ...part('B'), area: [[[0, 0], [1, 1]]] }] }, { add: [{ ...part('B'), area: [[[0, 0], [1, 1], [200, 0]]] }] },
      { add: [{ ...part('B'), color: 'red' }] }, { add: [part('x'.repeat(81))] }, { change: [{ id }] }, { change: [{ id, status: 'finished' }] }, { change: [{ id: 'A', name: 'B' }] },
      { change: [{ id, responsible: 'me' }] }, { change: [{ id, notes: 'x'.repeat(4001) }] }, { change: [{ id, name: 'B' }], remove: [id] }, { remove: ['A'] }]) {
      expect([wrong, (await owner.post(`/api/drawings/${OLD_RUN}/sections`, wrong)).statusCode]).toEqual([wrong, 400]);
    }
    expect(summary(await sectionsOf(owner))).toEqual([[1, 'A', 'not-started']]);
  });

  it('lets viewers see sections and editors change them, also while someone else edits the lines', async () => {
    const owner = await admin(), person = await one(), [{ id: project }] = await projectsOf(owner);
    await owner.post(`/api/drawings/${OLD_RUN}/draft`, move(0, 0, 1));
    const attempts = async () => [await person.get(`/api/drawings/${OLD_RUN}/sections`), await changeSections(person, { add: [part('A')] })].map(reply => reply.statusCode);
    expect(await attempts()).toEqual([404, 404]);
    await share(owner, project, person, 'reviewer');
    expect(await attempts()).toEqual([200, 403]);
    // A reviewer says how far a section is, and changes nothing else.
    await changeSections(owner, { add: [part('B')] });
    const [{ id: reviewed }] = await sectionsOf(owner);
    expect((await changeSections(person, { change: [{ id: reviewed, status: 'in-review' }] })).json()).toMatchObject([{ status: 'in-review' }]);
    expect((await changeSections(person, { change: [{ id: reviewed, status: 'done', name: 'Mine' }] })).statusCode).toBe(403);
    expect((await changeSections(person, { remove: [reviewed] })).statusCode).toBe(403);
    await changeSections(owner, { remove: [reviewed] });
    await share(owner, project, person, 'editor');
    expect(await attempts()).toEqual([200, 200]);
    // Someone who left the project stays named until another person is chosen.
    const [{ id }] = await sectionsOf(owner), who = await personId(person);
    expect((await changeSections(owner, { change: [{ id, responsible: who }] })).statusCode).toBe(200);
    await share(owner, project, person, null);
    expect((await sectionsOf(owner))[0].responsible?.id).toBe(who);
    expect((await changeSections(owner, { change: [{ id, status: 'done' }] })).statusCode).toBe(200);
  });

  it('puts sections in checkpoints and brings them back', async () => {
    const owner = await admin(), url = `/api/drawings/${OLD_RUN}`;
    const checkpoint = async (name: string) => (await owner.post(`${url}/checkpoints`, { name })).json().id as string;
    const restore = async (id: string | null) => (await owner.post(`${url}/restore`, { checkpoint: id })).json();
    await owner.post(`${url}/draft`, move(0, 0, 1));
    const old = await checkpoint('Old');
    // As it was saved before there were sections.
    await query('UPDATE checkpoints SET sections = NULL');
    const [a, b] = (await changeSections(owner, { add: [part('A'), part('B', 1)] })).json() as Section[];
    const divided = await checkpoint('Divided'), good = await sectionsOf(owner);
    expect((await owner.get(`${url}/checkpoints/${divided}`)).json().sections).toEqual(good);

    await changeSections(owner, { change: [{ id: a.id, name: 'Z', status: 'done' }], remove: [b.id], add: [part('C', 2)] });
    const later = await sectionsOf(owner);
    // Only the sections differ, so the lines get no new edit. What was there is kept all the same.
    expect(await restore(divided)).toEqual({ revision: 1, changed: true });
    expect(await sectionsOf(owner)).toEqual(good);
    const [before] = await checkpointsOf(owner);
    expect(before).toMatchObject({ kind: 'restore', revision: 1, sections: 2 });
    await restore(before.id);
    expect(await sectionsOf(owner)).toEqual(later);
    expect(await restore(before.id)).toEqual({ revision: 1, changed: false });

    // Neither an older checkpoint nor discarding all edits says anything about sections.
    expect((await checkpointsOf(owner)).find(item => item.id === old)?.sections).toBeNull();
    await owner.post(`${url}/draft`, move(1, 1, 2));
    await restore(old);
    await restore(null);
    expect((await documentOf(owner)).document.lines[LINE].points[0]).toEqual([0, 0]);
    expect(await sectionsOf(owner)).toEqual(later);
  });

  it('copies sections with a drawing, and its checkpoints fit them', async () => {
    const owner = await admin(), url = `/api/drawings/${OLD_RUN}`;
    await owner.post(`${url}/draft`, move(0, 0, 1));
    const [{ id }] = (await changeSections(owner, { add: [part('A')] })).json() as Section[];
    await owner.post(`${url}/checkpoints`, { name: 'Start' });
    const copy = (await owner.post(`${url}/copy`, { name: 'B' })).json().id as string;
    const good = await sectionsOf(owner);
    expect(await sectionsOf(owner, copy)).toEqual(good);
    await changeSections(owner, { change: [{ id, status: 'done' }] }, copy);
    expect(await sectionsOf(owner)).toEqual(good);
    await owner.post(`/api/drawings/${copy}/restore`, { checkpoint: (await checkpointsOf(owner, copy))[0].id });
    expect(await sectionsOf(owner, copy)).toEqual(good);
  });

  const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from('picture')]);
  const upload = (who: Browser, project: string, contents: Buffer, { name = 'Site photo (1).png', note = '', type = 'image/png' } = {}) =>
    app.inject({ method: 'POST', url: `/api/projects/${project}/files?name=${encodeURIComponent(name)}${note && `&note=${note}`}`, headers: { cookie: who.cookie, 'content-type': type }, payload: contents });
  const notesOf = async (who: Browser, project: string) => (await who.get(`/api/projects/${project}/notes`)).json() as Note[];

  it('keeps notes and their screenshots exactly through a restart', async () => {
    const owner = await admin(), [{ id: project }] = await projectsOf(owner), point = [-87.9054951667785, 42.429352534655];
    const [{ id: section }] = (await changeSections(owner, { add: [part('A')] })).json() as Section[];
    const added = await owner.post(`/api/projects/${project}/notes`, { text: ' Check this curb ', drawing: OLD_RUN, section, point });
    expect(added.statusCode).toBe(201);
    const { id } = added.json();
    expect((await upload(owner, project, PNG, { note: id })).statusCode).toBe(201);
    await owner.post(`/api/projects/${project}/notes`, { text: 'About everything' });
    const before = await notesOf(owner, project);
    expect(before).toMatchObject([{ text: 'About everything', drawing: null, point: null, files: [] },
      { id, text: 'Check this curb', drawing: OLD_RUN, section, point, resolved: null, author: { name: 'Test Admin' }, files: [{ name: 'Site photo (1).png', type: 'image/png', size: PNG.length }] }]);
    await app.close();
    app = await start();
    const again = await admin();
    expect(await notesOf(again, project)).toEqual(before);
    const file = await again.get(`/api/projects/${project}/files/${before[1].files[0].id}`);
    expect(file.rawPayload.equals(PNG)).toBe(true);
    expect(file.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'content-disposition': "inline; filename*=UTF-8''Site%20photo%20%281%29.png" });
    // The section goes, the note stays.
    await changeSections(again, { remove: [section] });
    expect((await notesOf(again, project))[1].section).toBe(section);
  });

  it('lets reviewers add notes and settle those of others, but change only their own', async () => {
    const owner = await admin(), person = await one(), [{ id: project }] = await projectsOf(owner), url = `/api/projects/${project}/notes`;
    const { id: theirs } = (await owner.post(url, { text: 'From the owner' })).json();
    expect((await person.get(url)).statusCode).toBe(404);
    await share(owner, project, person, 'viewer');
    expect([(await person.get(url)).statusCode, (await person.post(url, { text: 'Mine' })).statusCode, (await upload(person, project, PNG)).statusCode]).toEqual([200, 403, 403]);
    await share(owner, project, person, 'reviewer');
    const { id: own } = (await person.post(url, { text: 'Mine' })).json();
    expect((await person.post(`${url}/${own}`, { text: 'Mine, corrected' })).statusCode).toBe(204);
    expect((await person.post(`${url}/${theirs}`, { resolved: true })).statusCode).toBe(204);
    for (const change of [{ text: 'Changed' }, { removed: true }]) expect((await person.post(`${url}/${theirs}`, change)).statusCode).toBe(403);
    expect((await upload(person, project, PNG, { note: theirs })).statusCode).toBe(403);
    expect(await readdir(join(folder, 'attachments'))).toEqual([]);
    expect(await notesOf(owner, project)).toMatchObject([{ text: 'Mine, corrected' }, { text: 'From the owner', resolved: { by: 'Test Engineer One' } }]);
    await person.post(`${url}/${theirs}`, { resolved: false });
    expect((await owner.post(`${url}/${own}`, { removed: true })).statusCode).toBe(204);
    expect(await notesOf(owner, project)).toMatchObject([{ id: theirs, resolved: null }]);
  });

  it('takes only pictures and PDF files, whatever they are called', async () => {
    const owner = await admin(), [{ id: project }] = await projectsOf(owner);
    expect((await upload(owner, project, Buffer.from('<script>alert(1)</script>'))).statusCode).toBe(415);
    expect((await upload(owner, project, Buffer.from('<svg/>'), { name: 'a.svg', type: 'image/svg+xml' })).statusCode).toBe(415);
    expect((await upload(owner, project, Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)]))).statusCode).toBe(413);
    expect((await upload(owner, project, PNG, { name: ' ' })).statusCode).toBe(400);
    expect((await upload(owner, project, Buffer.from('%PDF-1.7'), { name: 'Plan.pdf', type: 'image/png' })).statusCode).toBe(201);
    const [file] = (await owner.get(`/api/projects/${project}/files`)).json() as ProjectFile[];
    expect(file).toMatchObject({ name: 'Plan.pdf', type: 'application/pdf', author: 'Test Admin' });
    expect((await owner.get(`/api/projects/${project}/files/${file.id}`)).headers['content-disposition']).toContain('attachment');
    // A file is only there through its own project.
    const { id: other } = (await owner.post('/api/projects', { name: 'Other' })).json();
    expect((await owner.get(`/api/projects/${other}/files/${file.id}`)).statusCode).toBe(404);
    expect((await owner.post(`/api/projects/${project}/files/${file.id}/remove`)).statusCode).toBe(204);
    expect((await owner.get(`/api/projects/${project}/files/${file.id}`)).statusCode).toBe(404);
  });

  it('refuses notes that make no sense', async () => {
    const owner = await admin(), [{ id: project }] = await projectsOf(owner), url = `/api/projects/${project}/notes`;
    const { id: other } = (await owner.post('/api/projects', { name: 'Other' })).json();
    const status = async (body: object, address = url) => (await owner.post(address, body)).statusCode;
    expect(await Promise.all([{ text: ' ' }, { text: 'x'.repeat(4001) }, { text: 'a', point: [1, 2] }, { text: 'a', drawing: OLD_RUN, point: [200, 2] }, { text: 'a', drawing: OLD_RUN, section: 'x' }].map(body => status(body)))).toEqual([400, 400, 400, 400, 400]);
    expect(await status({ text: 'a', drawing: OLD_RUN }, `/api/projects/${other}/notes`)).toBe(404);
    expect(await status({ text: 'a', drawing: OLD_RUN, section: other })).toBe(409);
    const { id } = (await owner.post(url, { text: 'a' })).json();
    expect([await status({}, `${url}/${id}`), await status({ removed: false }, `${url}/${id}`), await status({ point: [1, 2] }, `${url}/${id}`)]).toEqual([400, 400, 400]);
    expect(await status({ text: 'b' }, `/api/projects/${other}/notes/${id}`)).toBe(404);
  });

  it('links projects without giving away the names of private ones', async () => {
    const owner = await admin(), person = await one(), engineer = await two(), [{ id: project }] = await projectsOf(owner), url = `/api/projects/${project}/links`;
    const { id: secret } = (await engineer.post('/api/projects', { name: 'Secret' })).json();
    await share(owner, project, person, 'editor');
    const { id: own } = (await person.post('/api/projects', { name: 'Own' })).json();
    expect((await person.post(url, { add: { project: secret } })).statusCode).toBe(404);
    for (const address of ['javascript:alert(1)', 'example.com', '']) expect((await person.post(url, { add: { url: address } })).statusCode).toBe(400);
    expect((await person.post(url, { add: { project } })).statusCode).toBe(400);
    await owner.post(url, { add: { project: secret, description: 'Next to it' } });
    await person.post(url, { add: { project: own } });
    const links = (await person.post(url, { add: { url: 'https://example.com/plan', description: 'Permit' } })).json() as ProjectLink[];
    expect(links).toMatchObject([{ url: null, project: null, description: 'Next to it' }, { url: null, project: { id: own, name: 'Own' } }, { url: 'https://example.com/plan', project: null }]);
    expect((await owner.get(url)).json()[0].project.name).toBe('Secret');
    expect((await person.post(url, { remove: links[2].id })).json()).toHaveLength(2);
    await share(owner, project, person, 'reviewer');
    expect([(await person.get(url)).statusCode, (await person.post(url, { remove: links[0].id })).statusCode]).toEqual([200, 403]);
  });

  it('shows another drawing in its latest version, or as it was at a checkpoint', async () => {
    const owner = await admin(), { id: copy } = (await owner.post(`/api/drawings/${OLD_RUN}/copy`, { name: 'Next door' })).json(), url = `/api/drawings/${OLD_RUN}/references`;
    const [reference] = (await owner.post(url, { add: { drawing: copy } })).json() as DrawingReference[];
    expect(reference).toMatchObject({ drawing: { id: copy, name: 'Next door' }, checkpoint: null, visible: true });
    const lines = async () => ((await owner.get(`${url}/${reference.id}`)).json() as ReferenceLines).lines;
    expect(await lines()).toEqual([{ layer: 'road_left_edges', points: [[0, 0], [1, 0]] }]);
    const { id: checkpoint } = (await owner.post(`/api/drawings/${copy}/checkpoints`, { name: 'First' })).json();
    await owner.post(`/api/drawings/${copy}/draft`, move(0, 0, 0.1234567890123));
    expect((await lines())[0].points).toEqual([[0, 0.1234567890123], [1, 0]]);
    expect((await owner.post(url, { change: { id: reference.id, checkpoint, visible: false } })).json()).toMatchObject([{ checkpoint: { id: checkpoint, name: 'First' }, visible: false }]);
    expect((await lines())[0].points).toEqual([[0, 0], [1, 0]]);
    // Looking at it changed neither drawing.
    expect((await owner.get(`/api/drawings/${OLD_RUN}/draft`)).json().revision).toBe(0);
    expect((await owner.get(`/api/drawings/${copy}/draft`)).json().revision).toBe(1);
    // A copy shows the same drawings underneath.
    const { id: second } = (await owner.post(`/api/drawings/${OLD_RUN}/copy`, { name: 'Second' })).json();
    expect((await owner.get(`/api/drawings/${second}/references`)).json()).toMatchObject([{ drawing: { id: copy }, checkpoint: { id: checkpoint }, visible: false }]);
    const status = async (body: object) => (await owner.post(url, body)).statusCode;
    expect([await status({ add: { drawing: copy } }), await status({ add: { drawing: OLD_RUN } }), await status({ add: { drawing: UNKNOWN } }), await status({ add: { drawing: second, checkpoint } }), await status({ change: { id: reference.id } }), await status({})])
      .toEqual([409, 400, 404, 404, 400, 400]);
    expect((await owner.post(url, { remove: reference.id })).json()).toEqual([]);
    expect(await status({ remove: reference.id })).toBe(404);
  });

  it('shows a referenced drawing only to people who may open it', async () => {
    const owner = await admin(), person = await one(), engineer = await two();
    // The engineer has a drawing of their own, and the admin's project is shared with both.
    await writeRun(NEW_RUN);
    await engineer.post('/api/runs', {});
    await projectsOf(engineer);
    const [{ id: project }] = (await projectsOf(owner)).filter(item => item.drawings.some(drawing => drawing.id === OLD_RUN)), url = `/api/drawings/${OLD_RUN}/references`;
    await share(owner, project, person, 'editor');
    await share(owner, project, engineer, 'editor');
    expect((await person.post(url, { add: { drawing: NEW_RUN } })).statusCode).toBe(404);
    const [reference] = (await engineer.post(url, { add: { drawing: NEW_RUN } })).json() as DrawingReference[];
    expect(reference.drawing?.id).toBe(NEW_RUN);
    expect((await engineer.get(`${url}/${reference.id}`)).statusCode).toBe(200);
    expect((await person.get(url)).json()).toEqual([{ id: reference.id, drawing: null, checkpoint: null, visible: true }]);
    expect((await person.get(`${url}/${reference.id}`)).statusCode).toBe(404);
    expect((await person.post(url, { change: { id: reference.id, checkpoint: null } })).statusCode).toBe(404);
    // A viewer sees references but does not change them.
    await share(owner, project, engineer, 'viewer');
    expect([(await engineer.get(url)).statusCode, (await engineer.post(url, { remove: reference.id })).statusCode]).toEqual([200, 403]);
  });

  it('puts a new run in the chosen project, or in a personal one', async () => {
    const owner = await one(), person = await two();
    const project = (await owner.post('/api/projects', { name: ' Highland Park ' })).json().id;
    expect((await person.post('/api/runs', { projectId: project })).statusCode).toBe(404);
    await share(owner, project, person, 'viewer');
    expect((await person.post('/api/runs', { projectId: project })).statusCode).toBe(403);
    expect(received).toEqual([]);
    await share(owner, project, person, 'editor');
    expect((await person.post('/api/runs', { projectId: project, source: 'osm' })).statusCode).toBe(202);
    // The engine does not know projects.
    expect(JSON.parse(received[0].body)).toEqual({ source: 'osm' });
    expect(await projectsOf(owner)).toMatchObject([{ name: 'Highland Park', drawings: [{ id: NEW_RUN, ready: false }] }]);
    await owner.get(`/api/runs/${NEW_RUN}`);
    expect((await projectsOf(owner))[0].drawings[0].ready).toBe(true);
  });

  it('always keeps an owner and an admin', async () => {
    const boss = await admin(), owner = await one(), person = await two();
    const project = (await owner.post('/api/projects', { name: 'P' })).json().id;
    expect((await share(owner, project, owner, 'viewer')).statusCode).toBe(409);
    await share(owner, project, person, 'owner');
    expect((await share(owner, project, owner, null)).statusCode).toBe(200);
    const self = await personId(boss);
    expect((await boss.post(`/api/admin/people/${self}`, { role: 'engineer' })).statusCode).toBe(409);
    expect((await boss.post(`/api/admin/people/${self}`, { active: false })).statusCode).toBe(409);
    expect((await boss.get('/api/auth/session')).json().user.role).toBe('admin');
  });

  it('signs a deactivated person out at once, and frees their drawing', async () => {
    const boss = await admin(), person = await one(), [{ id: project }] = await projectsOf(boss);
    await share(boss, project, person, 'editor');
    expect((await person.post(`/api/drawings/${OLD_RUN}/editing`)).json().mine).toBe(true);
    const people = (await boss.post(`/api/admin/people/${await personId(person)}`, { active: false })).json() as PeopleReply;
    expect(people.people.find((item: ManagedPerson) => item.email.startsWith('engineer1'))!.active).toBe(false);
    expect((await person.get('/api/projects')).statusCode).toBe(401);
    expect((await one()).status).toBe(403);
    expect((await boss.get(`/api/drawings/${OLD_RUN}/editing`)).json().editor).toBeNull();
  });

  it('lets an invited person in once, with the invited role', async () => {
    const boss = await admin();
    expect((await browser('new@example.com')).status).toBe(403);
    expect((await boss.post('/api/admin/people/invitations', { email: 'New@Example.com', role: 'engineer' })).json().invitations).toMatchObject([{ email: 'new@example.com' }]);
    const person = await browser('new@example.com');
    expect((await person.get('/api/auth/session')).json().user).toMatchObject({ role: 'engineer' });
    expect((await boss.get('/api/admin/people')).json().invitations).toEqual([]);
    await boss.post('/api/admin/people/invitations', { email: 'late@example.com', role: 'admin' });
    await query("UPDATE invitations SET expires_at = now() - interval '1 day'");
    expect((await browser('late@example.com')).status).toBe(403);
  });

  it('lets one person edit a drawing at a time', async () => {
    const boss = await admin(), first = await one(), second = await two(), [{ id: project }] = await projectsOf(boss);
    await share(boss, project, first, 'editor');
    await share(boss, project, second, 'editor');
    const editing = `/api/drawings/${OLD_RUN}/editing`, draft = `/api/drawings/${OLD_RUN}/draft`;
    expect((await first.post(editing)).json()).toMatchObject({ mine: true, access: 'editor' });
    expect((await second.post(editing, { takeOver: true })).json()).toMatchObject({ mine: false, editor: { name: 'Test Engineer One' } });
    const refused = await second.post(draft, move(0, 0, 5, 'two'));
    expect(refused.statusCode).toBe(423);
    expect(refused.json().error).toMatch(/Test Engineer One is editing/);
    expect((await first.post(draft, move(0, 0, 5, 'one'))).statusCode).toBe(200);
    expect(await query('SELECT users.name FROM drawing_edits JOIN users ON users.id = user_id')).toEqual([{ name: 'Test Engineer One' }]);

    // Asked for, handed over, and nobody else gets in between.
    expect((await second.post(`${editing}/request`)).json().requestedBy).toMatchObject({ name: 'Test Engineer Two' });
    expect((await first.post(editing)).json().requestedBy).toMatchObject({ name: 'Test Engineer Two' });
    await first.post(`${editing}/release`);
    expect((await first.post(editing)).json()).toMatchObject({ mine: false, editor: { name: 'Test Engineer Two' } });
    expect((await second.post(draft, move(1, 5, 6, 'two'))).statusCode).toBe(200);

    // The owner takes over. A lock without activity ends by itself.
    expect((await boss.post(editing)).json().mine).toBe(false);
    expect((await boss.post(editing, { takeOver: true })).json().mine).toBe(true);
    expect((await second.post(draft, move(2, 6, 7, 'two'))).statusCode).toBe(423);
    await query("UPDATE drawing_locks SET active_at = now() - interval '11 minutes'");
    expect((await second.post(draft, move(2, 6, 7, 'two'))).statusCode).toBe(200);
    expect((await query("SELECT action FROM activity_log WHERE action = 'editing-taken-over'"))).toHaveLength(1);
  });

  it('gives the lock to one of several people who start at the same moment, also while saving', async () => {
    const boss = await admin(), people = [await one(), await two()], [{ id: project }] = await projectsOf(boss);
    for (const person of people) await share(boss, project, person, 'editor');
    for (let round = 0; round < 8; round++) {
      await query('DELETE FROM drawing_locks');
      const replies = await Promise.all(people.flatMap((person, index) => [
        person.post(`/api/drawings/${OLD_RUN}/editing`), person.post(`/api/drawings/${OLD_RUN}/draft`, move(0, 77, 1, `p${index}`)),
      ]));
      expect(replies.filter(reply => reply.statusCode >= 500).map(reply => reply.body)).toEqual([]);
      expect([replies[0], replies[2]].filter(reply => reply.json().mine).length).toBe(1);
    }
  });

  it('records what an admin opens without being a member, once a day', async () => {
    const boss = await admin(), owner = await one();
    const project = (await owner.post('/api/projects', { name: 'P' })).json().id;
    await boss.get(`/api/projects/${project}/members`);
    await boss.get(`/api/projects/${project}/members`);
    expect(await query("SELECT project_id FROM activity_log WHERE action = 'admin-access'")).toEqual([{ project_id: project }]);
  });

  it('does not accept test users or their sessions once Microsoft sign-in is on', async () => {
    const boss = await admin();
    await query("INSERT INTO users (name, email, role) VALUES ('Real', 'real@example.com', 'admin')");
    const id = '00000000-0000-0000-0000-000000000000';
    const hosted = await start({ GEODRAFT_MICROSOFT_TENANT: id, GEODRAFT_MICROSOFT_CLIENT_ID: id, GEODRAFT_MICROSOFT_CLIENT_SECRET: 'x' });
    try {
      expect((await hosted.inject({ url: '/api/projects', headers: { cookie: boss.cookie } })).statusCode).toBe(401);
      expect((await browser('admin@geodraft.test', hosted)).status).toBe(404);
      expect((await hosted.inject({ url: '/api/auth/session' })).json()).toEqual({ login: 'microsoft', user: null });
      expect((await hosted.inject({ url: '/api/auth/callback?code=x&state=y' })).headers.location).toBe('/?sign-in=failed');
    } finally {
      await hosted.close();
    }
  });
});

describe('login settings', () => {
  const tenant = { GEODRAFT_MICROSOFT_TENANT: '00000000-0000-0000-0000-000000000000', GEODRAFT_MICROSOFT_CLIENT_ID: 'c', GEODRAFT_MICROSOFT_CLIENT_SECRET: 's' };
  it.each([
    ['another address', { GEODRAFT_API_HOST: '0.0.0.0' }],
    ['a public web address', { GEODRAFT_WEB_ORIGIN: 'https://geodraft.example.com' }],
    ['files instead of a database, on another address', { GEODRAFT_API_HOST: '10.0.0.5', GEODRAFT_DRAFT_STORAGE: 'files' }],
    ['half of the Microsoft settings', { GEODRAFT_MICROSOFT_TENANT: tenant.GEODRAFT_MICROSOFT_TENANT }],
    ['the directory of every company', { ...tenant, GEODRAFT_MICROSOFT_TENANT: 'common' }],
  ])('refuses to start with %s', (_name, env) => {
    expect(() => readServerConfig(env, [])).toThrow();
  });
  it('starts on another address with Microsoft sign-in', () => {
    expect(readServerConfig({ ...tenant, GEODRAFT_API_HOST: '0.0.0.0' }, []).microsoft!.clientId).toBe('c');
  });
});
