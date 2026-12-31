import type { FastifyInstance } from 'fastify';
import { ACCESS_LEVELS, DETAIL_LIMITS, type AccessLevel, type ProjectDetails, type Visibility } from '../../../shared/projects/project-api.ts';
import { jsonObject } from '../../http/json-body.ts';
import { problem } from '../../http/replies.ts';
import { isUuid, type ProjectStore } from './project-store.ts';
import { readText } from './project-text.ts';

const isVisibility = (value: unknown): value is Visibility => value === 'private' || value === 'team';

/** The details that are in the body, or null when one of them cannot be used. */
function readDetails(body: Record<string, unknown> | null): Partial<ProjectDetails> | null {
  const details: Partial<ProjectDetails> = {};
  for (const key of Object.keys(DETAIL_LIMITS) as (keyof ProjectDetails)[]) {
    if (body?.[key] === undefined) continue;
    const text = readText(body[key], DETAIL_LIMITS[key]);
    if (text === null || (key === 'name' && !text)) return null;
    details[key] = text;
  }
  return details;
}
const DETAILS_PROBLEM = `Enter a project name of up to ${DETAIL_LIMITS.name} characters, and shorten the other fields if they are very long.`;

export function registerProjectController(app: FastifyInstance, { projects }: { projects: ProjectStore }) {
  app.get('/api/projects', { config: { access: 'user' } }, request => projects.list(request.user!));

  app.post('/api/projects', { config: { access: 'user' } }, async (request, reply) => {
    const body = jsonObject(request.body), details = readDetails(body), visibility = body?.visibility ?? 'private';
    if (!details?.name || !isVisibility(visibility)) return problem(reply, 400, DETAILS_PROBLEM);
    return reply.code(201).send({ id: await projects.create(request.user!, { ...details, name: details.name }, visibility) });
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id', { config: { access: { project: 'owner' } } }, async (request, reply) => {
    const body = jsonObject(request.body), details = readDetails(body), visibility = body?.visibility;
    if (!details || (visibility !== undefined && !isVisibility(visibility)) || (!Object.keys(details).length && !visibility)) {
      return problem(reply, 400, DETAILS_PROBLEM);
    }
    await projects.change(request.user!, request.params.id, { ...details, visibility: visibility as Visibility | undefined });
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/archive', { config: { access: { project: 'owner' } } }, async (request, reply) => {
    const archived = jsonObject(request.body)?.archived;
    if (typeof archived !== 'boolean') return problem(reply, 400, 'Say whether the project is archived.');
    await projects.archive(request.user!, request.params.id, archived);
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
