import type { FastifyInstance } from 'fastify';
import { problem } from '../../http/replies.ts';
import { isRunId } from '../runs/run-contracts.ts';
import type { DraftStore } from './draft-contracts.ts';
import { readTransactions } from './transaction-input.ts';

/** Undoing or restoring a whole large drawing is one edit, so it can be far bigger than other requests. */
const EDIT_LIMIT = 64 * 1024 * 1024;

export function registerDraftController(app: FastifyInstance, { drafts }: { drafts: DraftStore }) {
  // The first drawing of a run has the id of the run, and exists as soon as the run does.
  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>('/api/drawings/:id/draft', { config: { access: { drawing: 'viewer' } } }, async (request, reply) => {
    const { id } = request.params;
    const { revision } = request.query;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid drawing ID.');
    if (revision !== undefined && !/^\d{1,9}$/.test(revision)) return problem(reply, 400, 'Invalid revision.');
    const draft = await drafts.read(id, revision === undefined ? undefined : Number(revision));
    if (!draft) return problem(reply, 404, 'That drawing is not available.');
    return reply.send(draft);
  });

  app.post<{ Params: { id: string } }>('/api/drawings/:id/draft', { bodyLimit: EDIT_LIMIT, config: { access: { drawing: 'editor' } } }, async (request, reply) => {
    const { id } = request.params;
    if (!isRunId(id)) return problem(reply, 400, 'Invalid drawing ID.');
    const transactions = readTransactions(request.body);
    if (!transactions) return problem(reply, 400, 'Send the edits as a list of transactions.');
    const result = await drafts.save(id, transactions, request.user?.id);
    if (!result) return problem(reply, 404, 'This run has no road lines to edit.');
    const { conflict, ...saved } = result;
    return conflict ? reply.code(409).send({ error: conflict, ...saved }) : reply.send(saved);
  });
}
