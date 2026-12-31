import Fastify, { LogController } from 'fastify';
import type { ServerConfig } from './config.ts';
import { Database, installErrorReplies } from './database/database.ts';
import { installRequestLog, prettyLogStream, prettyLogsEnabled } from './http/dev-logging.ts';
import { EngineClient } from './http/engine-client.ts';
import { installRequestGuard } from './http/request-guard.ts';
import { registerOsmTileController } from './modules/basemap/osm-tile-controller.ts';
import { registerBoundaryController } from './modules/boundary/boundary-controller.ts';
import { HttpBoundaryEngine } from './modules/boundary/http-boundary-engine.ts';
import { registerCrsController } from './modules/crs/crs-controller.ts';
import { HttpCrsEngine } from './modules/crs/http-crs-engine.ts';
import { installAccessGuard, requireAccessRules } from './modules/auth/access-guard.ts';
import { registerAuthController, registerNoLogin } from './modules/auth/auth-controller.ts';
import { MicrosoftLogin } from './modules/auth/microsoft-login.ts';
import { registerPeopleController } from './modules/auth/people-controller.ts';
import { addTestUsers, firstAdmin, PeopleStore } from './modules/auth/people-store.ts';
import { registerCheckpointController } from './modules/drafts/checkpoint-controller.ts';
import { CheckpointStore } from './modules/drafts/checkpoint-store.ts';
import { registerEditingController } from './modules/drafts/editing-controller.ts';
import { EditingStore } from './modules/drafts/editing-store.ts';
import { registerDrawingController } from './modules/projects/drawing-controller.ts';
import { DrawingStore } from './modules/projects/drawing-store.ts';
import { registerProjectController } from './modules/projects/project-controller.ts';
import { adoptUnowned, ProjectStore } from './modules/projects/project-store.ts';
import { registerDraftController } from './modules/drafts/draft-controller.ts';
import { FileDraftStore } from './modules/drafts/file-draft-store.ts';
import { importJournals } from './modules/drafts/import-journals.ts';
import { PostgresDraftStore } from './modules/drafts/postgres-draft-store.ts';
import { FileStore } from './modules/notes/file-store.ts';
import { LinkStore } from './modules/notes/link-store.ts';
import { registerNoteController } from './modules/notes/note-controller.ts';
import { NoteStore } from './modules/notes/note-store.ts';
import { registerReferenceController } from './modules/references/reference-controller.ts';
import { ReferenceStore } from './modules/references/reference-store.ts';
import { HttpPlatEngine } from './modules/plats/http-plat-engine.ts';
import { registerPlatController } from './modules/plats/plat-controller.ts';
import { FileRunArtifacts } from './modules/runs/file-run-artifacts.ts';
import { HttpRunEngine } from './modules/runs/http-run-engine.ts';
import { registerSectionController } from './modules/sections/section-controller.ts';
import { SectionStore } from './modules/sections/section-store.ts';
import { registerRunController } from './modules/runs/run-controller.ts';
import { HttpSatelliteEngine } from './modules/satellite/http-satellite-engine.ts';
import { registerSatelliteController } from './modules/satellite/satellite-controller.ts';
import { HttpSmartDraftingEngine } from './modules/smart-drafting/http-smart-drafting-engine.ts';
import { SqliteToolAccess } from './modules/settings/sqlite-tool-access.ts';
import { registerToolAccessController } from './modules/settings/tool-access-controller.ts';
import { registerSmartDraftingController } from './modules/smart-drafting/smart-drafting-controller.ts';
import { registerWorkbenchView } from './modules/workbench/workbench-view.ts';

export async function createApp(config: ServerConfig) {
  const pretty = prettyLogsEnabled();
  const app = Fastify({
    logger: pretty ? { stream: await prettyLogStream() } : true,
    // Pretty mode logs one line per request itself (installRequestLog).
    ...(pretty && { logController: new LogController({ disableRequestLogging: true }) }),
    bodyLimit: 8 * 1024 * 1024,
  });
  if (pretty) installRequestLog(app);

  requireAccessRules(app);
  installRequestGuard(app, config.webOrigin);
  installErrorReplies(app);
  app.decorateRequest('user', null);
  app.decorateRequest('access', null);
  app.get('/health', async () => ({ status: 'ok' }));

  const engine = new EngineClient(config.engineUrl);
  const artifacts = new FileRunArtifacts(config.runsDirectory);
  let records: ProjectStore | undefined, checkpoints: CheckpointStore | undefined;
  if (config.draftStorage === 'files') {
    registerNoLogin(app);
    registerDraftController(app, { drafts: new FileDraftStore(config.draftsDirectory, artifacts) });
  } else {
    const login = config.microsoft ? 'microsoft' : 'development';
    const secureCookies = config.webOrigin?.protocol === 'https:';
    const notCopied = new Set<string>();
    const database = new Database(config.databaseUrl, async client => {
      if (login === 'development') await addTestUsers(client);
      const admin = await firstAdmin(client, login);
      await adoptUnowned(client, admin, [], artifacts);
      await importJournals(client, config.draftsDirectory, admin, notCopied, app.log);
      await adoptUnowned(client, admin, await artifacts.all(), artifacts);
    });
    app.addHook('onClose', () => database.close());
    const people = new PeopleStore(database, login);
    const projects = records = new ProjectStore(database, artifacts);
    installAccessGuard(app, { people, projects, secureCookies });
    registerAuthController(app, { people, microsoft: config.microsoft && new MicrosoftLogin(config.microsoft), webOrigin: config.webOrigin, secureCookies });
    registerPeopleController(app, { people });
    registerProjectController(app, { projects });
    registerEditingController(app, { editing: new EditingStore(database), projects });
    const drafts = new PostgresDraftStore(database, artifacts, notCopied);
    registerDrawingController(app, { drawings: new DrawingStore(database), drafts });
    registerDraftController(app, { drafts });
    checkpoints = new CheckpointStore(database, drafts);
    registerCheckpointController(app, { checkpoints });
    registerSectionController(app, { sections: new SectionStore(database) });
    await registerNoteController(app, { notes: new NoteStore(database), files: new FileStore(database, config.attachmentsDirectory), links: new LinkStore(database, projects) });
    registerReferenceController(app, { references: new ReferenceStore(database, { projects, drafts, checkpoints }) });
    // Do not wait, so that the server can start before the database.
    database.ready().catch(error => app.log.error({ err: error }, 'The database is not ready. It is tried again with the next request.'));
  }
  registerRunController(app, { engine: new HttpRunEngine(engine), artifacts, records, checkpoints });
  const tools = new SqliteToolAccess(config.settingsFile);
  app.addHook('onClose', async () => tools.close());
  registerToolAccessController(app, { tools });
  registerCrsController(app, { engine: new HttpCrsEngine(engine) });
  registerBoundaryController(app, { engine: new HttpBoundaryEngine(engine) });
  await registerPlatController(app, { engine: new HttpPlatEngine(engine) });
  registerSatelliteController(app, { engine: new HttpSatelliteEngine(engine) });
  registerOsmTileController(app, { engine });
  registerSmartDraftingController(app, { engine: new HttpSmartDraftingEngine(engine), enabled: config.smartDrafting });

  if (config.webDirectory) await registerWorkbenchView(app, config.webDirectory);
  return app;
}
