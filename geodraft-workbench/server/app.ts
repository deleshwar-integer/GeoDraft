import Fastify, { LogController } from 'fastify';
import type { ServerConfig } from './config.ts';
import { Database, installDatabaseErrors } from './database/database.ts';
import { installRequestLog, prettyLogStream, prettyLogsEnabled } from './http/dev-logging.ts';
import { EngineClient } from './http/engine-client.ts';
import { installRequestGuard } from './http/request-guard.ts';
import { registerOsmTileController } from './modules/basemap/osm-tile-controller.ts';
import { registerBoundaryController } from './modules/boundary/boundary-controller.ts';
import { HttpBoundaryEngine } from './modules/boundary/http-boundary-engine.ts';
import { registerCrsController } from './modules/crs/crs-controller.ts';
import { HttpCrsEngine } from './modules/crs/http-crs-engine.ts';
import { registerDraftController } from './modules/drafts/draft-controller.ts';
import { FileDraftStore } from './modules/drafts/file-draft-store.ts';
import { importJournals } from './modules/drafts/import-journals.ts';
import { PostgresDraftStore } from './modules/drafts/postgres-draft-store.ts';
import { HttpPlatEngine } from './modules/plats/http-plat-engine.ts';
import { registerPlatController } from './modules/plats/plat-controller.ts';
import { FileRunArtifacts } from './modules/runs/file-run-artifacts.ts';
import { HttpRunEngine } from './modules/runs/http-run-engine.ts';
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

  installRequestGuard(app, config.webOrigin);
  app.get('/health', async () => ({ status: 'ok' }));

  const engine = new EngineClient(config.engineUrl);
  const artifacts = new FileRunArtifacts(config.runsDirectory);
  registerRunController(app, { engine: new HttpRunEngine(engine), artifacts });
  if (config.draftStorage === 'files') {
    registerDraftController(app, { drafts: new FileDraftStore(config.draftsDirectory, artifacts) });
  } else {
    const notCopied = new Set<string>();
    const database = new Database(config.databaseUrl, client => importJournals(client, config.draftsDirectory, notCopied, app.log));
    app.addHook('onClose', () => database.close());
    installDatabaseErrors(app);
    registerDraftController(app, { drafts: new PostgresDraftStore(database, artifacts, notCopied) });
    // Do not wait: the rest of the workbench also works without the database.
    database.ready().catch(error => app.log.error({ err: error }, 'The database is not ready. It is tried again when a drawing is opened.'));
  }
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
