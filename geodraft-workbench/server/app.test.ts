import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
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
    GEODRAFT_RUNS: join(folder, 'runs'), GEODRAFT_DRAFTS: join(folder, 'drafts'), GEODRAFT_SETTINGS: join(folder, 'settings.sqlite'), ...env,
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
