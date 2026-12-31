import { json } from 'node:stream/consumers';
import type { FeatureCollection } from 'geojson';
import { EDITABLE_LAYERS, linesFromCollection, type DraftDocument } from '../../../shared/draft/draft-document.ts';
import type { RunArtifactStore } from '../runs/run-contracts.ts';

/** The road lines as the engine wrote them, or null for a run that has none. */
export async function extractedLines(artifacts: RunArtifactStore, runId: string): Promise<DraftDocument | null> {
  const document: DraftDocument = { lines: {}, order: [], layers: [], nextId: 1 };
  for (const layer of EDITABLE_LAYERS) {
    const file = await artifacts.findArtifact(runId, `${layer}.geojson`);
    if (!file) continue;
    document.layers.push(layer);
    for (const line of linesFromCollection(layer, await json(file.open()) as FeatureCollection)) {
      document.lines[line.id] = line;
      document.order.push(line.id);
    }
  }
  return document.layers.length ? document : null;
}
