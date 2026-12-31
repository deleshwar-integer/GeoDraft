import type { FastifyBaseLogger, FastifyReply } from 'fastify';
import { DatabaseUnavailable } from './refusal.ts';
import type { EngineFile, EngineReply } from './engine-client.ts';

export function problem(reply: FastifyReply, status: number, error: string) {
  return reply.code(status).send({ error });
}

/** Pass the engine's JSON reply through with its own status. */
export function engineResponse(reply: FastifyReply, { status, body }: EngineReply) {
  return reply.code(status).type('application/json').send(body);
}

export function engineFileResponse(reply: FastifyReply, file: EngineFile) {
  if (file.disposition) reply.header('content-disposition', file.disposition);
  return reply.code(file.status).type(file.contentType).send(file.body);
}

export const ENGINE_DOWN = 'Start the Python automation server, then retry.';

/** Ask the engine and pass its JSON reply on, or answer 502 when the engine cannot be reached. */
export async function respondFromEngine(log: FastifyBaseLogger, reply: FastifyReply, request: () => Promise<EngineReply>) {
  let response: EngineReply;
  try {
    response = await request();
  } catch (error) {
    if (error instanceof DatabaseUnavailable) throw error;
    log.warn({ err: error }, 'Automation engine unavailable');
    return problem(reply, 502, ENGINE_DOWN);
  }
  return engineResponse(reply, response);
}
