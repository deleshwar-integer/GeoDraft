import type { EngineReply } from '../../http/engine-client.ts';

/** The engine rejects longer queries too; stopping them here saves the round trip. */
export const MAX_CRS_QUERY = 160;
/** The engine's own limit for a WKT definition passed as the target CRS. */
export const MAX_TARGET_CRS = 16_384;
/** Long enough for the engine's unit names ("US survey foot"), short enough to refuse junk. */
export const MAX_UNIT = 32;

export interface CrsEngine {
  /** Search the engine's CRS catalogue. The body is `{ query }`. */
  search(body: object): Promise<EngineReply>;
  /** Projected systems that cover a boundary. The body is `{ boundary, unit? }`. */
  suggest(body: object): Promise<EngineReply>;
  /** How a boundary and base point land in a chosen CRS and drawing unit. The body is `{ boundary, base_point?, cad? }`. */
  preview(body: object): Promise<EngineReply>;
}
