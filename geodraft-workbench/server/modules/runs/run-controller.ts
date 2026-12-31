import type { FastifyInstance } from 'fastify';
import { ENGINE_DOWN, engineFileResponse, problem, respondFromEngine } from '../../http/replies.ts';
import { isRunId, type RunArtifactStore, type RunEngine } from './run-contracts.ts';
import { artifactResponse, catalogResponse } from './run-view.ts';
import { isTimeout } from '../../http/engine-client.ts';

interface RunControllerDependencies {
  engine: RunEngine;
  artifacts: RunArtifactStore;
}

export function registerRunController(app: FastifyInstance, { engine, artifacts }: RunControllerDependencies) {
  app.post('/api/parcels/preview/start', (request, reply) => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return problem(reply, 400, 'Send a JSON object.');
    if (!engine.startParcelPreview) return problem(reply, 503, 'Restart the Automation Tool to enable live parcel progress.');
    return respondFromEngine(request.log, reply, () => engine.startParcelPreview!(body));
  });

  app.get<{ Params: { id: string } }>('/api/parcels/previews/:id', (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid parcel preview ID.');
    if (!engine.getParcelPreview) return problem(reply, 503, 'Restart the Automation Tool to enable live parcel progress.');
    return respondFromEngine(request.log, reply, () => engine.getParcelPreview!(id));
  });

  app.post('/api/parcels/preview', (request, reply) => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return problem(reply, 400, 'Send a JSON object.');
    if (!engine.previewParcels) return problem(reply, 503, 'Parcel preview is unavailable.');
    return respondFromEngine(request.log, reply, () => engine.previewParcels!(body));
  });

  app.post('/api/runs', (request, reply) => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return problem(reply, 400, 'Send a JSON object.');
    }
    return respondFromEngine(request.log, reply, () => engine.start(body));
  });

  app.post<{ Params: { id: string } }>('/api/runs/:id/manual-draft', async (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid run ID.');
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return problem(reply, 400, 'Send a JSON object.');
    }
    try {
      return engineFileResponse(reply, await engine.exportDraft(id, body));
    } catch (error) {
      request.log.warn({ err: error }, 'Automation engine unavailable');
      if (isTimeout(error)) {
        return problem(reply, 504, 'The export was stopped because it took too long. Your edits are safe. Close other heavy programs, then try again.');
      }
      return problem(reply, 502, ENGINE_DOWN);
    }
  });

  app.get<{ Params: { id: string } }>('/api/runs/:id', (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid run ID.');
    return respondFromEngine(request.log, reply, () => engine.getStatus(id));
  });

  app.get<{ Params: { id: string } }>('/api/runs/:id/layers', async (request, reply) => {
    const { id } = request.params;
    const entries = await artifacts.catalog(id);
    if (!entries) return problem(reply, 404, 'Saved run layers are unavailable.');
    return catalogResponse(reply, id, entries);
  });

  app.get<{ Params: { id: string } }>('/api/runs/:id/report', async (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid run ID.');
    const data = await artifacts.readReport(id);
    if (!data) return problem(reply, 404, 'This run has no report yet.');
    return reply.send(data);
  });

  app.get<{ Params: { id: string; name: string } }>('/api/runs/:id/files/:name', async (request, reply) => {
    const { id, name } = request.params;
    if (name === 'parcel_original.geojson' && engine.parcelOriginal) {
      if (!isRunId(id)) return problem(reply, 400, 'Invalid run ID.');
      try { return engineFileResponse(reply, await engine.parcelOriginal(id)); }
      catch { return problem(reply, 502, 'Original parcel reference is unavailable. Retry after restarting the Automation Tool.'); }
    }
    if (name === 'parcels.geojson' && engine.parcelDisplay) {
      if (!isRunId(id)) return problem(reply, 400, 'Invalid run ID.');
      try { return engineFileResponse(reply, await engine.parcelDisplay(id)); }
      catch (error) {
        request.log.warn({ err: error }, 'Could not load clipped parcel lines');
        return problem(reply, 502, 'Parcel display is unavailable. Retry after restarting the Automation Tool.');
      }
    }
    const artifact = await artifacts.findArtifact(id, name);
    if (!artifact) return problem(reply, 404, 'File unavailable.');
    return artifactResponse(reply, artifact);
  });
}
