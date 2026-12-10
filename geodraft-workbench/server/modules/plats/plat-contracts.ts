import type { EngineFile, EngineReply } from '../../http/engine-client.ts';

/** Upload and progress IDs are 32 lowercase hex characters, the same shape as run IDs. */
export function isPlatId(id: string) {
  return /^[0-9a-f]{32}$/.test(id);
}

/** What the browser may read from a saved field scan. The engine keeps more files than the workbench shows. */
export const PLAT_FILES: ReadonlySet<string> = new Set(['map.geojson']);

export interface PlatEngine {
  /** Forward a multipart upload as it arrived. `uploadId` lets the browser poll `getProgress` while the engine works. */
  upload(contentType: string, body: Buffer, uploadId?: string): Promise<EngineReply>;
  getProgress(id: string): Promise<EngineReply>;
  getFile(id: string, name: string): Promise<EngineFile>;
}
