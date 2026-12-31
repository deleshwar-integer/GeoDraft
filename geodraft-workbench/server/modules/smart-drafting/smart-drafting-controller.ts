import type { FastifyInstance } from 'fastify';
import type { AccessLevel } from '../../../shared/projects/project-api.ts';
import { jsonObject } from '../../http/json-body.ts';
import { ENGINE_DOWN, engineFileResponse, problem, respondFromEngine } from '../../http/replies.ts';
import { isRunId } from '../runs/run-contracts.ts';
import { RUN_QUERIES, RUN_TASKS, type SmartDraftingEngine } from './smart-drafting-contracts.ts';

interface SmartDraftingDependencies {
  engine: SmartDraftingEngine;
  /** Off answers the browser's question and registers nothing else. */
  enabled: boolean;
}

/** Checking a drawing changes nothing. References are part of the project. */
const TASK_ACCESS: Record<typeof RUN_TASKS[number], AccessLevel> = {
  analyze: 'viewer', 'verify-dxf': 'viewer', feedback: 'reviewer', references: 'editor', 'references/remove': 'editor',
};

const OBJECT = 'Send a JSON object.';

/** Smart Drafting calls. Ids are checked here. The engine checks the geometry and settings, because it knows the limits. */
export function registerSmartDraftingController(app: FastifyInstance, { engine, enabled }: SmartDraftingDependencies) {
  app.get('/api/drafting/config', { config: { access: 'user' } }, async () => ({ enabled }));
  if (!enabled) return;

  for (const query of RUN_QUERIES) {
    app.get<{ Params: { id: string } }>(`/api/runs/:id/drafting/${query}`, { config: { access: { run: 'viewer' } } }, (request, reply) => {
      const { id } = request.params;
      if (!isRunId(id)) return problem(reply, 400, 'Invalid run ID.');
      return respondFromEngine(request.log, reply, () => engine.read(id, query));
    });
  }
  for (const task of RUN_TASKS) {
    app.post<{ Params: { id: string } }>(`/api/runs/:id/drafting/${task}`, { config: { access: { run: TASK_ACCESS[task] } } }, (request, reply) => {
      const { id } = request.params, body = jsonObject(request.body);
      if (!isRunId(id)) return problem(reply, 400, 'Invalid run ID.');
      if (!body) return problem(reply, 400, OBJECT);
      return respondFromEngine(request.log, reply, () => engine.run(id, task, body));
    });
  }

  app.post('/api/drafting/batch', { config: { access: 'user', namesRuns: true, startsTask: 'batch' } }, (request, reply) => {
    const body = jsonObject(request.body);
    if (!body) return problem(reply, 400, OBJECT);
    return respondFromEngine(request.log, reply, () => engine.startBatch(body));
  });
  app.get<{ Params: { id: string } }>('/api/drafting/batch/:id', { config: { access: 'own-task' } }, (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid batch ID.');
    return respondFromEngine(request.log, reply, () => engine.batch(id));
  });
  app.post<{ Params: { id: string } }>('/api/drafting/batch/:id/cancel', { config: { access: 'own-task' } }, (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid batch ID.');
    return respondFromEngine(request.log, reply, () => engine.cancelBatch(id));
  });
  app.get<{ Params: { id: string } }>('/api/drafting/batch/:id/report.csv', { config: { access: 'own-task' } }, async (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid batch ID.');
    try {
      return engineFileResponse(reply, await engine.batchReport(id));
    } catch (error) {
      request.log.warn({ err: error }, 'Automation engine unavailable');
      return problem(reply, 502, ENGINE_DOWN);
    }
  });
}
