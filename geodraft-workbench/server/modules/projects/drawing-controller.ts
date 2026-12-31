import type { FastifyInstance } from 'fastify';
import type { SavedView, SectionsView } from '../../../shared/projects/project-api.ts';
import { jsonObject } from '../../http/json-body.ts';
import { problem } from '../../http/replies.ts';
import type { PostgresDraftStore } from '../drafts/postgres-draft-store.ts';
import type { DrawingStore } from './drawing-store.ts';
import { isUuid } from './project-store.ts';
import { NAME_LIMIT, readText } from './project-text.ts';

type DrawingRoute = { Params: { id: string } };

const NAME_PROBLEM = `Enter a drawing name of up to ${NAME_LIMIT} characters.`;
const isNumber = (value: unknown, least: number, most: number): value is number => typeof value === 'number' && value >= least && value <= most;
const isWord = (value: unknown): value is string => typeof value === 'string' && /^[\w.-]{1,80}$/.test(value);

function readSectionsView(value: unknown): SectionsView | null {
  const { current, only, locked, shown } = jsonObject(value) ?? {};
  if (current !== null && !(typeof current === 'string' && isUuid(current))) return null;
  return typeof only === 'boolean' && typeof locked === 'boolean' && typeof shown === 'boolean' ? { current, only, locked, shown } : null;
}

/** Only the shape is checked. The browser leaves out a layer, a map or a step that it does not know. */
function readView(body: unknown): SavedView | null {
  const { center, zoom, basemap, layers, step, sections } = jsonObject(body) ?? {};
  if (!Array.isArray(center) || center.length !== 2 || !isNumber(center[0], -540, 540) || !isNumber(center[1], -90, 90)) return null;
  if (!isNumber(zoom, 0, 30) || !isWord(basemap) || !isWord(step)) return null;
  if (!Array.isArray(layers) || layers.length > 200 || !layers.every(isWord)) return null;
  const sectionsView = sections === undefined ? undefined : readSectionsView(sections);
  if (sectionsView === null) return null;
  return { center: [center[0], center[1]], zoom, basemap, layers, step, ...(sectionsView && { sections: sectionsView }) };
}

export function registerDrawingController(app: FastifyInstance, { drawings, drafts }: { drawings: DrawingStore; drafts: PostgresDraftStore }) {
  app.post<DrawingRoute>('/api/drawings/:id/open', { config: { access: { drawing: 'viewer' } } }, request =>
    drawings.open(request.user!, request.params.id));

  app.post<DrawingRoute>('/api/drawings/:id/view', { config: { access: { drawing: 'viewer' } } }, async (request, reply) => {
    const view = readView(request.body);
    if (!view) return problem(reply, 400, 'Send the map position, the layers and the step.');
    await drawings.saveView(request.user!, request.params.id, view);
    return reply.code(204).send();
  });

  app.post<DrawingRoute>('/api/drawings/:id', { config: { access: { drawing: 'editor' } } }, async (request, reply) => {
    const name = readText(jsonObject(request.body)?.name, NAME_LIMIT);
    if (!name) return problem(reply, 400, NAME_PROBLEM);
    await drawings.rename(request.user!, request.params.id, name);
    return reply.code(204).send();
  });

  app.post<DrawingRoute>('/api/drawings/:id/copy', { config: { access: { drawing: 'editor' } } }, async (request, reply) => {
    const name = readText(jsonObject(request.body)?.name, NAME_LIMIT);
    if (!name) return problem(reply, 400, NAME_PROBLEM);
    return reply.code(201).send({ id: await drafts.copy(request.params.id, name, request.user!.id) });
  });

  app.post<DrawingRoute>('/api/drawings/:id/archive', { config: { access: { drawing: 'owner' } } }, async (request, reply) => {
    const archived = jsonObject(request.body)?.archived;
    if (typeof archived !== 'boolean') return problem(reply, 400, 'Say whether the drawing is archived.');
    await drawings.archive(request.user!, request.params.id, archived);
    return reply.code(204).send();
  });
}
