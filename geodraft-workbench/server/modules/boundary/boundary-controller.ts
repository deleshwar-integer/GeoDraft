import type { FastifyInstance } from 'fastify';
import { jsonObject } from '../../http/json-body.ts';
import { ENGINE_DOWN, problem } from '../../http/replies.ts';
import type { BoundaryEngine } from './boundary-contracts.ts';
import { previewResponse } from './boundary-view.ts';

interface BoundaryControllerDependencies {
  engine: BoundaryEngine;
}

export function registerBoundaryController(app: FastifyInstance, { engine }: BoundaryControllerDependencies) {
  // The engine's upload check takes a file; the browser sends the boundary as JSON, so it is wrapped as one here.
  app.post('/api/boundary/preview', { config: { access: 'user' } }, async (request, reply) => {
    const boundary = jsonObject(request.body)?.boundary;
    if (!jsonObject(boundary)) return problem(reply, 400, 'Send the project boundary as { "boundary": { ... } }.');
    let engineReply;
    try {
      engineReply = await engine.convert({
        filename: 'boundary.geojson',
        mime: 'application/geo+json',
        content_base64: Buffer.from(JSON.stringify(boundary), 'utf8').toString('base64'),
      });
    } catch (error) {
      request.log.warn({ err: error }, 'Automation engine unavailable');
      return problem(reply, 502, ENGINE_DOWN);
    }
    return previewResponse(reply, engineReply);
  });
}
