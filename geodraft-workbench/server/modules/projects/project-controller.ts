import type { FastifyInstance } from 'fastify';
import { ACCESS_LEVELS, type AccessLevel, type Visibility } from '../../../shared/projects/project-api.ts';
import { jsonObject } from '../../http/json-body.ts';
import { problem } from '../../http/replies.ts';
import { isUuid, type ProjectStore } from './project-store.ts';

const NAME_LIMIT = 120;
const isVisibility = (value: unknown): value is Visibility => value === 'private' || value === 'team';
const readName = (value: unknown) => typeof value === 'string' && value.trim() && value.trim().length <= NAME_LIMIT ? value.trim() : null;

export function registerProjectController(app: FastifyInstance, { projects }: { projects: ProjectStore }) {
  app.get('/api/projects', { config: { access: 'user' } }, request => projects.list(request.user!));

  app.post('/api/projects', { config: { access: 'user' } }, async (request, reply) => {
    const body = jsonObject(request.body), name = readName(body?.name), visibility = body?.visibility ?? 'private';
    if (!name || !isVisibility(visibility)) return problem(reply, 400, `Enter a project name of up to ${NAME_LIMIT} characters.`);
    return reply.code(201).send({ id: await projects.create(request.user!, name, visibility) });
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id', { config: { access: { project: 'owner' } } }, async (request, reply) => {
    const body = jsonObject(request.body), name = body?.name === undefined ? undefined : readName(body.name), visibility = body?.visibility;
    if (name === null || (visibility !== undefined && !isVisibility(visibility)) || (!name && !visibility)) {
      return problem(reply, 400, `Send a name of up to ${NAME_LIMIT} characters, or who can see the project.`);
    }
    await projects.change(request.user!, request.params.id, { name, visibility: visibility as Visibility | undefined });
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/members', { config: { access: { project: 'viewer' } } }, request => projects.members(request.params.id));

  app.post<{ Params: { id: string } }>('/api/projects/:id/members', { config: { access: { project: 'owner' } } }, async (request, reply) => {
    const body = jsonObject(request.body), person = body?.person, access = body?.access;
    if (typeof person !== 'string' || !isUuid(person) || (access !== null && !(ACCESS_LEVELS as readonly unknown[]).includes(access))) {
      return problem(reply, 400, 'Choose a person and what they may do.');
    }
    await projects.setMember(request.user!, request.params.id, person, access as AccessLevel | null);
    return projects.members(request.params.id);
  });
}
