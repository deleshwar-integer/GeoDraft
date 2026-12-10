import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import staticFiles from '@fastify/static';

export async function registerWorkbenchView(app: FastifyInstance, dist: string) {
  if (existsSync(resolve(dist, 'index.html'))) {
    await app.register(staticFiles, { root: dist });
    return;
  }
  app.get('/', async (_request, reply) =>
    reply.code(503).send({ error: 'Build the frontend with npm run build.' }));
}
