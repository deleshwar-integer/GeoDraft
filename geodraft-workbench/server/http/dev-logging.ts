import type { FastifyInstance } from 'fastify';

// Readable one-line logs for local development (GEODRAFT_LOG_FORMAT=pretty).
// Production keeps Fastify's default JSON logs.
export const prettyLogsEnabled = () => process.env.GEODRAFT_LOG_FORMAT === 'pretty';

export async function prettyLogStream() {
  // Dev dependency: loaded only when pretty logs are requested.
  const { default: pretty } = await import('pino-pretty');
  return pretty({
    colorize: !process.env.NO_COLOR,
    translateTime: 'SYS:HH:MM:ss',
    ignore: 'pid,hostname,reqId',
    singleLine: true,
  });
}

// High-volume successful requests that would drown out everything else.
const quietRoutes = /^\/(health$|api\/osm-tiles\/|api\/google-satellite\/tiles\/)/;

export function installRequestLog(app: FastifyInstance) {
  app.addHook('onResponse', async (request, reply) => {
    const path = request.url.split('?')[0];
    const status = reply.statusCode;
    if (status < 400 && quietRoutes.test(path)) return;
    const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
    request.log[level](`${request.method} ${path} ${status} ${Math.round(reply.elapsedTime)}ms`);
  });
}
