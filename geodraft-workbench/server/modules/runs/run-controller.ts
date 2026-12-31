import type { FastifyInstance } from 'fastify';
import { jsonObject } from '../../http/json-body.ts';
import type { CheckpointStore } from '../drafts/checkpoint-store.ts';
import type { ProjectStore } from '../projects/project-store.ts';
import { ENGINE_DOWN, engineFileResponse, problem, respondFromEngine } from '../../http/replies.ts';
import { isRunId, type RunArtifactStore, type RunEngine } from './run-contracts.ts';
import { artifactResponse, catalogResponse } from './run-view.ts';
import { isTimeout } from '../../http/engine-client.ts';

interface RunControllerDependencies {
  engine: RunEngine;
  artifacts: RunArtifactStore;
  /** Which project a run belongs to. Absent without a database. */
  records?: ProjectStore;
  /** Keeps what was exported. Absent without a database. */
  checkpoints?: CheckpointStore;
}

export function registerRunController(app: FastifyInstance, { engine, artifacts, records, checkpoints }: RunControllerDependencies) {
  app.post('/api/parcels/preview/start', { config: { access: 'user', namesRuns: true, startsTask: 'parcel-preview' } }, (request, reply) => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return problem(reply, 400, 'Send a JSON object.');
    if (!engine.startParcelPreview) return problem(reply, 503, 'Restart the Automation Tool to enable live parcel progress.');
    return respondFromEngine(request.log, reply, () => engine.startParcelPreview!(body));
  });

  app.get<{ Params: { id: string } }>('/api/parcels/previews/:id', { config: { access: 'own-task' } }, (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid parcel preview ID.');
    if (!engine.getParcelPreview) return problem(reply, 503, 'Restart the Automation Tool to enable live parcel progress.');
    return respondFromEngine(request.log, reply, () => engine.getParcelPreview!(id));
  });

  app.post('/api/parcels/preview', { config: { access: 'user', namesRuns: true } }, (request, reply) => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return problem(reply, 400, 'Send a JSON object.');
    if (!engine.previewParcels) return problem(reply, 503, 'Parcel preview is unavailable.');
    return respondFromEngine(request.log, reply, () => engine.previewParcels!(body));
  });

  app.post('/api/runs', { config: { access: 'user', namesRuns: true } }, async (request, reply) => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return problem(reply, 400, 'Send a JSON object.');
    }
    const { projectId, ...options } = body as Record<string, unknown>;
    // Checked first, so that nothing is extracted into a project that does not take it.
    const destination = records && await records.destination(request.user!, projectId);
    return respondFromEngine(request.log, reply, async () => {
      const started = await engine.start(options);
      const id = started.status === 202 && jsonObject(JSON.parse(started.body))?.id;
      if (destination && typeof id === 'string') await records!.runStarted(request.user!, id, destination);
      return started;
    });
  });

  app.post<{ Params: { id: string }; Querystring: { drawing?: string; revision?: string } }>('/api/runs/:id/manual-draft', { config: { access: { run: 'viewer' } } }, async (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid run ID.');
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return problem(reply, 400, 'Send a JSON object.');
    }
    try {
      const file = await engine.exportDraft(id, body);
      if (file.status === 200) {
        const { format } = body as { format?: unknown }, { drawing, revision } = request.query;
        const exported = await records?.recordExport(request.user!, id, format, drawing);
        // The file is finished, so the engineer gets it whatever happens to the checkpoint.
        if (exported && exported === drawing && /^\d{1,9}$/.test(String(revision))) {
          await checkpoints?.exported(request.user!, exported, Number(revision), String(format))
            .catch(error => request.log.error({ err: error }, 'The checkpoint of an export was not made'));
        }
      }
      return engineFileResponse(reply, file);
    } catch (error) {
      request.log.warn({ err: error }, 'Automation engine unavailable');
      if (isTimeout(error)) {
        return problem(reply, 504, 'The export was stopped because it took too long. Your edits are safe. Close other heavy programs, then try again.');
      }
      return problem(reply, 502, ENGINE_DOWN);
    }
  });

  app.get<{ Params: { id: string } }>('/api/runs/:id', { config: { access: { run: 'viewer' } } }, async (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid run ID.');
    return respondFromEngine(request.log, reply, async () => {
      const current = await engine.getStatus(id);
      const status = current.status === 200 && jsonObject(JSON.parse(current.body))?.status;
      if (records && (status === 'success' || status === 'failure')) await records.runFinished(id, status);
      return current;
    });
  });

  app.get<{ Params: { id: string } }>('/api/runs/:id/layers', { config: { access: { run: 'viewer' } } }, async (request, reply) => {
    const { id } = request.params;
    const entries = await artifacts.catalog(id);
    if (!entries) return problem(reply, 404, 'Saved run layers are unavailable.');
    return catalogResponse(reply, id, entries);
  });

  app.get<{ Params: { id: string } }>('/api/runs/:id/report', { config: { access: { run: 'viewer' } } }, async (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid run ID.');
    const data = await artifacts.readReport(id);
    if (!data) return problem(reply, 404, 'This run has no report yet.');
    return reply.send(data);
  });

  app.get<{ Params: { id: string; name: string } }>('/api/runs/:id/files/:name', { config: { access: { run: 'viewer' } } }, async (request, reply) => {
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
