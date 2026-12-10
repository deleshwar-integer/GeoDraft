import type { EngineReply } from '../../http/engine-client.ts';

export interface BoundaryEngine {
  /** Check a GeoJSON boundary the way an extraction would read it. The body is the engine's upload form: file name, media type and base64 contents. */
  convert(body: object): Promise<EngineReply>;
}
