import type { FastifyInstance } from 'fastify';
import { jsonObject } from '../../http/json-body.ts';
import { problem, respondFromEngine } from '../../http/replies.ts';
import { MAX_CRS_QUERY, MAX_TARGET_CRS, MAX_UNIT, type CrsEngine } from './crs-contracts.ts';

interface CrsControllerDependencies {
  engine: CrsEngine;
}

const isLonLat = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every(item => typeof item === 'number' && Number.isFinite(item));

/**
 * Coordinate-system calls. Each forwards only the fields it names, so a stray field in the browser's
 * request never reaches the engine; the engine does the deeper checks (is the code real, does it cover the site).
 */
export function registerCrsController(app: FastifyInstance, { engine }: CrsControllerDependencies) {
  app.post('/api/crs/search', { config: { access: 'user' } }, (request, reply) => {
    const query = jsonObject(request.body)?.query;
    if (typeof query !== 'string' || query.length > MAX_CRS_QUERY) {
      return problem(reply, 400, `Send { "query": "..." } with up to ${MAX_CRS_QUERY} characters.`);
    }
    return respondFromEngine(request.log, reply, () => engine.search({ query }));
  });

  app.post('/api/crs/suggest', { config: { access: 'user' } }, (request, reply) => {
    const body = jsonObject(request.body);
    if (!jsonObject(body?.boundary)) return problem(reply, 400, 'Send the project boundary as { "boundary": { ... } }.');
    const { boundary, unit } = body as { boundary: object; unit?: unknown };
    if (unit !== undefined && (typeof unit !== 'string' || unit.length > MAX_UNIT)) {
      return problem(reply, 400, 'The drawing unit must be a short text.');
    }
    return respondFromEngine(request.log, reply, () => engine.suggest({ boundary, ...(unit !== undefined && { unit }) }));
  });

  app.post('/api/crs', { config: { access: 'user' } }, (request, reply) => {
    const body = jsonObject(request.body);
    if (!jsonObject(body?.boundary)) return problem(reply, 400, 'Send the project boundary as { "boundary": { ... } }.');
    const { boundary, base_point: basePoint, cad } = body as { boundary: object; base_point?: unknown; cad?: unknown };
    if (basePoint !== undefined && !isLonLat(basePoint)) {
      return problem(reply, 400, 'The base point must be [longitude, latitude].');
    }
    const settings = cad === undefined ? undefined : jsonObject(cad);
    if (cad !== undefined) {
      const { target_crs: target, drawing_unit: unit } = settings ?? {};
      const valid = settings !== null
        && (target === undefined || (typeof target === 'string' && target.length <= MAX_TARGET_CRS))
        && (unit === undefined || (typeof unit === 'string' && unit.length <= MAX_UNIT));
      if (!valid) return problem(reply, 400, 'Send the CAD settings as { "target_crs": "...", "drawing_unit": "..." }.');
    }
    const { target_crs, drawing_unit } = settings ?? {};
    return respondFromEngine(request.log, reply, () => engine.preview({
      boundary,
      ...(basePoint !== undefined && { base_point: basePoint }),
      ...(settings && { cad: { ...(target_crs !== undefined && { target_crs }), ...(drawing_unit !== undefined && { drawing_unit }) } }),
    }));
  });
}
