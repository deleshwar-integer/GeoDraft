import Fastify from 'fastify';
import type { ServerConfig } from './config.ts';
import { EngineClient } from './http/engine-client.ts';
import { installRequestGuard } from './http/request-guard.ts';
import { registerOsmTileController } from './modules/basemap/osm-tile-controller.ts';
import { registerBoundaryController } from './modules/boundary/boundary-controller.ts';
import { HttpBoundaryEngine } from './modules/boundary/http-boundary-engine.ts';
import { registerCrsController } from './modules/crs/crs-controller.ts';
import { HttpCrsEngine } from './modules/crs/http-crs-engine.ts';
import { HttpPlatEngine } from './modules/plats/http-plat-engine.ts';
import { registerPlatController } from './modules/plats/plat-controller.ts';
import { FileRunArtifacts } from './modules/runs/file-run-artifacts.ts';
import { HttpRunEngine } from './modules/runs/http-run-engine.ts';
import { registerRunController } from './modules/runs/run-controller.ts';
import { HttpSatelliteEngine } from './modules/satellite/http-satellite-engine.ts';
import { registerSatelliteController } from './modules/satellite/satellite-controller.ts';
import { registerWorkbenchView } from './modules/workbench/workbench-view.ts';

export async function createApp(config: ServerConfig) {
  const app = Fastify({ logger: true, bodyLimit: 8 * 1024 * 1024 });

  installRequestGuard(app, config.webOrigin);
  app.get('/health', async () => ({ status: 'ok' }));

  const engine = new EngineClient(config.engineUrl);
  registerRunController(app, {
    engine: new HttpRunEngine(engine),
    artifacts: new FileRunArtifacts(config.runsDirectory),
  });
  registerCrsController(app, { engine: new HttpCrsEngine(engine) });
  registerBoundaryController(app, { engine: new HttpBoundaryEngine(engine) });
  await registerPlatController(app, { engine: new HttpPlatEngine(engine) });
  registerSatelliteController(app, { engine: new HttpSatelliteEngine(engine) });
  registerOsmTileController(app, { engine });

  if (config.webDirectory) await registerWorkbenchView(app, config.webDirectory);
  return app;
}
