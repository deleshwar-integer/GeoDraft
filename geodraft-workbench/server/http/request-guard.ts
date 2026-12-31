import type { FastifyInstance } from 'fastify';

export function installRequestGuard(app: FastifyInstance, webOrigin?: URL) {
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-content-type-options', 'nosniff');

    const publicRequest = webOrigin?.host === request.host.toLowerCase();
    if (!publicRequest && !['127.0.0.1', 'localhost'].includes(request.hostname)) {
      return reply.code(400).send({ error: 'Invalid host.' });
    }

    const origin = request.headers.origin;
    const expectedOrigin = publicRequest ? webOrigin?.origin : `${request.protocol}://${request.host}`;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && origin && origin !== expectedOrigin) {
      return reply.code(403).send({ error: 'Cross-origin write rejected.' });
    }
  });
}
