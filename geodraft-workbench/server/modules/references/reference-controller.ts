import type { FastifyInstance } from 'fastify';
import type { ReferenceRequest } from '../../../shared/references/reference-api.ts';
import { jsonObject } from '../../http/json-body.ts';
import { Refusal } from '../../http/refusal.ts';
import { isUuid } from '../projects/project-store.ts';
import type { ReferenceStore } from './reference-store.ts';

type DrawingRoute = { Params: { id: string } };

const isId = (value: unknown): value is string => typeof value === 'string' && isUuid(value);
const isCheckpoint = (value: unknown): value is string | null => value === null || isId(value);

function readRequest(body: unknown): ReferenceRequest {
  const request = jsonObject(body), add = jsonObject(request?.add), change = jsonObject(request?.change);
  if (add) {
    const { drawing, checkpoint = null } = add;
    if (typeof drawing === 'string' && isCheckpoint(checkpoint)) return { add: { drawing, checkpoint } };
  } else if (change) {
    const { id, checkpoint, visible } = change;
    if (isId(id) && (checkpoint === undefined || isCheckpoint(checkpoint)) && (visible === undefined || typeof visible === 'boolean') && (checkpoint !== undefined || visible !== undefined)) {
      return { change: { id, ...(checkpoint !== undefined && { checkpoint }), ...(visible !== undefined && { visible }) } };
    }
  } else if (isId(request?.remove)) return { remove: request.remove };
  throw new Refusal(400, 'Say which drawing to attach, change or detach.');
}

export function registerReferenceController(app: FastifyInstance, { references }: { references: ReferenceStore }) {
  app.get<DrawingRoute>('/api/drawings/:id/references', { config: { access: { drawing: 'viewer' } } }, request => references.list(request.user!, request.params.id));

  app.post<DrawingRoute>('/api/drawings/:id/references', { config: { access: { drawing: 'editor' } } }, request =>
    references.change(request.user!, request.params.id, readRequest(request.body)));

  app.get<{ Params: { id: string; reference: string } }>('/api/drawings/:id/references/:reference', { config: { access: { drawing: 'viewer' } } }, request => {
    const { id, reference } = request.params;
    if (!isId(reference)) throw new Refusal(404, 'This drawing has no such reference.');
    return references.lines(request.user!, id, reference);
  });
}
