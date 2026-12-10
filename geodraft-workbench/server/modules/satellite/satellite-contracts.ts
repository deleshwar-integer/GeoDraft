import type { EngineFile, EngineReply } from '../../http/engine-client.ts';

/** The highest zoom the Google tile service answers for. */
export const MAX_GOOGLE_ZOOM = 20;

export interface SatelliteEngine {
  /** Whether the engine has a Google key, so Google imagery can be shown at all. */
  available(): Promise<boolean>;
  /** One satellite tile as the engine got it from Google. Null when Google imagery is not available. */
  tile(zoom: number, x: number, y: number): Promise<EngineFile | null>;
  /** The copyright line Google requires beside its imagery. Null when Google imagery is not available. */
  viewport(query: URLSearchParams): Promise<EngineReply | null>;
  /** The key for Google's Maps JavaScript API, which runs in the browser. Null when no Google key is set up. */
  streetViewKey(): Promise<string | null>;
}
