import type { FeatureCollection } from 'geojson';
import type { DraftingObject } from '../../../../shared/draft/draft-document';
import { ApiError, apiFetch, errorMessage } from '../../../shared/lib/http';

export type DraftFormat = 'zip' | 'dxf';

export interface ExportedFile {
  blob: Blob;
  filename: string;
}

/**
 * Ask the engine to write the CAD file for a run with the engineer's edited road lines, and any outlines and dimensions
 * drafted on top. The file has parcels, the DA boundary, ROW, BOC and EOP with their measurements, and hand-drawn
 * work. `allLayers` adds the rest of the run.
 */
export async function exportManualDraft(
  runId: string,
  drawingId: string,
  /** The revision of the drawing the lines are from. */
  revision: number,
  layers: Record<string, FeatureCollection>,
  format: DraftFormat,
  drafting: readonly DraftingObject[] = [],
  allLayers = false,
): Promise<ExportedFile> {
  const response = await apiFetch(`/api/runs/${encodeURIComponent(runId)}/manual-draft?drawing=${encodeURIComponent(drawingId)}&revision=${revision}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ layers, format, ...(drafting.length > 0 && { drafting }), ...(allLayers && { all_layers: true }) }),
  });
  if (!response.ok) throw new ApiError(await errorMessage(response), response.status);
  const filename = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1]
    ?? `da_drafting_manual.${format}`;
  return { blob: await response.blob(), filename };
}
