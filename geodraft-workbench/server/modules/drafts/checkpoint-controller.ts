import type { FastifyInstance } from 'fastify';
import { CHECKPOINT_LIMITS } from '../../../shared/draft/checkpoint-api.ts';
import { jsonObject } from '../../http/json-body.ts';
import { problem } from '../../http/replies.ts';
import { isUuid } from '../projects/project-store.ts';
import { readText } from '../projects/project-text.ts';
import type { CheckpointStore } from './checkpoint-store.ts';

type DrawingRoute = { Params: { id: string } };

export function registerCheckpointController(app: FastifyInstance, { checkpoints }: { checkpoints: CheckpointStore }) {
  app.get<DrawingRoute>('/api/drawings/:id/checkpoints', { config: { access: { drawing: 'viewer' } } }, request => checkpoints.list(request.params.id));

  app.get<{ Params: { id: string; checkpoint: string } }>('/api/drawings/:id/checkpoints/:checkpoint', { config: { access: { drawing: 'viewer' } } }, async (request, reply) => {
    const { id, checkpoint } = request.params;
    const document = isUuid(checkpoint) ? await checkpoints.document(id, checkpoint) : null;
    return document ? reply.send({ document }) : problem(reply, 404, 'This drawing has no such checkpoint.');
  });

  app.post<DrawingRoute>('/api/drawings/:id/checkpoints', { config: { access: { drawing: 'editor' } } }, async (request, reply) => {
    const body = jsonObject(request.body);
    const name = readText(body?.name, CHECKPOINT_LIMITS.name), comment = readText(body?.comment ?? '', CHECKPOINT_LIMITS.comment);
    if (!name) return problem(reply, 400, `Enter a checkpoint name of up to ${CHECKPOINT_LIMITS.name} characters.`);
    if (comment === null) return problem(reply, 400, `A comment can have up to ${CHECKPOINT_LIMITS.comment} characters.`);
    return reply.code(201).send({ id: await checkpoints.create(request.user!, request.params.id, { name, comment }) });
  });

  app.post<DrawingRoute>('/api/drawings/:id/restore', { config: { access: { drawing: 'editor' } } }, async (request, reply) => {
    const checkpoint = jsonObject(request.body)?.checkpoint;
    if (checkpoint !== null && !(typeof checkpoint === 'string' && isUuid(checkpoint))) return problem(reply, 400, 'Name the checkpoint to restore.');
    return reply.send(await checkpoints.restore(request.user!, request.params.id, checkpoint));
  });
}
