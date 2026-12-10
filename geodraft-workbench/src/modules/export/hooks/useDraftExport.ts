import { useCallback, useState } from 'react';
import type { FeatureCollection } from 'geojson';
import { collectionsFromDocument, useEditor } from '../../editor';
import { useRun } from '../../run';
import { exportManualDraft, type DraftFormat } from '../api/export-api';
import { saveBlob } from '../lib/save-file';

export interface ExportMessage {
  text: string;
  tone: 'ok' | 'error';
}

/** Export the edited road lines as a CAD file from the engine, or as plain GeoJSON. */
export function useDraftExport() {
  const { runId } = useRun();
  const { state, dispatch } = useEditor();
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState<ExportMessage | null>(null);
  const ready = !!runId && state.runId === runId && state.doc.layers.length > 0;

  const exportCad = useCallback(async (format: DraftFormat) => {
    if (!ready) return;
    setExporting(true);
    setMessage(null);
    try {
      const { blob, filename } = await exportManualDraft(runId, collectionsFromDocument(state.doc), format);
      saveBlob(blob, filename);
      dispatch({ type: 'mark-exported' });
      setMessage({ text: `Saved ${filename}.`, tone: 'ok' });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), tone: 'error' });
    } finally {
      setExporting(false);
    }
  }, [ready, runId, state.doc, dispatch]);

  const exportGeoJson = useCallback(() => {
    if (!ready) return;
    const features = Object.entries(collectionsFromDocument(state.doc)).flatMap(([layer, collection]) =>
      collection.features.map(feature => ({ ...feature, properties: { ...feature.properties, layer } })));
    const document: FeatureCollection = { type: 'FeatureCollection', features };
    saveBlob(new Blob([JSON.stringify(document)], { type: 'application/geo+json' }), `edited_lines_${runId.slice(0, 8)}.geojson`);
    setMessage({ text: 'Saved the edited lines as GeoJSON.', tone: 'ok' });
  }, [ready, runId, state.doc]);

  return { ready, exporting, message, exportCad, exportGeoJson, dirty: state.dirty };
}
