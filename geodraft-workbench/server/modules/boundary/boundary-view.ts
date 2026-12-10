import type { FastifyReply } from 'fastify';
import type { EngineReply } from '../../http/engine-client.ts';
import { engineResponse, problem } from '../../http/replies.ts';

/**
 * The outcome of checking a boundary: how many areas the engine read. Its converted copy of the boundary stays
 * behind, because the browser already holds the original and an extraction sends that again.
 */
export function previewResponse(reply: FastifyReply, engineReply: EngineReply) {
  if (engineReply.status !== 200) return engineResponse(reply, engineReply);
  let converted: { zone_count?: unknown };
  try {
    converted = JSON.parse(engineReply.body);
  } catch {
    return problem(reply, 502, 'The automation server sent an unreadable reply.');
  }
  return reply.code(200).send({ zones: typeof converted.zone_count === 'number' ? converted.zone_count : 0 });
}
