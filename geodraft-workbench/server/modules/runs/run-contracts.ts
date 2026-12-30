import type { Readable } from 'node:stream';
import type { EngineFile, EngineReply } from '../../http/engine-client.ts';

export const GEOJSON = 'application/geo+json';

export function isRunId(id: string) {
  return id.length === 32 && /^[0-9a-f]{32}$/.test(id);
}

export interface RunEngine {
  start(body: object): Promise<EngineReply>;
  previewParcels?(body: object): Promise<EngineReply>;
  startParcelPreview?(body: object): Promise<EngineReply>;
  getParcelPreview?(id: string): Promise<EngineReply>;
  parcelDisplay?(id: string): Promise<EngineFile>;
  parcelOriginal?(id: string): Promise<EngineFile>;
  getStatus(id: string): Promise<EngineReply>;
  exportDraft(id: string, body: object): Promise<EngineFile>;
}

export interface ArtifactMetadata {
  name: string;
  label: string;
  type: string;
}

export interface RunDownload extends ArtifactMetadata {
  open(): Readable;
}

/** The engine's run summary and per-road measurements, as it wrote them. Parsed, not interpreted. */
export interface RunReportData {
  report: unknown;
  measurements: unknown | null;
}

export interface RunArtifactStore {
  catalog(id: string): Promise<ArtifactMetadata[] | null>;
  findArtifact(id: string, name: string): Promise<RunDownload | null>;
  /** Null when the run folder or its report.json is missing or unreadable. */
  readReport(id: string): Promise<RunReportData | null>;
}
