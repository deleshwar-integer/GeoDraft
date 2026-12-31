import type { FastifyInstance } from 'fastify';
import type { EngineClient } from '../../http/engine-client.ts';
import { engineFileResponse, ENGINE_DOWN, problem } from '../../http/replies.ts';

interface OsmTileControllerDependencies {
  engine: EngineClient;
}

const MAX_OSM_ZOOM = 19;
const TILE_NUMBER = /^\d{1,7}$/;
const TILE_FILE = /^(\d{1,7})\.png$/;

/**
 * OpenStreetMap street tiles. tile.openstreetmap.org refuses requests without a Referer, which some viewers never send,
 * so the browser asks here and the engine fetches and caches the tiles (automation_tool/app/routes/osm_tiles.py).
 */
export function registerOsmTileController(app: FastifyInstance, { engine }: OsmTileControllerDependencies) {
  app.get<{ Params: { z: string; x: string; file: string } }>('/api/osm-tiles/:z/:x/:file', { config: { access: 'user' } }, async (request, reply) => {
    const { z, x, file } = request.params;
    const y = TILE_FILE.exec(file)?.[1];
    const zoom = Number(z);
    const limit = 2 ** zoom;
    if (!/^\d{1,2}$/.test(z) || zoom > MAX_OSM_ZOOM || !TILE_NUMBER.test(x) || y === undefined
      || Number(x) >= limit || Number(y) >= limit) {
      return problem(reply, 400, 'That is not a map tile.');
    }
    try {
      const tile = await engine.file(`/api/osm-tiles/${zoom}/${Number(x)}/${Number(y)}.png`);
      if (tile.status !== 200) return problem(reply, 502, 'OpenStreetMap tiles are unavailable right now.');
      reply.header('cache-control', 'public, max-age=86400');
      return engineFileResponse(reply, tile);
    } catch (error) {
      request.log.warn({ err: error }, 'Automation engine unavailable');
      return problem(reply, 502, ENGINE_DOWN);
    }
  });
}
