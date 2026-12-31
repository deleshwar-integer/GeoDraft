import type { FastifyInstance } from 'fastify';
import { engineFileResponse, engineResponse, ENGINE_DOWN, problem } from '../../http/replies.ts';
import { MAX_GOOGLE_ZOOM, type SatelliteEngine } from './satellite-contracts.ts';

interface SatelliteControllerDependencies {
  engine: SatelliteEngine;
}

const UNAVAILABLE = 'Google imagery is not set up. Add GOOGLE_MAPS_API_KEY to the engine and restart it.';
const NO_IMAGERY = 'Google has no satellite imagery for this view.';
const TILE_NUMBER = /^\d{1,7}$/;
const VIEWPORT_LIMITS = { north: 90, south: 90, east: 180, west: 180 } as const;

/** A finite number written the usual way, or null. Empty and spaced values are not numbers here. */
function decimal(value: unknown) {
  if (typeof value !== 'string' || !/^-?\d{1,3}(\.\d{1,12})?$/.test(value)) return null;
  return Number(value);
}

/** The status Google gave the engine, which the engine writes into its error as "(HTTP 404)". Null when it says none. */
export function upstreamStatus(body: Buffer) {
  try {
    const { error } = JSON.parse(body.toString('utf-8')) as { error?: unknown };
    const match = typeof error === 'string' ? /\(HTTP (\d{3})\)/.exec(error) : null;
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

/**
 * Google satellite imagery for the map. The browser asks for tiles here and the engine, which holds the Google key and
 * the tile address, fetches them. Nothing in a reply tells the browser either.
 */
export function registerSatelliteController(app: FastifyInstance, { engine }: SatelliteControllerDependencies) {
  app.get('/api/google-satellite', { config: { access: 'user' } }, async (request, reply) => {
    try {
      return { available: await engine.available() };
    } catch (error) {
      request.log.warn({ err: error }, 'Automation engine unavailable');
      return problem(reply, 502, ENGINE_DOWN);
    }
  });

  // Google's Maps JavaScript API runs in the browser, so this key has to reach it. Use a key limited to this site's
  // address (GOOGLE_MAPS_BROWSER_API_KEY in the engine's .env); the tile key never goes through here unless it is the only key.
  app.get('/api/google-street-view', { config: { access: 'user' } }, async (request, reply) => {
    try {
      reply.header('cache-control', 'no-store');
      return { key: await engine.streetViewKey() };
    } catch (error) {
      request.log.warn({ err: error }, 'Automation engine unavailable');
      return problem(reply, 502, ENGINE_DOWN);
    }
  });

  app.get<{ Params: { z: string; x: string; y: string } }>('/api/google-satellite/tiles/:z/:x/:y', { config: { access: 'user' } }, async (request, reply) => {
    const { z, x, y } = request.params;
    const zoom = Number(z);
    const limit = 2 ** zoom;
    if (!/^\d{1,2}$/.test(z) || zoom > MAX_GOOGLE_ZOOM || !TILE_NUMBER.test(x) || !TILE_NUMBER.test(y)
      || Number(x) >= limit || Number(y) >= limit) {
      return problem(reply, 400, 'That is not a map tile.');
    }
    try {
      const tile = await engine.tile(zoom, Number(x), Number(y));
      if (!tile) return problem(reply, 404, UNAVAILABLE);
      if (tile.status !== 200) {
        // Google answers 404 for a place it has no imagery of. That is not a fault, so the browser is told apart from one.
        return upstreamStatus(tile.body) === 404
          ? problem(reply, 404, NO_IMAGERY)
          : problem(reply, 502, 'Google imagery is unavailable for this view.');
      }
      reply.header('cache-control', tile.cacheHeaders?.['cache-control'] ?? 'no-store');
      for (const [name, value] of Object.entries(tile.cacheHeaders ?? {})) reply.header(name, value);
      return engineFileResponse(reply, tile);
    } catch (error) {
      request.log.warn({ err: error }, 'Automation engine unavailable');
      return problem(reply, 502, ENGINE_DOWN);
    }
  });

  app.get<{ Querystring: Record<string, unknown> }>('/api/google-satellite/viewport', { config: { access: 'user' } }, async (request, reply) => {
    const { zoom: zoomText, ...edges } = request.query;
    const zoom = decimal(zoomText);
    const query = new URLSearchParams();
    for (const [name, limit] of Object.entries(VIEWPORT_LIMITS)) {
      const value = decimal(edges[name]);
      if (value === null || Math.abs(value) > limit) return problem(reply, 400, 'Send the map edges as numbers.');
      query.set(name, String(value));
    }
    if (zoom === null || !Number.isInteger(zoom) || zoom < 0 || zoom > MAX_GOOGLE_ZOOM) {
      return problem(reply, 400, 'Send the map zoom as a whole number.');
    }
    query.set('zoom', String(zoom));
    try {
      const copyright = await engine.viewport(query);
      if (!copyright) return problem(reply, 404, UNAVAILABLE);
      reply.header('cache-control', 'no-store');
      return engineResponse(reply, copyright);
    } catch (error) {
      request.log.warn({ err: error }, 'Automation engine unavailable');
      return problem(reply, 502, ENGINE_DOWN);
    }
  });
}
