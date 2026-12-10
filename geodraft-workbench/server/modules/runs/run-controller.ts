import type { FastifyInstance } from 'fastify';
import { ENGINE_DOWN, engineFileResponse, problem, respondFromEngine } from '../../http/replies.ts';
import { isRunId, type RunArtifactStore, type RunEngine } from './run-contracts.ts';
import { artifactResponse, catalogResponse } from './run-view.ts';

interface RunControllerDependencies {
  engine: RunEngine;
  artifacts: RunArtifactStore;
}

export function registerRunController(app: FastifyInstance, { engine, artifacts }: RunControllerDependencies) {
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
    const artifact = await artifacts.findArtifact(id, name);
    if (!artifact) return problem(reply, 404, 'File unavailable.');
    return artifactResponse(reply, artifact);
  });
}
