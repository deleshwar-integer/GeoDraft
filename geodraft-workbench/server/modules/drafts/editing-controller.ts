import type { FastifyInstance, FastifyRequest } from 'fastify';
import { jsonObject } from '../../http/json-body.ts';
import type { ProjectStore } from '../projects/project-store.ts';
import type { EditingStore } from './editing-store.ts';

type DrawingRequest = FastifyRequest<{ Params: { id: string } }>;

export function registerEditingController(app: FastifyInstance, { editing, projects }: { editing: EditingStore; projects: ProjectStore }) {
  // The guard has let the person through, so there is an access level.
  const access = async (request: DrawingRequest) => (await projects.accessToDrawing(request.user!, request.params.id))!;

  app.get<{ Params: { id: string } }>('/api/drawings/:id/editing', { config: { access: { drawing: 'viewer' } } }, async request =>
    editing.read(request.params.id, request.user!, await access(request)));

  app.post<{ Params: { id: string } }>('/api/drawings/:id/editing', { config: { access: { drawing: 'editor' } } }, async request =>
    editing.edit(request.params.id, request.user!, await access(request), jsonObject(request.body)?.takeOver === true));

  app.post<{ Params: { id: string } }>('/api/drawings/:id/editing/request', { config: { access: { drawing: 'editor' } } }, async request =>
    editing.ask(request.params.id, request.user!, await access(request)));

  app.post<{ Params: { id: string } }>('/api/drawings/:id/editing/release', { config: { access: { drawing: 'viewer' } } }, async (request, reply) => {
    await editing.release(request.params.id, request.user!);
    return reply.code(204).send();
  });
}
